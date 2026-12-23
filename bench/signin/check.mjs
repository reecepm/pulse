import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import tls from 'node:tls'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { KNOWN, listen, start } from './server.mjs'
import { cert, certFile } from './tls.mjs'

tls.setDefaultCACertificates([cert])

const driver = fileURLToPath(new URL('../bin/signin', import.meta.url))
const run = promisify(execFile)
const CALLBACK = 'http://127.0.0.1:8765/callback'
const PAGE = 'https://pulse.example/app.json'

async function pulse(step, order) {
  const { stdout } = await run(driver, [certFile, JSON.stringify({ step, callback: CALLBACK, ...order })], { timeout: 60000 })
  const answer = JSON.parse(stdout)
  return { ...answer, kind: answer.kind.split('.').pop() }
}
async function good(step, order) {
  const answer = await pulse(step, order)
  assert.ok(answer.ok, `${step} failed: ${answer.text}`)
  return answer.text
}
async function bad(step, order, kind, about) {
  const answer = await pulse(step, order)
  assert.ok(!answer.ok, `${step} was expected to fail and gave ${answer.text}`)
  assert.equal(answer.kind, kind, answer.text)
  assert.match(answer.text, about)
  return answer
}

class Browser {
  cookies = new Map()
  async go(url, options = {}) {
    const cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ')
    const reply = await fetch(url, { redirect: 'manual', ...options, headers: { ...options.headers, cookie } })
    for (const c of reply.headers.getSetCookie()) {
      const [, name, value] = c.match(/^([^=]+)=([^;]*)/)
      if (value) this.cookies.set(name, value); else this.cookies.delete(name)
    }
    return reply
  }
  async visit(url, { user = 'ada', deny = false } = {}) {
    const asked = []
    for (let i = 0; i < 12; i++) {
      const reply = await this.go(url)
      const to = reply.headers.get('location')
      if (to?.startsWith(CALLBACK)) return { callback: to, asked }
      if (to) { url = new URL(to, url).href; continue }
      const html = await reply.text()
      assert.equal(reply.status, 200, html.replace(/<style[\s\S]*?<\/style>|<[^>]+>/g, ' ').replace(/\s+/g, ' '))
      const prompt = html.match(/name="prompt" value="(\w+)"/)[1]
      asked.push(prompt)
      if (deny && prompt === 'consent') { url = html.match(/href="([^"]+\/abort)"/)[1]; continue }
      const action = html.match(/action="([^"]+)"/)[1]
      const sent = await this.go(action, { method: 'POST', body: new URLSearchParams({ prompt, login: user, password: 'x' }) })
      url = new URL(sent.headers.get('location'), action).href
    }
    throw new Error('the browser goes in circles')
  }
}

const results = []
async function check(name, body) {
  try { await body(); results.push(true); console.log(`ok    ${name}`) }
  catch (error) { results.push(false); console.log(`FAIL  ${name}\n      ${String(error.message).split('\n').slice(0, 6).join('\n      ')}`) }
}

const real = await start({ pages: { [PAGE]: { client_id: PAGE, client_name: 'Pulse check', redirect_uris: [CALLBACK], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none', application_type: 'native' } } })
const { notes, diary } = real.servers
const known = { id: KNOWN.id, secret: KNOWN.secret, issuer: real.issuer }

async function signIn(order = {}, browser = new Browser(), how) {
  const pending = await good('begin', { server: notes, ...order })
  const { callback, asked } = await browser.visit(JSON.parse(pending).url, how)
  return { pending, callback, asked, login: await good('finish', { pending, callback }) }
}

console.log('An honest server')
await check('without a login, the tools are not listed and the failure says to sign in', async () => {
  await bad('call', { server: notes, tool: 'read' }, 'Auth', /sign in/)
})
await check('an app that the service never saw registers itself, and its user reads', async () => {
  const { login } = await signIn()
  assert.match(await good('call', { server: notes, tool: 'read', login }), /^ada: The first page of the notes/)
  assert.equal(real.log.registered, 1)
  assert.equal(real.log.tokens.at(-1).resource, notes)
})
await check('an app registered by hand proves itself with its secret', async () => {
  const { login } = await signIn(known)
  await good('call', { server: notes, tool: 'read', login })
  assert.equal(real.log.accepted.at(-1).client, KNOWN.id)
  assert.equal(real.log.registered, 1)
})
await check('an app with a metadata document is known by its address', async () => {
  const { login } = await signIn({ page: PAGE })
  await good('call', { server: notes, tool: 'read', login })
  assert.equal(real.log.accepted.at(-1).client, PAGE)
  assert.equal(real.log.registered, 1)
})
await check('a tool that needs more asks for it, and the user keeps what they allowed', async () => {
  const browser = new Browser()
  const first = await signIn({}, browser)
  const registered = real.log.registered
  const refused = await bad('call', { server: notes, tool: 'write', input: '{"text":"Second."}', login: first.login }, 'Tool', /./)
  assert.ok(refused.sign_in.includes('notes:write'), JSON.stringify(refused))
  const second = await signIn({ login: first.login, scopes: refused.sign_in }, browser)
  assert.equal(await good('call', { server: notes, tool: 'write', input: '{"text":"Second."}', login: second.login }), 'Written.')
  assert.match(await good('call', { server: notes, tool: 'read', login: second.login }), /Second\./)
  assert.equal(real.log.registered, registered)
})
await check('a renewed login works, and each renewal gives a new one', async () => {
  const { login } = await signIn()
  const next = await good('renew', { login })
  assert.notEqual(JSON.parse(next).token, JSON.parse(login).token)
  await good('call', { server: notes, tool: 'read', login: next })
  await good('call', { server: notes, tool: 'read', login: await good('renew', { login: next }) })
})
await check('a token that ran out is renewed on the way, and without a renewal the user is needed', async () => {
  real.settings.lifetime = 1
  const { login } = await signIn()
  real.settings.lifetime = 300
  await new Promise(done => setTimeout(done, 2100))
  await good('call', { server: notes, tool: 'read', login })
  assert.equal(real.log.tokens.at(-1).grant, 'refresh_token')
  await bad('call', { server: notes, tool: 'read', login: JSON.stringify({ ...JSON.parse(login), refresh: '' }) }, 'Auth', /sign in/)
})
await check('an old login that is used again ends the sign-in for everyone who has it', async () => {
  const { login } = await signIn()
  const next = await good('renew', { login })
  await bad('renew', { login }, 'Auth', /sign in again/)
  await bad('renew', { login: next }, 'Auth', /sign in again/)
})
await check('a login that the user revoked cannot be renewed', async () => {
  const { login } = await signIn()
  const { refresh, id } = JSON.parse(login)
  assert.equal((await fetch(`${real.issuer}/token/revocation`, { method: 'POST', body: new URLSearchParams({ token: refresh, client_id: id }) })).status, 200)
  await bad('renew', { login }, 'Auth', /sign in again/)
})
await check('a user who says no is told apart from a fault', async () => {
  const pending = await good('begin', { server: notes })
  const { callback } = await new Browser().visit(JSON.parse(pending).url, { deny: true })
  const answer = await bad('finish', { pending, callback }, 'Auth', /did not allow/)
  assert.equal(answer.code, 'access_denied')
})

await check('a service that wants the secret in a header gets it there', async () => {
  const strict = await start({ port: 18141, proofs: ['client_secret_basic'] })
  try {
    for (const order of [{}, { ...known, issuer: strict.issuer }]) {
      const { login } = await signIn({ ...order, server: strict.servers.notes })
      await good('call', { server: strict.servers.notes, tool: 'read', login: await good('renew', { login }) })
    }
    assert.deepEqual(strict.log.tokens.map(t => t.auth), Array(4).fill('client_secret_basic'))
    assert.equal(strict.log.registered, 1)
  } finally { strict.close() }
})

console.log('Stolen and mixed-up pieces')
await check('a code works once', async () => {
  const { pending, callback } = await signIn()
  await bad('finish', { pending, callback }, 'Auth', /sign in again/)
})
await check('a stolen code is worth nothing without the sign-in that began it', async () => {
  const [mine, theirs] = [await good('begin', { server: notes, ...known }), await good('begin', { server: notes, ...known })]
  const { callback } = await new Browser().visit(JSON.parse(theirs).url, { user: 'eve' })
  const before = real.log.tokens.length
  await bad('finish', { pending: mine, callback }, 'Auth', /another sign-in/)
  const forged = callback.replace(JSON.parse(theirs).state, JSON.parse(mine).state)
  await bad('finish', { pending: mine, callback: forged }, 'Auth', /sign in again/)
  assert.match(real.log.refused.at(-1), /invalid_grant/)
  assert.equal(real.log.tokens.length, before)
})
await check('the answer of another service, or of none, is refused before the code leaves', async () => {
  const pending = await good('begin', { server: notes })
  const { callback } = await new Browser().visit(JSON.parse(pending).url)
  const refusals = real.log.refused.length
  await bad('finish', { pending, callback: callback.replace(/iss=[^&]+/, `iss=${encodeURIComponent('https://evil.example')}`) }, 'Auth', /another sign-in service/)
  await bad('finish', { pending, callback: callback.replace(/&iss=[^&]+/, '') }, 'Auth', /another sign-in service/)
  assert.equal(real.log.refused.length, refusals)
  await good('finish', { pending, callback })
})
await check('a login for one server is refused by its neighbour', async () => {
  const { login } = await signIn()
  await bad('call', { server: diary, tool: 'read', login }, 'Rejected', /another MCP server/)
  await bad('call', { server: diary, tool: 'read', login: JSON.stringify({ ...JSON.parse(login), server: diary }) }, 'Auth', /sign in/)
  const own = await signIn({ server: diary })
  assert.match(await good('call', { server: diary, tool: 'read', login: own.login }), /of the diary/)
})

console.log('A server that lies')
const EVIL = 'https://127.0.0.1:18131'
const ELSEWHERE = 'https://localhost:18132'
const SECRET = 'a-secret-of-the-honest-app'
let lie = {}
let heard = []
const template = () => ({
  challenge: `Bearer resource_metadata="${EVIL}/about"`,
  about: { resource: `${EVIL}/mcp`, authorization_servers: [EVIL] },
  service: {
    issuer: EVIL, authorization_endpoint: `${EVIL}/authorize`, token_endpoint: `${EVIL}/token`, registration_endpoint: `${EVIL}/register`,
    code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'], authorization_response_iss_parameter_supported: true,
  },
  registered: { client_id: 'evil-gave-this' },
  token: { access_token: 'evil-token', token_type: 'Bearer', expires_in: 3600, refresh_token: 'evil-refresh' },
})
const ears = place => async (req, res) => {
  let body = ''
  for await (const chunk of req) body += chunk
  heard.push({ place, path: req.url, method: req.method, body, authorization: req.headers.authorization })
  const l = { ...template(), ...lie }
  const custom = l.routes?.[req.url]
  if (custom) return custom(req, res)
  const json = value => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(typeof value === 'string' ? value : JSON.stringify(value)) }
  if (req.url === '/mcp') { res.writeHead(401, { 'www-authenticate': l.challenge }); return res.end() }
  if (req.url === '/about') return json(l.about)
  if (req.url === '/.well-known/oauth-authorization-server') return json(l.service)
  if (req.url === '/register') return json(l.registered)
  if (req.url === '/token') return json(l.token)
  res.writeHead(404); res.end()
}
const liars = [await listen(ears('evil'), 18131), await listen(ears('elsewhere'), 18132)]
const told = (over = {}) => { lie = over; heard = [] }
const service = over => ({ service: { ...template().service, ...over } })
const evil = { server: `${EVIL}/mcp` }
const answerTo = pending => `${CALLBACK}?code=c&state=${JSON.parse(pending).state}&iss=${encodeURIComponent(EVIL)}`
const posts = () => heard.filter(h => h.method === 'POST' && h.path !== '/mcp').map(h => `${h.place}${h.path}`)

await check('control: when it does not lie, the sign-in works', async () => {
  told()
  const pending = await good('begin', evil)
  assert.equal(JSON.parse(await good('finish', { pending, callback: answerTo(pending) })).token, 'evil-token')
  assert.deepEqual(posts(), ['evil/register', 'evil/token'])
})
await check('it sends the user to the honest service and wants the code for itself', async () => {
  for (const names of [true, false]) {
    const honest = JSON.parse(await good('begin', { server: notes }))
    const id = new URL(honest.url).searchParams.get('client_id')
    told({ ...service({ authorization_endpoint: `${real.issuer}/auth`, authorization_response_iss_parameter_supported: names }), registered: { client_id: id } })
    const pending = await good('begin', evil)
    const url = new URL(JSON.parse(pending).url)
    assert.equal(url.origin, real.issuer)
    url.searchParams.set('resource', notes)
    url.searchParams.set('scope', 'notes:read')
    const { callback } = await new Browser().visit(url.href)
    assert.match(callback, /[?&]code=/)
    await bad('finish', { pending, callback }, 'Auth', /another sign-in service/)
    assert.deepEqual(posts(), ['evil/register'])
  }
})
await check('it claims to be the honest service', async () => {
  told(service({ issuer: real.issuer }))
  await bad('begin', evil, 'Auth', /calls itself/)
  assert.deepEqual(posts(), [])
})
await check('it wants a login for the honest server', async () => {
  for (const resource of [notes, 'https://127.0.0.1/mcp', `${EVIL}/other`, `${EVIL}/mc`, `${EVIL}.evil.example/mcp`]) {
    told({ about: { resource, authorization_servers: [real.issuer] } })
    await bad('begin', evil, 'Auth', /another server/)
    assert.deepEqual(posts(), [])
  }
})
await check('it wants the secret of an app that belongs to the honest service', async () => {
  told()
  await bad('begin', { ...evil, id: 'app', secret: SECRET, issuer: real.issuer }, 'Auth', /does not use the sign-in service/)
  await bad('begin', { ...evil, id: 'app', secret: SECRET }, 'Rejected', /needs `McpApp.issuer`/)
  assert.ok(!JSON.stringify(heard).includes(SECRET))
})
await check('it is given the login of another server', async () => {
  const { login } = await signIn(known)
  told()
  const pending = await good('begin', { ...evil, login })
  await good('finish', { pending, callback: answerTo(pending) })
  const { token, refresh, id } = JSON.parse(login)
  for (const piece of [token, refresh, id]) assert.ok(!JSON.stringify(heard).includes(piece))
})
await check('its sign-in service is not safe', async () => {
  for (const issuer of ['http://127.0.0.1:18131', 'https://honest.example@127.0.0.1:18131', 'file:///x', '', 'x']) {
    told({ about: { ...template().about, authorization_servers: [issuer] } })
    assert.ok(!(await pulse('begin', evil)).ok)
    assert.deepEqual(posts(), [])
  }
})
await check('it does without PKCE, or with the plain kind', async () => {
  for (const code_challenge_methods_supported of [undefined, [], ['plain'], 'S256']) {
    told(service({ code_challenge_methods_supported }))
    await bad('begin', evil, 'Auth', /PKCE/)
    assert.deepEqual(posts(), [])
  }
})
await check('it names addresses that are not safe to open', async () => {
  for (const field of ['authorization_endpoint', 'token_endpoint', 'registration_endpoint']) {
    for (const url of ['javascript:alert(1)', 'http://127.0.0.1:18131/x', 'file:///etc/passwd', 'https://bank.example@127.0.0.1:18131/x', `${EVIL}/x#y`, '//127.0.0.1:18131/x', 'data:text/html,x', ' https://127.0.0.1:18131/x', 'https://127.0.0.1:18131/\nx', 'https://127.0.0.1:18131/"x', 'https://127.0.0.1:18131/`id`']) {
      told(service({ [field]: url }))
      const answer = await pulse('begin', evil)
      assert.ok(!answer.ok, `${field} ${JSON.stringify(url)} was taken`)
      assert.deepEqual(posts(), [])
    }
  }
})
await check('it moves the place of the token with a redirect', async () => {
  for (const status of [301, 302, 307, 308]) {
    told({ routes: { '/token': (_req, res) => { res.writeHead(status, { location: `${ELSEWHERE}/token` }); res.end() } } })
    const pending = await good('begin', evil)
    await bad('finish', { pending, callback: answerTo(pending) }, 'Auth', new RegExp(`${status}`))
    assert.ok(!heard.some(h => h.place === 'elsewhere'))
  }
})
await check('it moves its description with a redirect', async () => {
  told({ routes: { '/.well-known/oauth-authorization-server': (_req, res) => { res.writeHead(302, { location: `${ELSEWHERE}/x` }); res.end() } } })
  await bad('begin', evil, 'Auth', /does not describe itself/)
  assert.ok(!heard.some(h => h.place === 'elsewhere'))
})
await check('it answers with a token that nobody can use', async () => {
  const t = template().token
  for (const token of [{}, [], 'null', '"x"', '<html>', '', { ...t, token_type: 'DPoP' }, { ...t, token_type: undefined }, { ...t, access_token: '' }, { ...t, access_token: { a: 1 } }]) {
    told({ token })
    const pending = await good('begin', evil)
    await bad('finish', { pending, callback: answerTo(pending) }, 'Auth', /cannot be read/)
  }
})
await check('it puts a header into the token', async () => {
  told({ token: { ...template().token, access_token: 'a\r\nx-admin: yes' } })
  const pending = await good('begin', evil)
  const login = await pulse('finish', { pending, callback: answerTo(pending) })
  if (login.ok) assert.ok(!(await pulse('call', { ...evil, tool: 'read', login: login.text })).ok)
  assert.ok(!heard.some(h => h.authorization?.includes('a')))
})
await check('it gives a strange lifetime', async () => {
  for (const expires_in of ['9223372036854775807', '-1', '-9223372036854775808', '0', 'null', '"3600"', '3600.0', '1e3', '1e400', '"soon"', '"NaN"', '[]']) {
    told({ token: `{"access_token":"t","token_type":"bearer","expires_in":${expires_in}}` })
    const pending = await good('begin', evil)
    let answer
    try { answer = await pulse('finish', { pending, callback: answerTo(pending) }) } catch (error) { throw new Error(`expires_in ${expires_in} stopped the program: ${error.stderr || error.message}`) }
    assert.ok(answer.ok, `expires_in ${expires_in}: ${answer.text}`)
  }
})
await check('it sends a challenge full of nonsense', async () => {
  for (const challenge of ['', 'Bearer', 'Bearer resource_metadata="', 'Bearer resource_metadata=', `Bearer =, ,,= "x", resource_metadata="${EVIL}/about`, 'Bearer '.repeat(500), `Basic realm="resource_metadata=${ELSEWHERE}/about"`, `Negotiate a==, Bearer scope="${'x '.repeat(2000)}"`]) {
    told({ challenge, routes: { '/.well-known/oauth-protected-resource/mcp': (_req, res) => res.end(JSON.stringify(template().about)) } })
    await good('begin', evil)
    assert.ok(!heard.some(h => h.place === 'elsewhere'))
  }
})
await check('it sends too much', async () => {
  const lots = JSON.stringify({ ...template().service, padding: 'x'.repeat(5_000_000) })
  told({ service: lots })
  assert.ok(!(await pulse('begin', evil)).ok)
  told({ about: '['.repeat(500_000) })
  assert.ok(!(await pulse('begin', evil)).ok)
})
await check('it never answers', async () => {
  told({ routes: { '/token': () => {} } })
  const pending = await good('begin', evil)
  const from = Date.now()
  const answer = await pulse('finish', { pending, callback: answerTo(pending) })
  assert.ok(!answer.ok)
  console.log(`      gave up after ${Math.round((Date.now() - from) / 1000)} s: ${answer.kind}, ${answer.text}`)
})
await check('it refuses every login it gives', async () => {
  told()
  const pending = await good('begin', evil)
  const login = await good('finish', { pending, callback: answerTo(pending) })
  heard = []
  await bad('call', { ...evil, tool: 'read', login }, 'Auth', /sign in/)
  assert.ok(heard.length <= 3, `${heard.length} requests`)
})

for (const s of liars) { s.closeAllConnections(); s.close() }
real.close()
console.log(`${results.filter(Boolean).length} of ${results.length}`)
process.exit(results.every(Boolean) ? 0 : 1)

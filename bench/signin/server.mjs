import { randomUUID } from 'node:crypto'
import * as plain from 'node:http'
import * as secure from 'node:https'
import { InvalidTokenError } from '@modelcontextprotocol/sdk/server/auth/errors.js'
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js'
import { getOAuthProtectedResourceMetadataUrl, mcpAuthMetadataRouter } from '@modelcontextprotocol/sdk/server/auth/router.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import express from 'express'
import { createLocalJWKSet, exportJWK, generateKeyPair, jwtVerify } from 'jose'
import Provider from 'oidc-provider'
import { z } from 'zod'
import { cert, key } from './tls.mjs'

const READ = 'notes:read'
const WRITE = 'notes:write'
export const KNOWN = { id: 'known-app', secret: 'k%n:own +secret/=&' }

export async function listen(handler, port, http) {
  const server = http ? plain.createServer(handler) : secure.createServer({ cert, key }, handler)
  await new Promise((done, fail) => server.once('error', fail).listen(port, '127.0.0.1', done))
  return server
}

export async function start({ http = false, port = 18121, callback = 'http://127.0.0.1:8765/callback', lifetime = 300, pages = {}, proofs = ['client_secret_basic', 'client_secret_post', 'none'] } = {}) {
  const scheme = http ? 'http' : 'https'
  const issuer = `${scheme}://localhost:${port}`
  const servers = { notes: `${scheme}://127.0.0.1:${port + 1}/mcp`, diary: `${scheme}://127.0.0.1:${port + 2}/mcp` }
  const log = { registered: 0, tokens: [], refused: [], accepted: [] }
  const settings = { lifetime }

  const { privateKey } = await generateKeyPair('RS256', { extractable: true })
  const jwk = { ...(await exportJWK(privateKey)), kid: 'one', use: 'sig', alg: 'RS256' }
  const { kty, n, e, kid, alg } = jwk
  const keys = createLocalJWKSet({ keys: [{ kty, n, e, kid, alg, use: 'sig' }] })

  const provider = new Provider(issuer, {
    jwks: { keys: [jwk] },
    cookies: { keys: [randomUUID()] },
    clients: [{
      client_id: KNOWN.id, client_secret: KNOWN.secret, redirect_uris: [callback], application_type: 'native',
      grant_types: ['authorization_code', 'refresh_token'], token_endpoint_auth_method: 'client_secret_basic',
    }],
    clientAuthMethods: proofs,
    scopes: ['offline_access'],
    pkce: { required: () => true },
    rotateRefreshToken: () => true,
    issueRefreshToken: async (_ctx, client, code) => client.grantTypeAllowed('refresh_token') && code.scopes.has('offline_access'),
    findAccount: (_ctx, id) => ({ accountId: id, claims: () => ({ sub: id }) }),
    ttl: { AccessToken: () => settings.lifetime, AuthorizationCode: 60, RefreshToken: 86400, Grant: 86400, Interaction: 600, Session: 86400 },
    fetch: async (url, { dispatcher, ...options }) => pages[url] ? Response.json(pages[url]) : fetch(url, options),
    features: {
      devInteractions: { enabled: true },
      registration: { enabled: true },
      revocation: { enabled: true },
      clientIdMetadataDocument: { enabled: proofs.includes('none'), ack: 'draft-03' },
      resourceIndicators: {
        enabled: true,
        getResourceServerInfo: (_ctx, resource) => {
          if (!Object.values(servers).includes(resource)) throw new Provider.errors.InvalidTarget()
          return { scope: `${READ} ${WRITE}`, audience: resource, accessTokenTTL: settings.lifetime, accessTokenFormat: 'jwt', jwt: { sign: { alg: 'RS256' } } }
        },
        useGrantedResource: () => true,
      },
    },
  })
  provider.on('registration_create.success', () => log.registered++)
  provider.on('grant.success', ctx => log.tokens.push({ grant: ctx.oidc.params.grant_type, client: ctx.oidc.client.clientId, auth: ctx.oidc.client.clientAuthMethod, resource: ctx.oidc.params.resource }))
  provider.on('grant.error', (ctx, error) => log.refused.push(`${error.error}: ${error.error_detail ?? error.error_description}`))

  const metadata = {
    issuer, authorization_endpoint: `${issuer}/auth`, token_endpoint: `${issuer}/token`, response_types_supported: ['code'],
  }
  const verifier = url => ({
    async verifyAccessToken(token) {
      try {
        const { payload } = await jwtVerify(token, keys, { issuer, audience: url, typ: 'at+jwt', algorithms: ['RS256'] })
        return { token, clientId: payload.client_id, scopes: payload.scope.split(' '), expiresAt: payload.exp, resource: new URL(payload.aud), extra: { user: payload.sub } }
      } catch (error) {
        throw new InvalidTokenError(error.code ?? 'bad token')
      }
    },
  })

  function site(name, url) {
    const notes = [`The first page of the ${name}.`]
    const app = express()
    const gate = requiredScopes => requireBearerAuth({ verifier: verifier(url), requiredScopes, resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(new URL(url)), expectedResource: url })
    const [reader, writer] = [gate([READ]), gate([READ, WRITE])]
    app.use(mcpAuthMetadataRouter({ oauthMetadata: metadata, resourceServerUrl: new URL(url), scopesSupported: [READ], resourceName: name }))
    app.use(express.json())
    app.all('/mcp', (req, res, next) => (req.body?.params?.name === 'write' ? writer : reader)(req, res, next), async (req, res) => {
      const server = new McpServer({ name, version: '1.0.0' })
      server.registerTool('read', { description: 'Reads the notes.', inputSchema: {} }, async (_args, { authInfo }) => {
        log.accepted.push({ name, user: authInfo.extra.user, client: authInfo.clientId })
        return { content: [{ type: 'text', text: `${authInfo.extra.user}: ${notes.join(' ')}` }] }
      })
      server.registerTool('write', { description: 'Adds a note.', inputSchema: { text: z.string() } }, async ({ text }) => {
        notes.push(text)
        return { content: [{ type: 'text', text: 'Written.' }] }
      })
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
      res.on('close', () => { transport.close(); server.close() })
      await server.connect(transport)
      await transport.handleRequest(req, res, req.body)
    })
    return app
  }

  const open = [
    await listen(provider.callback(), port, http),
    await listen(site('notes', servers.notes), port + 1, http),
    await listen(site('diary', servers.diary), port + 2, http),
  ]
  return { issuer, servers, log, settings, provider, close: () => { for (const s of open) { s.closeAllConnections(); s.close() } } }
}

if (import.meta.main) {
  const http = !process.argv.includes('--https')
  const { issuer, servers } = await start({ http })
  console.log(`MCP server   ${servers.notes}\nsign-in      ${issuer} (any name and password)\nknown app    ${KNOWN.id}`)
}

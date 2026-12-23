import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { afterEach, test } from 'node:test'

const source = readFileSync(new URL('chat.js', import.meta.url), 'utf8')
const real = { instantiate: WebAssembly.instantiate, fetch: globalThis.fetch }
const settled = () => new Promise(done => setTimeout(done, 5))

afterEach(() => {
  WebAssembly.instantiate = real.instantiate
  globalThis.fetch = real.fetch
})

async function page({ orders = [], onTake = () => {}, onStep = () => {} } = {}) {
  const memory = new WebAssembly.Memory({ initial: 1 })
  const seen = { takes: [], requests: [], frames: 0, live: 0 }
  let top = 16
  const wasm = {
    memory,
    blood_alloc(size) {
      const at = top
      top += size
      while (top > memory.buffer.byteLength) memory.grow(1)
      seen.live += size
      return at
    },
    blood_free(_at, size) { seen.live -= size },
    chat_post(_handle, at, room) {
      if (orders.length === 0) return 0
      const bytes = new TextEncoder().encode(JSON.stringify(orders[0]))
      if (bytes.length <= room) {
        new Uint8Array(memory.buffer, at, bytes.length).set(bytes)
        orders.shift()
      }
      return bytes.length
    },
    chat_take(_handle, run, what, at, size) {
      const take = { run, what, bytes: [...new Uint8Array(memory.buffer, at, size)] }
      seen.takes.push(take)
      onTake(take)
    },
    open_surface: () => 7n,
    step_surface: () => { onStep(); return 1 },
    edit_surface: () => true,
    close_surface: () => true,
  }
  const surface = {
    addEventListener() {},
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
    dispatchEvent: () => { seen.frames += 1 },
  }
  globalThis.document = { getElementById: () => surface }
  globalThis.PointerEvent = class {}
  globalThis.requestAnimationFrame = draw => setTimeout(draw, 0)
  WebAssembly.instantiate = async () => ({ module: {}, instance: { exports: wasm } })
  new Function(source)()
  const { instance } = await WebAssembly.instantiate()
  return { app: instance.exports, seen, orders }
}

function serve(seen, answer) {
  globalThis.fetch = async (url, request) => {
    seen.requests.push({ url, ...request })
    return answer(seen.requests.length, request.signal)
  }
}

const reply = (pieces, status = 200) => new Response(new ReadableStream({
  start(out) {
    for (const p of pieces) out.enqueue(Uint8Array.from(p))
    out.close()
  },
}), { status })

const silent = signal => new Response(new ReadableStream({
  start(out) { signal.addEventListener('abort', () => out.error(signal.reason)) },
}))

const order = (run, body = '{}') => ({ run, url: '/chat', headers: { 'content-type': 'application/json' }, body })
const kinds = seen => seen.takes.map(t => [t.run, t.what])

test('the module gets the status, each piece as it came, and the end', async () => {
  const { app, seen } = await page({ orders: [order(1, '{"say":"é"}')] })
  serve(seen, () => reply([[100, 195], [169, 0, 255]], 409))
  assert.equal(app.open_surface(1, 2, false), 7n)
  await settled()
  assert.deepEqual(seen.requests.map(r => [r.url, r.method, r.body]), [['/chat', 'POST', '{"say":"é"}']])
  assert.equal(seen.requests[0].headers['content-type'], 'application/json')
  assert.deepEqual(seen.takes, [
    { run: 1, what: 409, bytes: [] },
    { run: 1, what: 0, bytes: [100, 195] },
    { run: 1, what: 0, bytes: [169, 0, 255] },
    { run: 1, what: 1, bytes: [] },
  ])
  assert.ok(seen.frames > 0)
})

test('a request and a reply larger than the memory at hand arrive whole', async () => {
  const body = 'x'.repeat(200000)
  const piece = Array.from({ length: 300000 }, (_, i) => i % 251)
  const { app, seen } = await page({ orders: [order(1, body)] })
  serve(seen, () => reply([piece]))
  app.open_surface()
  await settled()
  assert.equal(seen.requests[0].body, body)
  const got = seen.takes.filter(t => t.what === 0).flatMap(t => t.bytes)
  assert.ok(Buffer.from(got).equals(Buffer.from(piece)))
  assert.ok(seen.live < 400000)
})

test('a server that is not there and a reply that breaks are reported', async () => {
  const { app, seen } = await page({ orders: [order(1)] })
  serve(seen, () => { throw new TypeError('no route') })
  app.open_surface()
  await settled()
  assert.deepEqual(kinds(seen), [[1, 2]])

  const next = await page({ orders: [order(1)] })
  serve(next.seen, () => new Response(new ReadableStream({
    pull(out) { out.error(new TypeError('cut off')) },
  })))
  next.app.open_surface()
  await settled()
  assert.deepEqual(kinds(next.seen), [[1, 200], [1, 2]])
})

test('an approval goes out after the click, and its reply comes back', async () => {
  const approval = '{"resume":[{"interruptId":"h1","status":"resolved","payload":{"approved":true}}]}'
  const orders = [order(1)]
  const { app, seen } = await page({ orders, onStep: () => orders.push(order(2, approval)) })
  serve(seen, n => reply([[n]]))
  app.open_surface()
  await settled()
  assert.equal(seen.requests.length, 1)
  assert.equal(app.step_surface(7n), 1)
  await settled()
  assert.equal(seen.requests.length, 2)
  assert.equal(seen.requests[1].body, approval)
  assert.deepEqual(seen.takes.slice(3), [
    { run: 2, what: 200, bytes: [] },
    { run: 2, what: 0, bytes: [2] },
    { run: 2, what: 1, bytes: [] },
  ])
})

test('an approval that is given while a reply is read goes out at once', async () => {
  const orders = [order(1)]
  const { app, seen } = await page({ orders, onTake: t => { if (t.run === 1 && t.what === 1) orders.push(order(2, 'yes')) } })
  serve(seen, n => reply([[n]]))
  app.open_surface()
  await settled()
  assert.deepEqual(seen.requests.map(r => r.body), ['{}', 'yes'])
})

test('a newer run and a stop end the request before, and nothing more of it is told', async () => {
  const orders = [order(1)]
  const { app, seen } = await page({ orders })
  serve(seen, (n, signal) => n < 3 ? silent(signal) : reply([]))
  app.open_surface()
  await settled()
  orders.push(order(2))
  app.edit_surface(7n)
  await settled()
  assert.deepEqual(seen.requests.map(r => r.signal.aborted), [true, false])
  orders.push({ run: 3 })
  app.step_surface(7n)
  await settled()
  assert.equal(seen.requests.length, 2)
  assert.ok(seen.requests[1].signal.aborted)
  assert.deepEqual(kinds(seen), [[1, 200], [2, 200]])
})

test('closing the page ends its request', async () => {
  const { app, seen } = await page({ orders: [order(1)] })
  serve(seen, (_, signal) => silent(signal))
  app.open_surface()
  await settled()
  app.close_surface(7n)
  await settled()
  assert.ok(seen.requests[0].signal.aborted)
  assert.deepEqual(kinds(seen), [[1, 200]])
})

test('a module that is not a chat is left as it is', async () => {
  const plain = { module: {}, instance: { exports: { add: () => 3 } } }
  globalThis.document = { getElementById: () => null }
  WebAssembly.instantiate = async () => plain
  new Function(source)()
  assert.equal(await WebAssembly.instantiate(), plain)
})

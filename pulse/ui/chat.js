// Load it before the page's `host.js`. The module has to export `chat_post` and `chat_take`: see
// `Remote.post` and `Remote.receive`.

const MORE = 0, ENDED = 1, BROKE = 2
const instantiate = WebAssembly.instantiate

WebAssembly.instantiate = async (...args) => {
  const made = await instantiate(...args)
  const e = made.instance?.exports
  if (!e?.chat_post) return made
  WebAssembly.instantiate = instantiate
  return { module: made.module, instance: { exports: connect(e) } }
}

function connect(e) {
  let handle = 0n, at = 0, room = 0, stop = null, frame = 0

  function hold(size) {
    if (size <= room) return at
    if (at) e.blood_free(at, room)
    room = Math.max(size, 4096)
    at = e.blood_alloc(room, 16) >>> 0
    return at
  }

  function post() {
    if (!handle) return
    for (;;) {
      const n = e.chat_post(handle, hold(1), room) >>> 0
      if (n === 0) return
      if (n > room) { hold(n); continue }
      run(JSON.parse(new TextDecoder().decode(new Uint8Array(e.memory.buffer, at, n))))
    }
  }

  function take(run, what, bytes = new Uint8Array(0)) {
    if (!handle) return
    const p = hold(Math.max(bytes.length, 1))
    new Uint8Array(e.memory.buffer, p, bytes.length).set(bytes)
    e.chat_take(handle, run, what, p, bytes.length)
    post()
    frame ||= requestAnimationFrame(() => { frame = 0; draw() })
  }

  async function run({ run, url, headers, body }) {
    stop?.abort()
    if (!url) return
    const { signal } = stop = new AbortController()
    try {
      const response = await fetch(url, { method: 'POST', headers, body, signal })
      take(run, response.status)
      const reader = response.body.getReader()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        take(run, MORE, value)
      }
      take(run, ENDED)
    } catch (error) {
      if (signal.aborted) return
      take(run, BROKE)
      if (error instanceof WebAssembly.RuntimeError) throw error
    }
  }

  return {
    ...e,
    open_surface(...a) { handle = e.open_surface(...a); post(); return handle },
    step_surface(...a) { const ok = e.step_surface(...a); post(); return ok },
    edit_surface(...a) { const ok = e.edit_surface(...a); post(); return ok },
    close_surface(h) { stop?.abort(); handle = 0n; return e.close_surface(h) },
  }
}

// `host.js` draws after an event and offers no call for it. The pointer where it already is
// changes nothing else.
let pointer = null
const remember = e => { if (e.isTrusted && e.isPrimary) pointer = e }

function draw() {
  const surface = document.getElementById('surface')
  const box = surface.getBoundingClientRect()
  const inside = pointer && pointer.type !== 'pointerleave'
  surface.dispatchEvent(new PointerEvent('pointermove', {
    isPrimary: true,
    pointerId: pointer?.pointerId ?? 1,
    clientX: inside ? pointer.clientX : box.left - 1,
    clientY: inside ? pointer.clientY : box.top - 1,
  }))
}

for (const type of ['pointermove', 'pointerdown', 'pointerup', 'pointerleave']) {
  document.getElementById('surface')?.addEventListener(type, remember)
}

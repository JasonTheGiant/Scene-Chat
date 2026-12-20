// A tiny Chrome DevTools Protocol driver for headless Edge, for the README's recordings.
// Usage from another .mjs: import { open } from './cdp.mjs'; const p = await open(9333, 5199)
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export async function open(debugPort, appPort) {
  const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json()
  const t = targets.find((x) => x.type === 'page' && x.url.includes(`:${appPort}`)) ?? targets.find((x) => x.type === 'page')
  const ws = new WebSocket(t.webSocketDebuggerUrl)
  await new Promise((r, j) => {
    ws.onopen = r
    ws.onerror = j
  })
  let n = 0
  const waiting = new Map()
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data)
    if (m.id && waiting.has(m.id)) {
      const { r, j } = waiting.get(m.id)
      waiting.delete(m.id)
      m.error ? j(new Error(JSON.stringify(m.error))) : r(m.result)
    }
  }
  const send = (method, params = {}) =>
    new Promise((r, j) => {
      const id = ++n
      waiting.set(id, { r, j })
      ws.send(JSON.stringify({ id, method, params }))
    })
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const evaluate = async (expr) => {
    const res = await send('Runtime.evaluate', { expression: `(async () => { ${expr} })()`, awaitPromise: true, returnByValue: true })
    if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description ?? JSON.stringify(res.exceptionDetails))
    return res.result.value
  }
  const p = {
    send,
    sleep,
    evaluate,
    async size(width, height, scale = 1, mobile = false) {
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile })
      if (mobile) await send('Emulation.setTouchEmulationEnabled', { enabled: true })
    },
    async go(url) {
      await send('Page.navigate', { url })
      await sleep(400)
      await send('Page.reload', { ignoreCache: true })
      await sleep(2500)
    },
    async shot(file, clip) {
      const r = await send('Page.captureScreenshot', { format: 'png', ...(clip ? { clip: { ...clip, scale: 1 } } : {}) })
      writeFileSync(file, Buffer.from(r.data, 'base64'))
    },
    /** Centre of the first element matching a selector (and, optionally, containing a text). */
    async where(sel, text) {
      return evaluate(`const els = [...document.querySelectorAll(${JSON.stringify(sel)})].filter(e => ${text ? `e.textContent.includes(${JSON.stringify(text)})` : 'true'} && e.getBoundingClientRect().width > 0); const e = els[0]; if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2, w: b.width, h: b.height, top: b.y, left: b.x }`)
    },
    async rect(sel) {
      return evaluate(`const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height }`)
    },
    async move(x, y) {
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
    },
    async click(sel, text) {
      const w = await p.where(sel, text)
      if (!w) throw new Error(`nothing matches ${sel} ${text ?? ''}`)
      await p.clickAt(w.x, w.y)
      return w
    },
    async clickAt(x, y) {
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
    },
    async type(s, perChar = 45) {
      for (const ch of s) {
        await send('Input.insertText', { text: ch })
        await sleep(perChar)
      }
    },
    async key(key, code = key, keyCode = 0) {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: keyCode })
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode })
    },
    /**
     * Records frames into dir while `act` runs (and for `tail` ms after), as fast as screenshots come;
     * writes frames.json with each frame's time. A clip limits the frames to part of the page.
     */
    async record(dir, act, { clip, tail = 0, every = 70 } = {}) {
      mkdirSync(dir, { recursive: true })
      const frames = []
      let on = true
      const loop = (async () => {
        while (on) {
          const t0 = Date.now()
          const r = await send('Page.captureScreenshot', { format: 'png', ...(clip ? { clip: { ...clip, scale: 1 } } : {}) })
          const f = join(dir, `f${String(frames.length).padStart(4, '0')}.png`)
          writeFileSync(f, Buffer.from(r.data, 'base64'))
          frames.push({ file: f, t: t0 })
          const left = every - (Date.now() - t0)
          if (left > 0) await sleep(left)
        }
      })()
      await act()
      await sleep(tail)
      on = false
      await loop
      writeFileSync(join(dir, 'frames.json'), JSON.stringify(frames))
      return frames.length
    },
    close() {
      ws.close()
    }
  }
  return p
}

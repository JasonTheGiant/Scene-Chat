import { open } from './cdp.mjs'
const chat = process.argv[2]
const p = await open(9333, 5199)
await p.size(1280, 800, 1)
await p.go(`http://127.0.0.1:5199/#/chat/${chat}?settings`)
await p.sleep(800)
await p.click('.set-item', 'Help & guides')
await p.sleep(700)
await p.click('.help-tour')
await p.sleep(300)
await p.evaluate(`const s = document.createElement('style'); s.textContent = '.wl-buttons{display:none !important} .wl-backdrop{background:#0b0a10 !important; backdrop-filter:none !important}'; document.head.appendChild(s)`)
for (const page of [0, 1, 2]) {
  if (page) {
    await p.evaluate(`const s = document.querySelector('.wl-buttons .btn.primary'); s.click()`)
  }
  await p.sleep(60)
  const r = await p.rect('.wl')
  const clip = { x: Math.floor(r.x), y: Math.floor(r.y), width: Math.ceil(r.width), height: Math.ceil(r.height) }
  const n = await p.record(`frames/welcome${page}`, () => p.sleep(9000), { clip, every: 60 })
  console.log('page', page, clip, 'frames', n)
}
p.close()

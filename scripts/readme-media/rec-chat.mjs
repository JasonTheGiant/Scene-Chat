import { open } from './cdp.mjs'
import { addPointer, glide, tap, tapOn, hidePointer } from './pointer.mjs'
const chat = process.argv[2]
const p = await open(9333, 5199)
await p.size(1280, 800, 1)
await p.go(`http://127.0.0.1:5199/#/chat/${chat}`)
await addPointer(p, 700, 520)
const n = await p.record('frames/chat', async () => {
  await p.sleep(900)
  await tapOn(p, '.composer-input')
  await p.sleep(250)
  await p.type('*I climb up to the observation deck and stare out of the viewport.* Is that... a nebula?', 38)
  await p.sleep(500)
  await tapOn(p, '.send-main')
  await p.sleep(1100)
  await tapOn(p, '.send-kind[data-kind="text"]')
  await p.sleep(350)
  await hidePointer(p)
  // until the reply is written
  for (let i = 0; i < 200; i++) {
    await p.sleep(150)
    const busy = await p.evaluate(`return !!document.querySelector('.send-btn.stop')`)
    if (!busy && i > 10) break
  }
}, { tail: 2500 })
console.log('frames', n)
p.close()

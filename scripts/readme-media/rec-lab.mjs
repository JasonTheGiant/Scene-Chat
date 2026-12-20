import { open } from './cdp.mjs'
import { addPointer, glide, tapOn } from './pointer.mjs'
const p = await open(9333, 5199)
await p.size(1280, 800, 1)
await p.go('http://127.0.0.1:5199/#/lab')
await addPointer(p, 900, 640)
const n = await p.record('frames/lab', async () => {
  await p.sleep(800)
  await tapOn(p, 'textarea')
  await p.sleep(200)
  await p.type('Find me a fast video model for this PC and set it up.', 38)
  await p.sleep(400)
  await p.key('Enter', 'Enter', 13)
  await glide(p, 1240, 400)
  for (let i = 0; i < 200; i++) {
    await p.sleep(150)
    const asked = await p.evaluate(`return document.body.innerText.includes('Shall I download')`)
    if (asked) break
  }
  await p.sleep(1500)
}, { tail: 1500 })
console.log('frames', n)
await p.shot('look-lab2.png')
p.close()

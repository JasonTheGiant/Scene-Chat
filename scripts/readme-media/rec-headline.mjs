// The README's headline GIF: one turn of Juno's chat sent as a video. The player types a line and sends
// it with video, the reply streams in, the picture renders, then the video, which plays once in full screen.
// The stand-in ComfyUI (demo.ts with SCENECHAT_DEMO_MEDIA) renders in a few seconds.
// Usage: node rec-headline.mjs <Juno's chat id>   (frames go to frames/headline)
import { writeFileSync } from 'node:fs'
import { open } from './cdp.mjs'
import { addPointer, tapOn, hidePointer, glide } from './pointer.mjs'
const chat = process.argv[2]
const p = await open(9333, 5199)
await p.size(1280, 800, 1)
await p.go(`http://127.0.0.1:5199/#/chat/${chat}`)
// no draft left from an earlier take
await p.evaluate(`sessionStorage.clear()`)
await p.go(`http://127.0.0.1:5199/#/chat/${chat}`)
await addPointer(p, 700, 520)
const until = async (expr, ms) => {
  for (let t = 0; t < ms; t += 150) {
    if (await p.evaluate(`return !!(${expr})`)) return true
    await p.sleep(150)
  }
  return false
}
// the owner tags the picture and the video public as they come (the scene panel then says so, not "not rated")
const api = async (name, ...args) => (await (await fetch(`http://127.0.0.1:5199/api/call/${name}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ args }) })).json()).result
let tagged = { image: false, video: false }
const tagger = setInterval(async () => {
  const c = await api('chats:get', chat).catch(() => undefined)
  const s = c?.messages.at(-1)?.swipes.at(-1)
  if (!s || c.messages.length < 3) return
  for (const what of ['image', 'video']) {
    const file = what === 'image' ? s.image?.file : s.image?.video?.file
    if (file && !tagged[what]) {
      tagged[what] = true
      await api('media:rate', chat, s.id, what, 'public')
    }
  }
}, 300)
const n = await p.record(
  'frames/headline',
  async () => {
    await p.sleep(900)
    await tapOn(p, '.composer-input')
    await p.sleep(250)
    await p.type('*Red searchlights sweep the stalls as three drones drop out of the rain.* Juno... those are Halcyon enforcers.', 32)
    await p.sleep(500)
    await tapOn(p, '.send-main')
    await p.sleep(1000)
    await tapOn(p, '.send-kind[data-kind="video"]')
    await p.sleep(700)
    // with a high-quality length set, a video is sent at the standard one
    if (await p.where('.send-quality-menu button', 'Standard')) {
      await tapOn(p, '.send-quality-menu button', 'Standard')
      await p.sleep(350)
    }
    await hidePointer(p)
    // the reply, the picture and the video
    console.log('video in place:', await until(`[...document.querySelectorAll('.scene-clip video')].some(v => v.readyState >= 2)`, 90000))
    while (!tagged.video) await p.sleep(100)
    await p.sleep(1200)
    // into full screen with the player's own button, and played from its start
    await p.evaluate(`const v = [...document.querySelectorAll('.scene-clip video')].pop(); v.scrollIntoView({ block: 'center' }); v.pause()`)
    await p.sleep(300)
    const clip = await p.where('.scene-clip video')
    await p.evaluate(`document.getElementById('demo-ptr').style.display = ''`)
    await glide(p, clip.x, clip.y)
    await p.move(clip.x, clip.y)
    await p.sleep(200)
    // the controls hide when the mouse rests, so it is moved onto the button itself before each try
    let open = false
    for (let i = 0; i < 4 && !open; i++) {
      const b = await p.where('.scene-clip .vp-btn[aria-label="Full screen"]')
      if (b) {
        await p.move(b.x, b.y)
        await tapOn(p, '.scene-clip .vp-btn[aria-label="Full screen"]')
      }
      open = await until(`document.querySelector('.lightbox.video video')`, 1500)
      if (!open) await p.move(clip.x, clip.y)
    }
    await hidePointer(p)
    console.log('full screen:', open)
    await p.evaluate(`const v = document.querySelector('.lightbox.video video'); v.muted = true; v.currentTime = 0; await v.play()`)
    // when it started and where the picture sits (the element is the screen; the picture is fitted in it)
    const rect = await p.evaluate(`const v = document.querySelector('.lightbox.video video'); const b = v.getBoundingClientRect(); const k = Math.min(b.width / v.videoWidth, b.height / v.videoHeight); const w = v.videoWidth * k, h = v.videoHeight * k; return [Math.round(b.x + (b.width - w) / 2), Math.round(b.y + (b.height - h) / 2), Math.round(w), Math.round(h)]`)
    writeFileSync('frames/headline/clip.json', JSON.stringify({ t: Date.now(), rect }))
    await p.sleep(5400)
  },
  { tail: 300 }
)
clearInterval(tagger)
console.log('frames', n)
p.close()

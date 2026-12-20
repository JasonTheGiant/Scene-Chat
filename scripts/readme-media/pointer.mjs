// A drawn pointer for recordings (headless screenshots show no mouse): glides to a point, then clicks with a ripple.
export async function addPointer(p, x = 640, y = 500) {
  await p.evaluate(`
    if (!document.getElementById('demo-ptr')) {
      const s = document.createElement('style'); s.textContent = '#demo-ptr{position:fixed;z-index:2147483647;pointer-events:none;width:22px;height:22px;margin:-2px 0 0 -3px;transition:left .45s cubic-bezier(.4,0,.2,1),top .45s cubic-bezier(.4,0,.2,1)} #demo-ptr svg{filter:drop-shadow(0 1px 2px rgba(0,0,0,.6))} .demo-rip{position:fixed;z-index:2147483646;pointer-events:none;width:34px;height:34px;margin:-17px 0 0 -17px;border-radius:50%;border:2px solid rgba(255,255,255,.85);animation:demo-rip .5s ease-out forwards} @keyframes demo-rip{from{transform:scale(.3);opacity:1}to{transform:scale(1.3);opacity:0}}'
      document.head.appendChild(s)
      const d = document.createElement('div'); d.id = 'demo-ptr'
      d.innerHTML = '<svg width="22" height="22" viewBox="0 0 22 22"><path d="M3 2 L3 18 L7.5 14 L10.5 20.5 L13.2 19.3 L10.3 13 L16.5 13 Z" fill="white" stroke="black" stroke-width="1.2" stroke-linejoin="round"/></svg>'
      d.style.left = '${x}px'; d.style.top = '${y}px'
      document.body.appendChild(d)
    }`)
}
export async function glide(p, x, y) {
  await p.evaluate(`const d = document.getElementById('demo-ptr'); d.style.left = '${x}px'; d.style.top = '${y}px'`)
  await p.sleep(500)
}
export async function tap(p, x, y) {
  await glide(p, x, y)
  await p.evaluate(`const r = document.createElement('div'); r.className = 'demo-rip'; r.style.left = '${x}px'; r.style.top = '${y}px'; document.body.appendChild(r); setTimeout(() => r.remove(), 600)`)
  await p.clickAt(x, y)
}
export async function tapOn(p, sel, text) {
  const w = await p.where(sel, text)
  if (!w) throw new Error(`nothing matches ${sel} ${text ?? ''}`)
  await tap(p, w.x, w.y)
}
export async function hidePointer(p) {
  await p.evaluate(`const d = document.getElementById('demo-ptr'); if (d) d.style.display = 'none'`)
}

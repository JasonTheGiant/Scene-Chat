import { useEffect, useRef, useState } from 'react'

/**
 * Pinch zoom and panning for something shown at full size (a picture, a video), done here because a
 * phone's own video player cannot be zoomed and the page's own pinch zoom would zoom the whole app.
 *
 * - two fingers pinch and move it, around the point between them; a mouse wheel or a trackpad pinch
 *   zooms around the pointer;
 * - while it is zoomed, one finger (or the mouse) drags it, and it cannot be dragged off the screen;
 * - a double tap zooms in on that spot, or back out;
 * - a single tap is passed on once it is clear it was not the first of two (`onTap`), and a sideways
 *   swipe while it is not zoomed is passed on too (`onSwipe`, -1 for the previous one).
 *
 * The transform is written straight onto the element, not through React, so a pinch follows the
 * fingers frame by frame. Buttons and sliders inside the stage are left alone.
 */
const MAX_ZOOM = 6
const DOUBLE_TAP_ZOOM = 2.5
const DOUBLE_TAP_MS = 280
const TAP_SLOP = 10

interface Options {
  /** a tap that was not part of a double tap; `onMedia` says whether it landed on the picture itself */
  onTap?: (onMedia: boolean) => void
  /** a sideways swipe while not zoomed: -1 towards the previous one, 1 towards the next */
  onSwipe?: (dir: -1 | 1) => void
}

export function useZoomPan(
  stage: React.RefObject<HTMLElement | null>,
  content: React.RefObject<HTMLElement | null>,
  /** when it changes (another picture), the zoom starts over */
  key: unknown,
  options: Options
): { zoomed: boolean; reset: () => void } {
  const [zoomed, setZoomed] = useState(false)
  const opts = useRef(options)
  opts.current = options
  const view = useRef({ s: 1, tx: 0, ty: 0 })
  const resetRef = useRef<() => void>(() => undefined)

  useEffect(() => {
    const st = stage.current
    const el = content.current
    if (!st || !el) return
    const v = view.current
    v.s = 1
    v.tx = 0
    v.ty = 0

    const apply = (animate = false): void => {
      el.style.transition = animate ? 'transform 0.22s ease' : 'none'
      el.style.transform = v.s === 1 && !v.tx && !v.ty ? '' : `translate(${v.tx}px, ${v.ty}px) scale(${v.s})`
      setZoomed(v.s > 1.01)
    }
    // where the element lies when not transformed: its centre and size
    const base = (): { cx: number; cy: number; w: number; h: number } => {
      const r = el.getBoundingClientRect()
      return { cx: r.left + r.width / 2 - v.tx, cy: r.top + r.height / 2 - v.ty, w: r.width / v.s, h: r.height / v.s }
    }
    // keep the point under (px, py) where it is while the zoom goes to `to`
    const zoomAt = (px: number, py: number, to: number, b = base()): void => {
      const qx = (px - b.cx - v.tx) / v.s
      const qy = (py - b.cy - v.ty) / v.s
      v.s = to
      v.tx = px - b.cx - qx * to
      v.ty = py - b.cy - qy * to
    }
    // no zoom below the fitted size, and no empty screen beside an edge that could be filled
    const settle = (): void => {
      v.s = Math.min(MAX_ZOOM, v.s)
      if (v.s <= 1.01) {
        v.s = 1
        v.tx = 0
        v.ty = 0
        return
      }
      const b = base()
      const sr = st.getBoundingClientRect()
      const fit = (t: number, c: number, size: number, lo: number, hi: number): number => {
        if (size <= hi - lo) return 0
        return Math.min(lo - (c - size / 2), Math.max(hi - (c + size / 2), t))
      }
      v.tx = fit(v.tx, b.cx, b.w * v.s, sr.left, sr.right)
      v.ty = fit(v.ty, b.cy, b.h * v.s, sr.top, sr.bottom)
    }
    resetRef.current = () => {
      v.s = 1
      v.tx = 0
      v.ty = 0
      apply(true)
    }
    apply()

    const pointers = new Map<number, { x: number; y: number }>()
    // one finger: where it went down, and the view then
    let one = { x: 0, y: 0, tx: 0, ty: 0 }
    let moved = false
    let multi = false
    let onMedia = false
    // two fingers: distance and midpoint at the start, the view then
    let two = { d: 1, mx: 0, my: 0, s: 1, tx: 0, ty: 0, b: base() }
    let lastTap: { t: number; x: number; y: number } | undefined
    let pendingTap: ReturnType<typeof setTimeout> | undefined

    const startTwo = (): void => {
      const [a, c] = [...pointers.values()]
      two = { d: Math.max(1, Math.hypot(a.x - c.x, a.y - c.y)), mx: (a.x + c.x) / 2, my: (a.y + c.y) / 2, s: v.s, tx: v.tx, ty: v.ty, b: base() }
    }
    const ignored = (e: PointerEvent): boolean => !!(e.target as Element).closest('button, input, select, a, .zoom-ignore')

    const down = (e: PointerEvent): void => {
      if (ignored(e) || (e.pointerType === 'mouse' && e.button !== 0)) return
      try {
        st.setPointerCapture(e.pointerId)
      } catch {
        // a pointer that is already gone
      }
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
      if (pointers.size === 1) {
        one = { x: e.clientX, y: e.clientY, tx: v.tx, ty: v.ty }
        moved = false
        multi = false
        const r = el.getBoundingClientRect()
        onMedia = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom
      } else if (pointers.size === 2) {
        multi = true
        startTwo()
      }
    }
    const move = (e: PointerEvent): void => {
      const p = pointers.get(e.pointerId)
      if (!p) return
      p.x = e.clientX
      p.y = e.clientY
      if (pointers.size >= 2) {
        const [a, c] = [...pointers.values()]
        const d = Math.hypot(a.x - c.x, a.y - c.y)
        const mx = (a.x + c.x) / 2
        const my = (a.y + c.y) / 2
        // the point that was under the fingers' midpoint stays under it, wherever the midpoint goes
        const to = Math.max(0.6, Math.min(MAX_ZOOM * 1.3, two.s * (d / two.d)))
        const qx = (two.mx - two.b.cx - two.tx) / two.s
        const qy = (two.my - two.b.cy - two.ty) / two.s
        v.s = to
        v.tx = mx - two.b.cx - qx * to
        v.ty = my - two.b.cy - qy * to
        apply()
        return
      }
      const dx = e.clientX - one.x
      const dy = e.clientY - one.y
      if (!moved && Math.hypot(dx, dy) > TAP_SLOP) moved = true
      if (moved && v.s > 1.01) {
        v.tx = one.tx + dx
        v.ty = one.ty + dy
        settle()
        apply()
      }
    }
    const up = (e: PointerEvent): void => {
      if (!pointers.has(e.pointerId)) return
      pointers.delete(e.pointerId)
      if (pointers.size === 1) {
        // a pinch became a drag: go on from where the remaining finger is, without a jump
        const [p] = [...pointers.values()]
        one = { x: p.x, y: p.y, tx: v.tx, ty: v.ty }
        moved = true
        return
      }
      if (pointers.size === 2) {
        startTwo()
        return
      }
      if (pointers.size) return
      if (multi) {
        settle()
        apply(true)
        return
      }
      if (e.type === 'pointercancel') return
      if (!moved) {
        const now = performance.now()
        if (lastTap && now - lastTap.t < DOUBLE_TAP_MS && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 40) {
          clearTimeout(pendingTap)
          lastTap = undefined
          if (v.s > 1.01) {
            v.s = 1
            v.tx = 0
            v.ty = 0
          } else {
            zoomAt(e.clientX, e.clientY, DOUBLE_TAP_ZOOM)
            settle()
          }
          apply(true)
          return
        }
        lastTap = { t: now, x: e.clientX, y: e.clientY }
        const media = onMedia
        clearTimeout(pendingTap)
        pendingTap = setTimeout(() => opts.current.onTap?.(media), DOUBLE_TAP_MS)
        return
      }
      if (v.s <= 1.01) {
        const dx = e.clientX - one.x
        const dy = e.clientY - one.y
        if (Math.abs(dx) >= 48 && Math.abs(dx) >= Math.abs(dy) * 1.5) opts.current.onSwipe?.(dx > 0 ? -1 : 1)
      }
    }
    const wheel = (e: WheelEvent): void => {
      if (ignored(e as unknown as PointerEvent)) return
      e.preventDefault()
      zoomAt(e.clientX, e.clientY, Math.max(1, Math.min(MAX_ZOOM, v.s * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)))))
      settle()
      apply()
    }

    st.addEventListener('pointerdown', down)
    st.addEventListener('pointermove', move)
    st.addEventListener('pointerup', up)
    st.addEventListener('pointercancel', up)
    st.addEventListener('wheel', wheel, { passive: false })
    return () => {
      clearTimeout(pendingTap)
      st.removeEventListener('pointerdown', down)
      st.removeEventListener('pointermove', move)
      st.removeEventListener('pointerup', up)
      st.removeEventListener('pointercancel', up)
      st.removeEventListener('wheel', wheel)
      el.style.transform = ''
      el.style.transition = ''
    }
  }, [stage, content, key])

  return { zoomed, reset: () => resetRef.current() }
}

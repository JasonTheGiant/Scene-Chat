import { useEffect, useRef } from 'react'
import { useStore } from './store'

/**
 * Pull-to-refresh for touchscreens. Browsers only offer their own when the page itself scrolls;
 * Scene Chat scrolls inside panels, so the gesture is implemented here: pull down while the area
 * under your finger is already scrolled to its top, release past the threshold, and the page
 * reloads (routes and the live connection bring you back to the same view).
 *
 * Disabled while an editor, settings or the full-size image viewer is open, so a stray pull can
 * never discard unsaved edits. Returns a ref for the indicator element.
 */
const THRESHOLD = 72 // px of (damped) pull needed to refresh
const MAX = 110

function scrollParent(el: Element | null): Element | null {
  for (let n = el; n && n !== document.body; n = n.parentElement) {
    const oy = getComputedStyle(n).overflowY
    if ((oy === 'auto' || oy === 'scroll') && n.scrollHeight > n.clientHeight + 1) return n
  }
  return null
}

export function usePullToRefresh(): React.RefObject<HTMLDivElement | null> {
  const indicator = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!window.matchMedia('(hover: none)').matches) return
    let startX = 0
    let startY = 0
    let pulling = false
    let pull = 0

    const show = (px: number): void => {
      const el = indicator.current
      if (!el) return
      const ready = px >= THRESHOLD
      el.style.transform = `translate(-50%, ${px - 56}px)`
      el.style.opacity = String(Math.min(1, px / 40))
      el.dataset.ready = ready ? 'true' : 'false'
      el.style.setProperty('--turn', `${Math.round((px / THRESHOLD) * 270)}deg`)
    }
    const reset = (): void => {
      const el = indicator.current
      if (!el) return
      el.style.transition = 'transform 0.2s ease, opacity 0.2s ease'
      el.style.transform = 'translate(-50%, -56px)'
      el.style.opacity = '0'
      setTimeout(() => el && (el.style.transition = ''), 220)
    }
    const blocked = (): boolean => {
      const s = useStore.getState()
      return !!(s.editing || s.settingsOpen || s.lightbox)
    }

    const onStart = (e: TouchEvent): void => {
      pulling = false
      pull = 0
      if (e.touches.length !== 1 || blocked()) return
      const target = e.target as Element
      if (target.closest('textarea, input, select, [contenteditable]')) return
      const sc = scrollParent(target)
      if (sc && sc.scrollTop > 0) return
      startX = e.touches[0].clientX
      startY = e.touches[0].clientY
      pulling = true
    }
    const onMove = (e: TouchEvent): void => {
      if (!pulling) return
      const dx = e.touches[0].clientX - startX
      const dy = e.touches[0].clientY - startY
      if (dy <= 0 || Math.abs(dx) > Math.abs(dy)) {
        if (pull > 0) reset()
        pulling = dy > 0 // a sideways or upward drag is not a pull
        pull = 0
        return
      }
      pull = Math.min(MAX, dy * 0.5) // resistance, like native pull-to-refresh
      show(pull)
    }
    const onEnd = (): void => {
      if (!pulling) return
      pulling = false
      if (pull >= THRESHOLD) {
        const el = indicator.current
        if (el) el.dataset.refreshing = 'true'
        location.reload()
      } else reset()
      pull = 0
    }

    window.addEventListener('touchstart', onStart, { passive: true })
    window.addEventListener('touchmove', onMove, { passive: true })
    window.addEventListener('touchend', onEnd, { passive: true })
    window.addEventListener('touchcancel', onEnd, { passive: true })
    return () => {
      window.removeEventListener('touchstart', onStart)
      window.removeEventListener('touchmove', onMove)
      window.removeEventListener('touchend', onEnd)
      window.removeEventListener('touchcancel', onEnd)
    }
  }, [])

  return indicator
}

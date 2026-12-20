import { useSyncExternalStore } from 'react'

/**
 * Layout tier from the viewport width:
 * - phone:   up to 600px  — phones and a foldable's cover screen. One column, slide-out chat list,
 *            scene panel as a full-screen overlay.
 * - tablet:  601–1100px  — an unfolded foldable's near-square inner screen (~790px), small tablets,
 *            narrow desktop windows. Chat and scene side by side, chat list slides out.
 * - desktop: wider       — three columns.
 * Hinge-aware splits for half-folded postures are handled in CSS via viewport segments.
 */
export type Layout = 'phone' | 'tablet' | 'desktop'

const phone = window.matchMedia('(max-width: 600px)')
const tablet = window.matchMedia('(max-width: 1100px)')

const subscribe = (cb: () => void): (() => void) => {
  phone.addEventListener('change', cb)
  tablet.addEventListener('change', cb)
  return () => {
    phone.removeEventListener('change', cb)
    tablet.removeEventListener('change', cb)
  }
}

const current = (): Layout => (phone.matches ? 'phone' : tablet.matches ? 'tablet' : 'desktop')

/** The layout tier right now, for code that is not a component (router.ts). */
export const layoutNow = current

export function useLayout(): Layout {
  return useSyncExternalStore(subscribe, current)
}

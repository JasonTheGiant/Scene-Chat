import { layoutNow } from './useMobile'

/**
 * Whether this page is a fresh launch of the installed app (its icon on the home screen) on a phone
 * or a tablet. There the app opens on the left pane alone, with no page beside it or under it
 * (`startOpen` in the store), and not on the gallery.
 *
 * A fresh launch is: the installed app's own window (display-mode: standalone; an iPhone says it its
 * own way), on the app's root address, in a history entry the app has not written yet. A reload, a
 * pull to refresh and an app that the phone brings back after closing it in the background are all on
 * an entry the app wrote (router.ts marks its entries), and a tap on a notification opens the address
 * of its chat: none of those is a launch, and each lands where it always did. A window wide enough to
 * have the pane beside the page opens on the gallery, as does a tab of a browser.
 */
export function launchedOnPane(): boolean {
  const installed = window.matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true
  const root = location.hash === '' || location.hash === '#' || location.hash === '#/'
  const written = !!(history.state as { sc?: boolean } | null)?.sc
  return installed && root && !written && layoutNow() !== 'desktop'
}

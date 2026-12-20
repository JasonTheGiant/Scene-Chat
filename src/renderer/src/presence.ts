import { onReconnect } from './api'
import { clearNotifications, deviceLabel, pushState } from './push'
import { useStore } from './store'

/**
 * Tells the server that this page is on screen and what it shows (a chat, a lab session, or neither),
 * so that it knows whether a reply or a lab turn is being looked at somewhere (server/notify.ts):
 * only when no page shows it is a notification sent, and a device that has the app on screen is not
 * sent what a reply is doing. A page counts while it is visible and says so every 20 seconds.
 * Hidden, closed, or on a phone that went to sleep, it stops saying so, and the server stops
 * counting it.
 *
 * Coming on screen also clears the app's notifications on this device: whoever opened the app has
 * seen that there was something, however they opened it.
 */

const page = Math.random().toString(36).slice(2) + Date.now().toString(36)
let last = ''
/** This browser's push address, when it has notifications on: how the server knows which device this page is on. */
let device: string | undefined

const visible = (): boolean => document.visibilityState === 'visible'

/** A chat by its id, a lab session as "lab:<id>" (server/notify.ts labKey); '' for anything else the app shows. */
const shown = (): string => {
  const s = useStore.getState()
  // the lab has the main column: no chat is on screen then
  if (s.modelsOpen || s.rulesOpen || s.stylesOpen) return ''
  return (s.labOpen ? (s.labSession ? `lab:${s.labSession}` : undefined) : s.chat?.id) ?? ''
}

function say(force = false): void {
  const on = visible()
  const shows = on ? shown() : ''
  const now = `${on}|${shows}|${device ?? ''}`
  if (!force && now === last) return
  last = now
  // keepalive: the last word of a page that is being hidden or closed still gets out
  void fetch('/api/call/presence:set', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ args: [page, shows, on, deviceLabel(), device ?? null] }), keepalive: true }).catch(() => undefined)
}

/** Which device this is can change while the page is open: notifications are turned on or off in Settings. */
async function whichDevice(): Promise<void> {
  device = (await pushState().catch(() => undefined))?.endpoint
}

/** The page came on screen: the server is told at once, and what the app had put up on this device is taken down. */
function cameOnScreen(): void {
  void clearNotifications()
  // one that was already on its way when the server learned that the app is open: only what says "in progress", never what says "ready"
  setTimeout(() => visible() && void clearNotifications(true), 5000)
}

export function startPresence(): void {
  useStore.subscribe(() => say())
  document.addEventListener('visibilitychange', () => {
    say()
    if (visible()) cameOnScreen()
  })
  window.addEventListener('focus', () => visible() && void clearNotifications())
  window.addEventListener('pagehide', () => say())
  // said again while it holds (the server forgets a page that falls silent), and after the server came back
  setInterval(() => {
    if (visible()) void whichDevice().then(() => say(true))
  }, 20_000)
  onReconnect(() => say(true))
  say(true)
  void whichDevice().then(() => say())
  if (visible()) cameOnScreen()
}

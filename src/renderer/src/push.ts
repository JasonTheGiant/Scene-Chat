import type { PushDevice } from '../../shared/types'
import { useStore } from './store'

/**
 * This browser's side of notifications (the server's is server/push.ts): the service worker that
 * shows them, and the subscription that lets the server reach this browser while the app is closed.
 *
 * A browser allows all of this only on a page it trusts: one that came over https with a certificate
 * the device accepts, or from this PC itself (localhost). On the plain http address of the home
 * network it allows none of it, which is why the app also listens on https (server/tls.ts).
 */

export type PushState =
  /** Not possible on this page: it came over plain http from another device. */
  | 'insecure'
  /** This browser has no push at all (or, on an iPhone, the app is not on the Home Screen yet). */
  | 'unsupported'
  /** The owner said no to notifications in this browser: only the browser's own settings change that. */
  | 'blocked'
  | 'off'
  | 'on'

const supported = (): boolean => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window

/** The worker is served by the app's server with leave to stand for the whole app (server/worker.ts). */
const registration = (): Promise<ServiceWorkerRegistration> => navigator.serviceWorker.register('/api/sw.js', { scope: '/' })

/** An iPhone or iPad whose browser shows the app as a web page: push comes only once it is on the Home Screen. */
export const needsHomeScreen = (): boolean =>
  /iphone|ipad|ipod/i.test(navigator.userAgent) && !(window.matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true)

export async function pushState(): Promise<{ state: PushState; endpoint?: string }> {
  if (!window.isSecureContext) return { state: 'insecure' }
  if (!supported()) return { state: 'unsupported' }
  if (Notification.permission === 'denied') return { state: 'blocked' }
  try {
    // only looked up, not registered: a browser that never turned them on keeps no worker of the app
    const sub = await (await navigator.serviceWorker.getRegistration('/'))?.pushManager.getSubscription()
    return sub && Notification.permission === 'granted' ? { state: 'on', endpoint: sub.endpoint } : { state: 'off' }
  } catch {
    return { state: 'off' }
  }
}

/** What this device is called in the list: the browser and the kind of device, as far as the browser says. */
export function deviceLabel(): string {
  const ua = navigator.userAgent
  const browser = /Edg\//.test(ua) ? 'Edge' : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser'
  const device = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? (/Mobile/.test(ua) ? 'Android phone' : 'Android tablet') : /Windows/.test(ua) ? 'Windows PC' : /Mac OS X/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux PC' : 'device'
  return `${browser} on ${device}`
}

const keyBytes = (base64url: string): Uint8Array<ArrayBuffer> => {
  const bin = atob(base64url.replace(/-/g, '+').replace(/_/g, '/'))
  const out = new Uint8Array(new ArrayBuffer(bin.length))
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

/**
 * Turns notifications on for this browser: asks the owner (the browser's own question), subscribes
 * with the server's key and hands the subscription to the server. Has to be called from a tap.
 */
export async function turnOn(): Promise<PushDevice> {
  if (!window.isSecureContext) throw new Error('This page came over plain http, and a browser gives notifications only to a page that came over https. Open the https address below.')
  if (!supported()) throw new Error(needsHomeScreen() ? 'On an iPhone, add Scene Chat to the Home Screen first (Share → Add to Home Screen) and open it from there.' : 'This browser has no notifications for web apps.')
  const answer = await Notification.requestPermission()
  if (answer !== 'granted') throw new Error(answer === 'denied' ? 'Notifications are blocked for this site in the browser. Allow them in the site settings (the icon beside the address), then try again.' : 'The browser did not get an answer.')
  const reg = await registration()
  await navigator.serviceWorker.ready
  const { publicKey } = await window.api.push.info()
  let sub = await reg.pushManager.getSubscription()
  // a subscription made for another server key (the data folder was replaced) cannot be used: made anew
  const made = sub?.options.applicationServerKey ? btoa(String.fromCharCode(...new Uint8Array(sub.options.applicationServerKey))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : undefined
  if (sub && made !== publicKey) {
    await sub.unsubscribe().catch(() => undefined)
    sub = null
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) })
  return window.api.push.subscribe(sub.toJSON(), deviceLabel())
}

export async function turnOff(): Promise<void> {
  const sub = await (await navigator.serviceWorker.getRegistration('/'))?.pushManager.getSubscription()
  if (!sub) return
  await window.api.push.unsubscribe(sub.endpoint).catch(() => undefined)
  await sub.unsubscribe().catch(() => undefined)
}

/**
 * Takes down the notifications the app has put up on this device. Called when the app comes on
 * screen (presence.ts): opening the app answers them, whether it was opened by a tap on one or not.
 * runningOnly: only those that say what a reply is doing, not one that says a reply is ready.
 */
export async function clearNotifications(runningOnly = false): Promise<void> {
  if (!window.isSecureContext || !('serviceWorker' in navigator)) return
  try {
    const shown = (await (await navigator.serviceWorker.getRegistration('/'))?.getNotifications()) ?? []
    for (const n of shown) if (!runningOnly || (n.data as { running?: boolean } | null)?.running) n.close()
  } catch {
    /* a browser without it: the notifications stay until they are swiped away */
  }
}

/**
 * At start: the worker is kept registered where the browser allows it, and a tap on a notification
 * while the app is open takes this page to the chat or lab session it was about (the worker says which).
 */
export function startPush(): void {
  if (!window.isSecureContext || !('serviceWorker' in navigator)) return
  navigator.serviceWorker.addEventListener('message', (ev: MessageEvent<{ type?: string; url?: string }>) => {
    if (ev.data?.type !== 'scenechat:open' || !ev.data.url) return
    // the store opens it; the address bar follows the store (router.ts)
    const s = useStore.getState()
    const chat = /#\/chat\/([A-Za-z0-9_-]+)/.exec(ev.data.url)?.[1]
    const lab = /#\/lab\/([A-Za-z0-9_-]+)/.exec(ev.data.url)?.[1]
    if (chat && (s.labOpen || s.chat?.id !== chat)) void s.openChat(chat).catch(() => undefined)
    else if (lab && !(s.labOpen && s.labSession === lab)) s.openLab(lab)
  })
  // only where notifications are on: a browser that never asked for them keeps no worker of ours
  if ('Notification' in window && Notification.permission === 'granted') void registration().catch(() => undefined)
}

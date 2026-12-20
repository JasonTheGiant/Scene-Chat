/**
 * What a browser needs from the app to show its notifications, handed out by the server itself (not
 * by the web app's build), so it is the same in live mode and in the built app:
 *
 * - the service worker: the script a browser keeps and wakes when a push message arrives, also with
 *   no page of the app open. It shows the notification, and on a tap brings the app to the chat.
 * - the web app manifest: what makes "Add to Home Screen" an app of its own. An iPhone gives
 *   notifications only to a web app that was added that way.
 *
 * The worker is served from /api/sw.js with the header that lets it stand for the whole app
 * (Service-Worker-Allowed: /). It has no access key to send and needs none: it fetches nothing.
 */

/* The script is text here because it does not run in this program: it runs in the browser, on its own. */
export const SERVICE_WORKER = `// Scene Chat: shows the notifications the server sends (server/push.ts).
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))

self.addEventListener('push', (event) => {
  let message = {}
  try {
    message = event.data ? event.data.json() : {}
  } catch (e) {
    message = {}
  }
  // A message about work in progress (running) takes the place of the one before it without a sound,
  // and stays until the next one comes. The one that says the work is done makes itself heard.
  const quiet = !!(message.running || message.quiet)
  event.waitUntil(
    self.registration.showNotification(message.title || 'Scene Chat', {
      body: message.body || '',
      tag: message.tag,
      renotify: !!message.tag && !quiet,
      silent: quiet,
      requireInteraction: !!message.running,
      icon: '/api/icon.svg',
      data: { url: message.url || '/', running: !!message.running }
    })
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const url = new URL((event.notification.data && event.notification.data.url) || '/', self.location.origin).href
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((pages) => {
      // a page of the app that is open is brought forward and told which chat to show; else a new one
      const page = pages.find((p) => new URL(p.url).origin === self.location.origin)
      if (!page) return self.clients.openWindow(url)
      page.postMessage({ type: 'scenechat:open', url })
      return page.focus().catch(() => undefined)
    })
  )
})
`

/** The app's mark: the clapperboard of its header, on the app's own dark. */
export const ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" rx="112" fill="#0e0d12"/><g fill="none" stroke="#f0568f" stroke-width="30" stroke-linecap="round" stroke-linejoin="round"><path d="M120 214h272v150a26 26 0 0 1-26 26H146a26 26 0 0 1-26-26z"/><path d="M120 214l-14-52a22 22 0 0 1 16-27l232-62a22 22 0 0 1 27 16l10 38z"/><path d="M196 117l48 62M290 92l48 62"/></g></svg>`

export const MANIFEST = JSON.stringify({
  name: 'Scene Chat',
  short_name: 'Scene Chat',
  start_url: '/',
  scope: '/',
  display: 'standalone',
  background_color: '#0e0d12',
  theme_color: '#0e0d12',
  icons: [{ src: '/api/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }]
})

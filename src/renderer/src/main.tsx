import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { api, connectEvents, submitAccessKey } from './api'
import { startPresence } from './presence'
import { startPush } from './push'
import './styles.css'

window.api = api

async function boot(): Promise<void> {
  // the QR-code / link carries ?key=… : remember this device, then drop the key from the address bar
  const url = new URL(location.href)
  const key = url.searchParams.get('key')
  if (key) {
    await submitAccessKey(key).catch(() => false)
    url.searchParams.delete('key')
    history.replaceState(null, '', url.pathname + url.search + url.hash)
  }
  connectEvents()
  // which chat this page shows (for whether a finished reply needs a notification), and the notifications themselves
  startPresence()
  startPush()
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>
  )
}

void boot()

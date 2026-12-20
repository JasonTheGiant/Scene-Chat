import { useCallback, useEffect, useState } from 'react'
import { BellOff, BellRing, Send, Trash2 } from 'lucide-react'
import type { PushInfo } from '../api'
import { errorText } from '../lib'
import { needsHomeScreen, pushState, turnOff, turnOn, type PushState } from '../push'
import { useStore } from '../store'
import type { NotifyRecord, Settings } from '../../../shared/types'

/** What became of a notification, in words. */
function outcomeText(r: NotifyRecord): string {
  if (r.outcome === 'sent') return `sent to ${r.devices === 1 ? '1 device' : `${r.devices ?? 0} devices`}${r.detail ? `; ${r.detail}` : ''}`
  if (r.outcome === 'on-screen') return `not sent: it was on screen${r.detail ? ` (${r.detail})` : ''}`
  if (r.outcome === 'no-devices') return 'not sent: no device has notifications on'
  if (r.outcome === 'off') return 'not sent: notifications are switched off'
  return `could not be sent: ${r.detail ?? 'no device was reached'}`
}

/**
 * Settings → Notifications: a notification when a reply is done and no device has its chat on screen.
 *
 * Each browser turns them on for itself (the button here), and the server keeps the list. A phone
 * has two steps to take first, because its browser gives notifications only to a page that came
 * over https with a certificate the phone trusts: it installs the app's own certificate, and opens
 * the app at its https address. Both are shown here as QR codes.
 */
export default function NotificationsTab({ value, onChange }: { value: Settings['notifications'] | undefined; onChange: (patch: Partial<Settings['notifications']>) => void }): React.JSX.Element {
  const { toast } = useStore()
  const [info, setInfo] = useState<PushInfo | undefined>()
  const [mine, setMine] = useState<{ state: PushState; endpoint?: string }>()
  const [busy, setBusy] = useState(false)
  const n = { enabled: true, names: true, progress: true, ...value }

  const load = useCallback(async (): Promise<void> => {
    const [i, m] = await Promise.all([window.api.push.info().catch(() => undefined), pushState()])
    setInfo(i)
    setMine(m)
  }, [])
  useEffect(() => void load(), [load])
  // the list of what was sent moves while the tab is open
  useEffect(() => {
    const t = setInterval(() => void window.api.push.info().then(setInfo, () => undefined), 8000)
    return () => clearInterval(t)
  }, [])

  const act = async (what: () => Promise<unknown>): Promise<void> => {
    setBusy(true)
    try {
      await what()
    } catch (e) {
      toast(errorText(e))
    }
    await load()
    setBusy(false)
  }
  const test = (id?: string): Promise<void> =>
    act(async () => {
      const r = await window.api.push.test(id)
      if (r.failed.length) toast(r.failed.join(' '))
      else toast(r.sent ? 'Sent. It should appear within a few seconds.' : 'No device has notifications on yet.', 'info')
    })

  const https = info?.https
  const own = mine?.endpoint ? info?.devices.find((d) => d.endpoint === mine.endpoint) : undefined

  return (
    <div className="notify">
      <p className="muted small">
        When a reply is done (its text, and its picture and video when it has them), or the lab hands a turn back (finished, with a question, or
        paused), and no device has that chat or lab session on screen, the devices below get a notification. A tap on it opens the chat, and opening
        the app any other way takes the app's notifications on that device down too. This PC has to be online at that moment: the notification travels through the browser maker's push
        service, encrypted so that only your device can read it.
      </p>

      <h4>This browser</h4>
      {!mine ? (
        <p className="muted">Checking…</p>
      ) : mine.state === 'on' ? (
        <div className="row gap-sm wrap">
          <span className="notify-state on">
            <BellRing size={15} /> Notifications are on here{own ? ` (${own.label})` : ''}
          </span>
          <button className="btn small" disabled={busy} onClick={() => void test(own?.id)}>
            <Send size={13} /> Send a test
          </button>
          <button className="btn small ghost" disabled={busy} onClick={() => void act(turnOff)}>
            <BellOff size={13} /> Turn off here
          </button>
        </div>
      ) : mine.state === 'off' ? (
        <button className="btn primary" disabled={busy} onClick={() => void act(turnOn)}>
          <BellRing size={15} /> Turn on notifications in this browser
        </button>
      ) : mine.state === 'blocked' ? (
        <p className="muted small warn">
          Notifications are blocked for this site in this browser. Allow them in the site's settings (the icon beside the address), then reload.
        </p>
      ) : mine.state === 'unsupported' ? (
        <p className="muted small warn">
          {needsHomeScreen()
            ? 'On an iPhone or iPad, add Scene Chat to the Home Screen first (Share → Add to Home Screen) and open it from there: only then does it offer notifications.'
            : 'This browser has no notifications for web apps.'}
        </p>
      ) : (
        <p className="muted small warn">
          This page came over plain http, and a browser gives notifications only to a page that came over https.{' '}
          {https?.link ? (
            <>
              Follow "On a phone or another computer" below, then open <a href={https.link}>{https.urls[0]}</a>.
            </>
          ) : (
            'Https is not running on the desktop.'
          )}
        </p>
      )}

      <h4>What is sent</h4>
      <label className="check">
        <input type="checkbox" checked={n.enabled} onChange={(e) => onChange({ enabled: e.target.checked })} />
        <span>
          <b>Send notifications</b> — off: no device is sent any, whatever it has turned on.
        </span>
      </label>
      <label className="check">
        <input type="checkbox" checked={n.names} disabled={!n.enabled} onChange={(e) => onChange({ names: e.target.checked })} />
        <span>
          <b>With the character's name</b> (for the lab: the session's title) — off: a notification says "Scene Chat" and that a reply is ready,
          nothing more. A notification never carries the reply itself.
        </span>
      </label>
      <label className="check">
        <input type="checkbox" checked={n.progress} disabled={!n.enabled} onChange={(e) => onChange({ progress: e.target.checked })} />
        <span>
          <b>While a reply is being made</b> — a notification that stays and says what the reply is doing (writing, directing, its picture, its video)
          and how far that is. It changes without a sound, and the one that says the reply is ready takes its place. Off: only that last one is sent.
        </span>
      </label>

      <h4>Devices that have them on</h4>
      {!info ? (
        <p className="muted">Loading…</p>
      ) : info.devices.length ? (
        <div className="notify-devices">
          {info.devices.map((d) => (
            <div key={d.id} className="notify-device">
              <div>
                <b>{d.label}</b>
                {d.endpoint === mine?.endpoint && <em className="hint"> — this browser</em>}
                <div className="muted small">
                  since {new Date(d.addedAt).toLocaleDateString()}
                  {d.lastError && <span className="hint warn"> · last one failed: {d.lastError}</span>}
                </div>
              </div>
              <button className="icon-btn" title="Send a test notification to this device" disabled={busy} onClick={() => void test(d.id)}>
                <Send size={14} />
              </button>
              <button className="icon-btn" title="Remove: this device gets no more notifications" disabled={busy} onClick={() => void act(() => window.api.push.unsubscribe(d.id))}>
                <Trash2 size={14} />
              </button>
            </div>
          ))}
        </div>
      ) : (
        <p className="muted small">None yet.</p>
      )}

      <h4>Recent</h4>
      {!info ? null : info.recent.length ? (
        <div className="notify-recent">
          {info.recent.map((r, i) => (
            <div key={`${r.at}-${i}`} className={`notify-record ${r.outcome}`}>
              <span className="muted small">{new Date(r.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
              <span>
                {r.about && <b>{r.about}: </b>}
                {r.text}
                <em className={`hint ${r.outcome === 'failed' ? 'warn' : ''}`}> — {outcomeText(r)}</em>
              </span>
            </div>
          ))}
        </div>
      ) : (
        <p className="muted small">
          Nothing yet since Scene Chat was started. Every finished reply and lab turn is listed here with whether a notification went out, and why
          not when it did not.
        </p>
      )}

      <h4>On a phone or another computer</h4>
      {!info ? null : !https ? (
        <p className="muted small warn">{info.httpsError ?? 'Https is not running on the desktop, so other devices cannot turn notifications on.'}</p>
      ) : (
        <>
          <p className="muted small">
            A phone's browser gives notifications only to an app it reached over https with a certificate it trusts. Scene Chat makes its own
            certificate on this desktop (no account, nothing leaves the house), and a device has to be told once to trust it. The certificate is
            good only for addresses of a home network, so it cannot be misused for other sites.
          </p>
          <div className="notify-steps">
            <div className="notify-step">
              {https.certQr && <div className="devices-qr" dangerouslySetInnerHTML={{ __html: https.certQr }} />}
              <div className="devices-steps">
                <h4>1. Install the certificate</h4>
                <ol>
                  <li>
                    Scan the code: the phone downloads a small file, scene-chat-ca.crt. It is not opened from the download: it is installed from
                    the phone's Settings.
                  </li>
                  <li>
                    <b>Android:</b> if Chrome asks to connect to nearby devices, allow it (Chrome's app settings → Permissions → Nearby devices):
                    that is its leave to reach this desktop. Then Settings → Security &amp; privacy → More security &amp; privacy → Encryption
                    &amp; credentials → Install a certificate → CA certificate → Install anyway → pick the file from Downloads. (Samsung:
                    Security and privacy → More security settings → Install from device storage.) It warns that the certificate's owner could
                    read traffic: this one is yours, and limited to your home network.
                  </li>
                  <li>
                    <b>iPhone:</b> Settings → Profile Downloaded → Install. Then Settings → General → About → Certificate Trust Settings → switch it
                    on.
                  </li>
                  <li>
                    It is listed as <b>{https.caName}</b>.
                  </li>
                </ol>
              </div>
            </div>
            <div className="notify-step">
              {https.qr && <div className="devices-qr" dangerouslySetInnerHTML={{ __html: https.qr }} />}
              <div className="devices-steps">
                <h4>2. Open Scene Chat over https</h4>
                <ol>
                  <li>
                    Scan this code. It opens <span className="mono">{https.urls[0]}</span> and signs the device in.
                  </li>
                  <li>
                    <b>iPhone:</b> Share → Add to Home Screen, and open it from there.
                  </li>
                  <li>There: Settings → Notifications → Turn on notifications in this browser.</li>
                </ol>
              </div>
            </div>
          </div>
          <p className="muted small">
            Certificate fingerprint (SHA-256), to compare with what the device shows: <span className="mono">{https.fingerprint}</span>
          </p>
        </>
      )}
    </div>
  )
}

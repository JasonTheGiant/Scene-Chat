import { useEffect, useState } from 'react'
import { Copy } from 'lucide-react'
import type { AppInfo } from '../../api'
import { useStore } from '../../store'
import { Field } from './parts'

/** How to open Scene Chat on a phone, tablet or another computer on the same network. */
export default function DevicesSection(): React.JSX.Element {
  const { toast } = useStore()
  const [info, setInfo] = useState<AppInfo | undefined>()
  useEffect(() => {
    window.api.app.info().then(setInfo).catch(() => undefined)
  }, [])
  const copy = (text: string): void =>
    void navigator.clipboard?.writeText(text).then(
      () => toast('Copied', 'info'),
      () => undefined
    )
  if (!info) return <p className="muted">Loading…</p>
  return (
    <div className="devices">
      <p className="muted small">
        Everything runs on this desktop: the models, ComfyUI, your characters and chats, your keys. A phone or another computer on your network only opens it in a browser. Keep this desktop awake and Scene Chat running.
      </p>
      {info.qr && info.link ? (
        <div className="devices-qr-row">
          <div className="devices-qr" dangerouslySetInnerHTML={{ __html: info.qr }} />
          <div className="devices-steps">
            <h4>On your phone</h4>
            <ol>
              <li>Join the same Wi-Fi as this desktop.</li>
              <li>Scan the code with the camera. It opens Scene Chat and signs the phone in.</li>
              <li>
                Optional: browser menu → <b>Add to Home screen</b>, for an icon like an app's.
              </li>
            </ol>
          </div>
        </div>
      ) : (
        <p className="muted">This desktop has no network connection.</p>
      )}
      <Field block label="Address">
        {info.urls.length ? (
          info.urls.map((u) => (
            <div key={u} className="row gap-sm">
              <input className="input mono" readOnly value={u} />
              <button className="icon-btn" title="Copy" onClick={() => copy(u)}>
                <Copy size={14} />
              </button>
            </div>
          ))
        ) : (
          <span className="muted">—</span>
        )}
      </Field>
      <Field block label="Access key" hint="Typed once on each device. The code above includes it.">
        <div className="row gap-sm">
          <input className="input mono" readOnly value={info.accessKey} />
          <button className="icon-btn" title="Copy" onClick={() => copy(info.accessKey)}>
            <Copy size={14} />
          </button>
        </div>
      </Field>
      <p className="muted small">
        Cannot connect? The first time Scene Chat started, Windows may have asked whether Node.js may use the network: it has to be allowed on <b>private</b> networks.
      </p>
    </div>
  )
}

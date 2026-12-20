import { useMemo, useState } from 'react'
import { Copy, Loader2, X } from 'lucide-react'
import { hasLocalVoice, type AssistField, type Character, type VariantSpec } from '../../../shared/types'
import { media, errorText } from '../lib'
import Avatar from './Avatar'
import { chatNameOf } from '../../../shared/names'

const FIELDS: [AssistField, string, string][] = [
  ['appearance', 'Physical description', 'e.g. clean clothes, a leather jacket, longer hair'],
  ['personality', 'Personality & background', "e.g. not guarded, grew up wealthy, never homeless"],
  ['scenario', 'Scenario', 'e.g. we meet at a gallery opening instead'],
  ['firstMessage', 'First message', 'e.g. she greets me warmly'],
  ['exampleDialogue', 'Example dialogue', 'e.g. more playful'],
  ['systemPrompt', 'Direction for this character', ''],
  ['tagline', 'Tagline', ''],
  ['tags', 'Tags', ''],
  ['imageStyle', 'Image style', 'e.g. anime illustration']
]

const preview = (c: Character, f: AssistField): string => {
  const v = f === 'tags' ? c.tags.join(', ') : String(c[f] ?? '')
  return v.length > 140 ? `${v.slice(0, 140)}…` : v
}

/** "Make variant": pick a source character; the reference always carries over, each field is opt-in. */
export default function VariantDialog({
  characters,
  targetId,
  onDone,
  onCancel
}: {
  characters: Character[]
  targetId: string
  onDone: (c: Character) => void
  onCancel: () => void
}): React.JSX.Element {
  const sources = useMemo(() => characters.filter((c) => c.id !== targetId), [characters, targetId])
  const [sourceId, setSourceId] = useState(sources[0]?.id ?? '')
  const source = sources.find((c) => c.id === sourceId)
  const [name, setName] = useState('')
  const [chatName, setChatName] = useState('')
  const [fields, setFields] = useState<VariantSpec['fields']>(() => Object.fromEntries(FIELDS.map(([f]) => [f, { include: true, change: '' }])))
  const [voice, setVoice] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const upField = (f: AssistField, patch: Partial<{ include: boolean; change: string }>): void =>
    setFields((p) => ({ ...p, [f]: { include: true, change: '', ...p[f], ...patch } }))
  const rewrites = FIELDS.filter(([f]) => fields[f]?.include && fields[f]?.change.trim()).length

  const create = async (): Promise<void> => {
    if (!source) return
    setBusy(true)
    setError('')
    try {
      const c = await window.api.chars.makeVariant({ sourceId: source.id, targetId, name: name.trim() || `${source.name} (variant)`, chatName: chatName.trim(), fields, voice })
      onDone(c)
    } catch (e) {
      setError(errorText(e))
      setBusy(false)
    }
  }

  return (
    <div className="candidate-backdrop">
      <div className="candidate variant">
        <div className="row gap-sm">
          <Copy size={18} />
          <h3 className="spacer">Make a variant</h3>
          <button className="icon-btn ghost" aria-label="Close" onClick={onCancel} disabled={busy}>
            <X size={16} />
          </button>
        </div>

        {sources.length === 0 ? (
          <p className="muted">There are no other characters to start from yet.</p>
        ) : (
          <>
            <label className="field">
              <span>Start from</span>
              <div className="row gap-sm">
                {source && <Avatar char={source} size={36} />}
                <select className="input" value={sourceId} onChange={(e) => setSourceId(e.target.value)} disabled={busy}>
                  {sources.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
            </label>

            {source && (
              <div className="variant-ref">
                {source.reference ? (
                  <img src={media('characters', source.id, source.reference)} alt="" draggable={false} />
                ) : (
                  <div className="variant-ref-none">no reference</div>
                )}
                <p className="muted small">
                  {source.reference ? (
                    <>
                      The <b>reference image</b> is always copied, with its identity caption, so the variant keeps {source.name}'s face and
                      body. Clothing changes are fine (it only shows the base layer). If your notes change the face or body — hair colour, build —
                      regenerate the reference afterwards.
                    </>
                  ) : (
                    <>{source.name} has no reference yet, so there's nothing to carry over; create one for the variant afterwards.</>
                  )}
                </p>
              </div>
            )}

            <div className="grid-2">
              <label className="field">
                <span>
                  Card name <em className="hint">— gallery</em>
                </span>
                <input className="input" value={name} placeholder={source ? `${source.name} (variant)` : ''} onChange={(e) => setName(e.target.value)} disabled={busy} />
              </label>
              <label className="field">
                <span>
                  Name in chats <em className="hint">— kept from the source unless changed</em>
                </span>
                <input className="input" value={chatName} placeholder={source ? chatNameOf(source) : ''} onChange={(e) => setChatName(e.target.value)} disabled={busy} />
              </label>
            </div>

            <div className="variant-fields">
              {source &&
                FIELDS.map(([f, label, example]) => {
                  const opt = fields[f] ?? { include: true, change: '' }
                  const original = preview(source, f)
                  return (
                    <div key={f} className={`variant-field ${opt.include ? '' : 'off'}`}>
                      <label className="check">
                        <input type="checkbox" checked={opt.include} onChange={(e) => upField(f, { include: e.target.checked })} disabled={busy} />
                        <span>
                          <b>{label}</b>
                          {!opt.include && <em className="hint"> — starts blank</em>}
                          {opt.include && !opt.change.trim() && <em className="hint"> — copied as is</em>}
                          {opt.include && !!opt.change.trim() && <em className="hint"> — rewritten with your changes</em>}
                        </span>
                      </label>
                      {opt.include && (
                        <>
                          {original && <div className="variant-original">{original}</div>}
                          <textarea
                            className="input"
                            rows={2}
                            value={opt.change}
                            placeholder={`What's different? Leave empty to copy as is.${example ? ` (${example})` : ''}`}
                            onChange={(e) => upField(f, { change: e.target.value })}
                            disabled={busy}
                          />
                        </>
                      )}
                    </div>
                  )
                })}
              {(source?.voice?.voiceId || hasLocalVoice(source)) && (
                <label className="check">
                  <input type="checkbox" checked={voice} onChange={(e) => setVoice(e.target.checked)} disabled={busy} />
                  <span>
                    <b>Voice</b>{' '}
                    <em className="hint">
                      — {[source?.voice?.voiceId && `${source.voice.voiceName ?? 'ElevenLabs voice'} and its settings`, hasLocalVoice(source) && 'the voice on this PC (recording, description)'].filter(Boolean).join('; ')}
                    </em>
                  </span>
                </label>
              )}
            </div>

            {error && <p className="gate-error">{error}</p>}
            <div className="row gap-sm end">
              <button className="btn" onClick={onCancel} disabled={busy}>
                Cancel
              </button>
              <button className="btn primary" onClick={() => void create()} disabled={busy || !source}>
                {busy ? (
                  <>
                    <Loader2 size={15} className="spin" /> {rewrites ? `Writing ${rewrites} field${rewrites > 1 ? 's' : ''}…` : 'Creating…'}
                  </>
                ) : (
                  'Create variant'
                )}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}

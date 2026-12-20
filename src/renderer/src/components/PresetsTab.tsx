import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, Check, ChevronDown, ChevronRight, Download, ExternalLink, FlaskConical, Link2, Loader2, Palette, Save, Square, Trash2, Upload } from 'lucide-react'
import { downloadText } from '../../../shared/lab'
import {
  bytesText,
  PRESET_SECTION_NAMES,
  PRESET_SECTIONS,
  sourceLink,
  sourceText,
  type ModelPreset,
  type PresetFetch,
  type PresetFetchEvent,
  type PresetFile,
  type PresetFileStatus,
  type PresetProgressEvent,
  type PresetSection,
  type PresetView
} from '../../../shared/presets'
import { isLocalModel, type Settings } from '../../../shared/types'
import { AuthRequired, onReconnect } from '../api'
import { errorText } from '../lib'
import { useStore } from '../store'

const JOB_NAMES = { director: 'Director', writer: 'Writer', caption: 'Captions' } as const

const day = (iso: string): string => new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })

/** Hands a preset to the browser as a file to keep or pass on. */
function saveAsFile(preset: ModelPreset): void {
  const name = preset.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'preset'
  const url = URL.createObjectURL(new Blob([JSON.stringify(preset, null, 2)], { type: 'application/json' }))
  const a = document.createElement('a')
  a.href = url
  a.download = `${name}.scene-preset.json`
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}

/** One model file of a preset: whether it is here, where it can be fetched from, and its download while that runs. */
function FileRow({ file, status, fetch, onSource }: { file: PresetFile; status: PresetFileStatus; fetch?: PresetFetch; onSource: (link: string) => Promise<boolean> }): React.JSX.Element {
  const [editing, setEditing] = useState(false)
  const [link, setLink] = useState('')
  const missing = status.state === 'missing'
  const d = fetch?.state === 'downloading' && fetch.download ? downloadText(fetch.download) : undefined
  return (
    <li className={`preset-file ${missing ? 'missing' : ''}`}>
      <div className="preset-file-line">
        {fetch?.state === 'downloading' || fetch?.state === 'waiting' ? <Loader2 size={14} className="spin" /> : missing ? <AlertTriangle size={14} className="preset-warn" /> : <Check size={14} className="preset-ok" />}
        <span className="preset-file-name mono" title={file.name}>
          {file.name}
        </span>
        <span className="muted small">
          {file.folder}
          {file.bytes ? ` · ${bytesText(file.bytes)}` : ''}
        </span>
      </div>
      <div className="preset-file-more muted small">
        {file.uses.join(', ')}
        {status.as && <> · here as {status.as}</>}
        {status.differs && <span className="preset-warn"> · a file of this name is here, but it was downloaded as another file</span>}
        {missing && !fetch && ' · not on this PC'}
        {fetch?.state === 'waiting' && ' · waiting for its turn'}
      </div>
      {d && fetch?.download && (
        <div className="lab-download preset-download" title={fetch.download.name}>
          <div className="lab-download-bar">
            <div style={{ width: `${d.percent}%` }} />
          </div>
          <span>
            {d.size} · {d.percent}%
          </span>
          <span>{d.rate}</span>
          <span>{d.left}</span>
        </div>
      )}
      {fetch?.state === 'error' && <div className="preset-file-error small">Could not be fetched: {fetch.error}</div>}
      <div className="preset-file-source small">
        {editing ? (
          <div className="row gap-sm">
            <input
              className="input small mono"
              autoFocus
              value={link}
              placeholder="A Civitai link with modelVersionId, or a Hugging Face link to the file"
              onChange={(e) => setLink(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void onSource(link).then((ok) => ok && setEditing(false))
                if (e.key === 'Escape') setEditing(false)
              }}
            />
            <button className="btn small" onClick={() => void onSource(link).then((ok) => ok && setEditing(false))}>
              Set
            </button>
            <button className="btn small ghost" onClick={() => setEditing(false)}>
              Cancel
            </button>
          </div>
        ) : (
          <>
            {file.source ? (
              <a href={sourceLink(file.source)} target="_blank" rel="noopener noreferrer">
                {sourceText(file.source)} <ExternalLink size={11} />
              </a>
            ) : (
              <span className="muted">No place to fetch it from</span>
            )}
            <button
              className="preset-link"
              title="Where this file can be downloaded: it goes into the preset, for you and for whoever you share it with"
              onClick={() => {
                setLink(file.source ? sourceLink(file.source) : '')
                setEditing(true)
              }}
            >
              <Link2 size={11} /> {file.source ? 'change' : 'add a link'}
            </button>
          </>
        )}
      </div>
    </li>
  )
}

/** The instruction wording a preset carries: each rewritten block, to open and read, and what applying it would change here. */
function WordingLines({ preset, status }: { preset: ModelPreset; status: PresetView['status']['wording'] }): React.JSX.Element {
  const rewritten = status.filter((w) => w.rewritten)
  const shipped = status.filter((w) => !w.rewritten && w.known)
  const back = shipped.filter((w) => !w.same)
  return (
    <>
      <div className="lab-detail-label">Instruction wording</div>
      <ul className="preset-lines small">
        {rewritten.map((w) => {
          const body = preset.wording?.rewritten.find((r) => r.id === w.id)?.text ?? ''
          return (
            <li key={w.id}>
              <details className="raw preset-wording">
                <summary title={w.about}>
                  <span className="mono">{w.id}</span>
                  <span className={w.known && !w.same ? 'preset-warn' : 'muted'}>
                    {' '}
                    · {!w.known ? 'this version of the app has no such block: left out' : w.same ? 'the wording in use now' : 'replaces the wording in use'} ·{' '}
                    {body.length.toLocaleString()} {body.length === 1 ? 'character' : 'characters'}
                  </span>
                </summary>
                <pre>{body}</pre>
              </details>
            </li>
          )
        })}
        {!!shipped.length && (
          <li className="muted">
            {rewritten.length ? shipped.length + ' other ' + (shipped.length === 1 ? 'block' : 'blocks') : (shipped.length === 1 ? 'Its one block' : 'All ' + shipped.length + ' blocks')} as the app ships{' '}
            {shipped.length === 1 ? 'it' : 'them'}
            {!!back.length && <span className="preset-warn"> · sets {back.map((w) => w.id).join(', ')} back from the rewrite in use</span>}
          </li>
        )}
      </ul>
    </>
  )
}

/**
 * Settings → Presets. A preset is the models that are set and the settings that belong to them, under
 * a name: saved from what is set now, switched to, exported as a file and imported from one. For a
 * preset whose model files are not all here, this is also where they are fetched, or the lab is sent
 * to find them.
 */
export default function PresetsTab({ form, onApplied }: { form: Settings; onApplied: (saved: Settings, sections: PresetSection[]) => void }): React.JSX.Element {
  const { set, saveSettings, toast, stopAudio, openStyles } = useStore()
  const [views, setViews] = useState<PresetView[] | undefined>()
  /** The style made of each preset, by the preset's id (slice 6 of styles). */
  const [made, setMade] = useState<Record<string, string>>({})
  const [open, setOpen] = useState<string>()
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [sections, setSections] = useState<PresetSection[]>(() => PRESET_SECTIONS.filter((s) => s !== 'video' || !!form.video.workflow))
  /** Whether the preset being saved takes the instruction wording along. Off unless ticked: that text then goes into a file meant for sharing. */
  const [wording, setWording] = useState(false)
  const canWording = sections.includes('image') || sections.includes('video')
  /** Presets that carry wording and are to be applied without it. */
  const [plain, setPlain] = useState<string[]>([])
  const [saving, setSaving] = useState(false)
  const [reading, setReading] = useState<PresetProgressEvent>()
  const [busy, setBusy] = useState<string>() // the preset something is being done with
  /** Downloads as they stand, by preset and file: newer than what the list said when it was fetched. */
  const [live, setLive] = useState<Record<string, Record<number, PresetFetch>>>({})
  const picker = useRef<HTMLInputElement>(null)

  const fail = useCallback((e: unknown): void => void (e instanceof AuthRequired || toast(errorText(e))), [toast])
  const reload = useCallback(
    () =>
      window.api.presets
        .list()
        .then(setViews)
        .catch((e) => {
          setViews((v) => v ?? [])
          fail(e)
        }),
    [fail]
  )
  const put = (v: PresetView): void => setViews((list) => (list?.some((x) => x.preset.id === v.preset.id) ? list.map((x) => (x.preset.id === v.preset.id ? v : x)) : [v, ...(list ?? [])]))

  const readMade = useCallback(
    () =>
      window.api.styles.list().then(
        (list) => setMade(Object.fromEntries(list.filter((s) => s.fromPreset).map((s) => [s.fromPreset!, s.id]))),
        () => undefined
      ),
    []
  )
  useEffect(() => {
    void reload()
    void readMade()
    const ev = window.api.events
    const offs = [
      ev.onPresetFetch((e: PresetFetchEvent) => setLive((l) => ({ ...l, [e.id]: { ...l[e.id], [e.index]: { state: e.state, download: e.download, error: e.error } } }))),
      // its downloads ended, or the lab recorded something: what the list says is the truth again
      ev.onPresetsChanged((e) => {
        setLive((l) => {
          const rest = { ...l }
          delete rest[e.id]
          return rest
        })
        void reload()
      }),
      ev.onPresetProgress(setReading),
      // events were missed (the phone put the page to sleep): the list as it is now, and what the downloads under way say next
      onReconnect(() => {
        setLive({})
        void reload()
        void readMade()
      })
    ]
    return () => offs.forEach((off) => void off())
  }, [reload, readMade])

  /** Opens the style made of a preset, making it first when there is none (the preset stays as it is). */
  const toStyle = async (v: PresetView): Promise<void> => {
    const r = await act(v.preset.id, () => window.api.styles.fromPreset(v.preset.id))
    if (!r) return
    if (!r.existed) toast(`Made the style "${r.style.name}".${r.notCarried.length ? ` Not in it: ${r.notCarried.join(' ')}` : ''}`, 'info')
    void readMade()
    set({ settingsOpen: false, settingsSection: undefined })
    openStyles(r.style.id)
  }

  const save = async (): Promise<void> => {
    setSaving(true)
    setReading(undefined)
    try {
      // a preset is taken from the saved settings: what is in the form goes in first
      await saveSettings(form)
      const v = await window.api.presets.save({ name: name.trim(), description: description.trim(), sections, wording: wording && canWording })
      put(v)
      setOpen(v.preset.id)
      setName('')
      setDescription('')
      toast(`Saved the preset "${v.preset.name}"`, 'info')
    } catch (e) {
      fail(e)
    } finally {
      setSaving(false)
      setReading(undefined)
    }
  }

  const importFiles = async (files: FileList | null): Promise<void> => {
    for (const f of Array.from(files ?? [])) {
      try {
        const v = await window.api.presets.import(await f.text())
        put(v)
        setOpen(v.preset.id)
        toast(`Imported "${v.preset.name}". Nothing has changed yet: look at it, then apply it.`, 'info')
      } catch (e) {
        fail(e)
      }
    }
    if (picker.current) picker.current.value = ''
  }

  const act = async <T,>(id: string, job: () => Promise<T>): Promise<T | undefined> => {
    setBusy(id)
    try {
      return await job()
    } catch (e) {
      fail(e)
      return undefined
    } finally {
      setBusy(undefined)
    }
  }

  const apply = async (v: PresetView): Promise<void> => {
    const saved = await act(v.preset.id, () => window.api.presets.apply(v.preset.id, undefined, !plain.includes(v.preset.id)))
    if (!saved) return
    set({ settings: saved })
    onApplied(saved, PRESET_SECTIONS.filter((s) => v.preset[s]))
    toast(`Switched to "${v.preset.name}"`, 'info')
    void reload()
  }

  const askLab = async (v: PresetView): Promise<void> => {
    const session = await act(v.preset.id, () => window.api.presets.askLab(v.preset.id))
    if (!session) return
    stopAudio()
    set({ settingsOpen: false, settingsSection: undefined, labOpen: true, modelsOpen: false, rulesOpen: false, stylesOpen: false, labSession: session, navOpen: false, sceneOpen: false })
  }

  return (
    <div className="presets">
      <p className="presets-styles small">
        <Palette size={13} /> Styles are where a look is kept now: the rules, the picture model and the video model of a chat, end to end.{' '}
        <button
          className="sv-link"
          onClick={() => {
            set({ settingsOpen: false, settingsSection: undefined })
            openStyles()
          }}
        >
          Open Styles
        </button>
      </p>
      <p className="muted small">
        A preset is the models that are set and the settings that belong to them, under a name: switch between setups, keep one before you try another, or
        hand one to someone else as a file. A preset lists the model files it needs and where each can be downloaded, so that it can be made to work on a PC that
        does not have them.
      </p>

      <h4 className="settings-sub">Save what is set now</h4>
      <div className="grid-2">
        <label className="field">
          <span>Name</span>
          <input className="input" value={name} maxLength={80} placeholder="e.g. Fast photo + short video" onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="field">
          <span>
            Description <em className="hint">— optional</em>
          </span>
          <input className="input" value={description} maxLength={1000} onChange={(e) => setDescription(e.target.value)} />
        </label>
      </div>
      <div className="preset-sections">
        {PRESET_SECTIONS.map((s) => (
          <label key={s} className="check small">
            <input type="checkbox" checked={sections.includes(s)} onChange={(e) => setSections(PRESET_SECTIONS.filter((x) => (x === s ? e.target.checked : sections.includes(x))))} />
            {PRESET_SECTION_NAMES[s]}
          </label>
        ))}
        <label
          className="check small"
          title={
            canWording
              ? 'Also saves the instruction blocks the lab rewrites (caption and director rules with the image models, the video rules with the video models) as they are now. Their text is then in the preset, and in the file when you export it.'
              : 'Instruction wording goes with the image or video models: tick one of those first'
          }
        >
          <input type="checkbox" checked={wording && canWording} disabled={!canWording} onChange={(e) => setWording(e.target.checked)} />
          Instruction wording
        </label>
        <span className="spacer" />
        <button className="btn" disabled={saving || !name.trim() || !sections.length} onClick={() => void save()}>
          {saving ? <Loader2 size={15} className="spin" /> : <Save size={15} />} Save as preset
        </button>
      </div>
      {saving ? (
        <div className="preset-reading small">
          <div className="lab-download-bar">
            <div style={{ width: `${Math.round((reading?.fraction ?? 0) * 100)}%` }} />
          </div>
          <span className="muted">{reading?.text ?? 'Looking at the model files…'}</span>
        </div>
      ) : (
        <p className="muted small">
          Saves the settings in this dialog first. Text: the three models, their temperatures and the reply's token limit. Images: the models, LoRAs and sampler
          settings. Video: both profiles and their workflows. Each model file gets its fingerprint (SHA-256), which means reading it through once: a few seconds
          per GB the first time. A file with no known origin is looked up on Civitai by that fingerprint. Instruction wording is left out unless you tick it:
          the caption, director and video rules as the lab rewrote them for these models. Ticked, their text is part of the preset, so tick it for a
          preset you would hand on with that text in it.
        </p>
      )}

      <div className="field-head preset-list-head">
        <h4 className="settings-sub">Your presets</h4>
        <input ref={picker} type="file" accept=".json,application/json" multiple hidden onChange={(e) => void importFiles(e.target.files)} />
        <button className="btn small" title="A preset file someone gave you, or one you exported" onClick={() => picker.current?.click()}>
          <Upload size={14} /> Import a preset
        </button>
      </div>
      {!views && <p className="muted">Loading…</p>}
      {views?.length === 0 && <p className="muted">No presets yet. Save the setup you have now, or import one.</p>}
      {views?.map((v) => {
        const p = v.preset
        const fetchOf = (i: number): PresetFetch | undefined => live[p.id]?.[i] ?? v.status.files[i].fetch
        const stateOf = (i: number): PresetFileStatus['state'] => (fetchOf(i)?.state === 'done' ? 'here' : v.status.files[i].state)
        const missing = p.files.map((f, i) => ({ f, i })).filter(({ i }) => stateOf(i) === 'missing')
        const fetching = p.files.some((_f, i) => ['waiting', 'downloading'].includes(fetchOf(i)?.state ?? ''))
        const fetchable = missing.filter(({ f, i }) => f.source && fetchOf(i)?.state !== 'error')
        const forLab = missing.filter(({ f, i }) => !f.source || fetchOf(i)?.state === 'error')
        const localModels = v.status.text.filter((t) => t.state === 'missing' && isLocalModel(t.id))
        const otherModels = v.status.text.filter((t) => t.state === 'missing' && !isLocalModel(t.id))
        const size = (list: { f: PresetFile }[]): string => {
          const bytes = list.reduce((n, { f }) => n + (f.bytes ?? 0), 0)
          return bytes ? ` (${bytesText(bytes)})` : ''
        }
        const complete = !missing.length && !localModels.length && !otherModels.length
        const isOpen = open === p.id
        return (
          <div key={p.id} className={`preset ${isOpen ? 'open' : ''}`}>
            <button className="preset-head" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? undefined : p.id)}>
              {isOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
              <span className="preset-name">{p.name}</span>
              {PRESET_SECTIONS.filter((s) => p[s]).map((s) => (
                <span key={s} className="lab-tag">
                  {s}
                </span>
              ))}
              {p.wording && <span className="lab-tag">wording</span>}
              <span className="spacer" />
              <span className="muted small">
                {p.importedAt ? 'imported · ' : ''}
                {day(p.savedAt)}
              </span>
            </button>
            {p.description && <p className="preset-description small">{p.description}</p>}
            <div className={`preset-state small ${complete ? 'ok' : ''}`}>
              {complete ? (
                <>
                  <Check size={13} /> Everything it needs is on this PC.
                </>
              ) : (
                <>
                  <AlertTriangle size={13} />{' '}
                  {[
                    missing.length ? `${missing.length} of ${p.files.length} model ${p.files.length === 1 ? 'file' : 'files'} ${missing.length === 1 ? 'is' : 'are'} not on this PC${size(missing)}` : '',
                    localModels.length ? `${localModels.length === 1 ? 'a local text model is' : `${localModels.length} local text models are`} not set up` : '',
                    otherModels.length ? `${otherModels.map((t) => t.id).join(', ')}: ${otherModels[0].note}` : ''
                  ]
                    .filter(Boolean)
                    .join('; ')}
                  .
                </>
              )}
            </div>
            <div className="preset-actions">
              <button className="btn small primary" disabled={busy === p.id} title={complete ? undefined : 'Pictures, videos or replies that need what is missing will fail until it is here'} onClick={() => void apply(v)}>
                {complete ? 'Apply' : 'Apply anyway'}
              </button>
              {p.wording && (
                <label className="check small preset-with" title="Ticked: applying also puts the instruction blocks this preset records into the state it has them in. Unticked: the wording in use stays as it is.">
                  <input type="checkbox" checked={!plain.includes(p.id)} onChange={(e) => setPlain((l) => (e.target.checked ? l.filter((x) => x !== p.id) : [...l, p.id]))} />
                  with its wording
                </label>
              )}
              {fetching ? (
                <button className="btn small" onClick={() => void window.api.presets.cancelFetch(p.id).catch(fail)}>
                  <Square size={12} /> Stop fetching
                </button>
              ) : (
                !!fetchable.length && (
                  <button
                    className="btn small"
                    disabled={busy === p.id}
                    title="Downloads them from the places the preset names: safetensors files from Civitai and Hugging Face, checked against their fingerprint"
                    onClick={() => void act(p.id, () => window.api.presets.fetch(p.id)).then(reload)}
                  >
                    <Download size={14} /> Fetch {fetchable.length} {fetchable.length === 1 ? 'file' : 'files'}
                    {size(fetchable)}
                  </button>
                )
              )}
              {!fetching && !!(forLab.length + localModels.length) && (
                <button
                  className="btn small"
                  disabled={busy === p.id}
                  title="Opens a lab session that looks for what the app cannot fetch by itself, and records where it found it"
                  onClick={() => void askLab(v)}
                >
                  <FlaskConical size={14} /> Have the lab find {forLab.length + localModels.length === 1 ? 'it' : `these ${forLab.length + localModels.length}`}
                </button>
              )}
              <span className="spacer" />
              {(p.image || p.video) && (
                <button
                  className="btn small ghost"
                  disabled={busy === p.id}
                  title={made[p.id] ? 'Opens the style made of this preset' : 'Makes a style with its picture and video models; the preset stays as it is'}
                  onClick={() => void toStyle(v)}
                >
                  <Palette size={14} /> {made[p.id] ? 'Open its style' : 'Make a style of it'}
                </button>
              )}
              <button className="btn small ghost" title="Save it as a file, to keep or to share" onClick={() => void act(p.id, () => window.api.presets.export(p.id)).then((file) => file && saveAsFile(file))}>
                <Download size={14} /> Export
              </button>
              <button
                className="icon-btn ghost"
                title="Delete this preset (model files stay)"
                onClick={() => {
                  if (!confirm(`Delete the preset "${p.name}"? The models and settings in use stay as they are.`)) return
                  void act(p.id, () => window.api.presets.remove(p.id)).then(() => setViews((list) => list?.filter((x) => x.preset.id !== p.id)))
                }}
              >
                <Trash2 size={14} />
              </button>
            </div>
            {isOpen && (
              <div className="preset-detail">
                {p.text && (
                  <>
                    <div className="lab-detail-label">Text models</div>
                    <ul className="preset-lines small">
                      {v.status.text.map((t) => (
                        <li key={t.job}>
                          <b>{JOB_NAMES[t.job]}</b> <span className="mono">{t.id}</span>
                          {t.state === 'missing' && <span className="preset-warn"> · {t.note}</span>}
                          {t.state === 'unknown' && <span className="muted"> · {t.note}</span>}
                        </li>
                      ))}
                      {!p.text.imagePromptModel && (
                        <li>
                          <b>Captions</b> <span className="muted">written by the director</span>
                        </li>
                      )}
                      <li className="muted">
                        Director temperature {p.text.directorTemperature} · writer temperature {p.text.writerTemperature} · up to {p.text.writerMaxTokens} tokens a reply
                      </li>
                    </ul>
                  </>
                )}
                {p.image && (
                  <>
                    <div className="lab-detail-label">Images</div>
                    <ul className="preset-lines small">
                      <li className="muted">
                        {p.image.steps} steps · CFG {p.image.cfg} · {p.image.sampler} / {p.image.scheduler}
                        {p.image.modelNeeds.length ? ` · own settings recorded for ${p.image.modelNeeds.length} ${p.image.modelNeeds.length === 1 ? 'file' : 'files'}` : ''}
                      </li>
                      <li className="muted">
                        LoRAs:{' '}
                        {[
                          p.image.loras.length && `${p.image.loras.length} on every picture`,
                          p.image.loraLibrary.length && `${p.image.loraLibrary.length} conditional`
                        ]
                          .filter(Boolean)
                          .join(', ') || 'none'}
                      </li>
                    </ul>
                  </>
                )}
                {p.video && (
                  <>
                    <div className="lab-detail-label">Video</div>
                    <ul className="preset-lines small">
                      {!p.video.settings.workflow && <li className="muted">No video workflow: applying it turns the video button off.</li>}
                      {v.status.workflows.map((w) => (
                        <li key={w.name}>
                          <b>Workflow</b> <span className="mono">{w.name}</span>
                          <span className={w.state === 'differs' ? 'preset-warn' : 'muted'}>
                            {' '}
                            · {w.state === 'same' ? 'adopted here' : w.state === 'new' ? 'comes with the preset' : 'replaces the workflow of this name that is adopted here'}
                          </span>
                        </li>
                      ))}
                      {!!p.video.settings.workflow && (
                        <li className="muted">
                          {p.video.settings.seconds} s clips at {p.video.settings.fps} fps · {p.video.settings.parts} {p.video.settings.parts === 1 ? 'clip' : 'clips'} a video
                          {p.video.settings.interpolation ? ` · interpolated ×${p.video.settings.interpolationFactor}` : ''}
                        </li>
                      )}
                    </ul>
                  </>
                )}
                {p.wording && <WordingLines preset={p} status={v.status.wording} />}
                <div className="lab-detail-label">Model files</div>
                {p.files.length ? (
                  <ul className="preset-files">
                    {p.files.map((f, i) => (
                      <FileRow
                        key={`${f.folder}/${f.name}`}
                        file={f}
                        status={{ ...v.status.files[i], state: stateOf(i) }}
                        fetch={fetchOf(i)}
                        onSource={async (link) => {
                          const next = await act(p.id, () => window.api.presets.setSource(p.id, i, link))
                          if (next) put(next)
                          return !!next
                        }}
                      />
                    ))}
                  </ul>
                ) : (
                  <p className="muted small">None: every model it names runs somewhere else.</p>
                )}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

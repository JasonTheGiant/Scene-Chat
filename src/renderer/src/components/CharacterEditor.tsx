import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, Check, Copy, ImagePlus, PenLine, Loader2, Play, Plus, RefreshCw, ScanFace, Sparkles, Trash2, Undo2, Upload, Wand2, X } from 'lucide-react'
import { cardFormVersion, formVersionOf, pendingFormChanges } from '../../../shared/cardform'
import type {
  AssistField,
  AssistMode,
  Character,
  CharacterImageCandidate,
  CharacterImageKind,
  CharacterImageProgress,
  ElevenModel,
  ElevenVoice,
  LocalVoice,
  Persona,
  ReferenceSource,
  TurnaroundView,
  VoiceSettings
} from '../../../shared/types'
import { useStore } from '../store'
import { DEFAULT_STYLE } from '../../../shared/styles'
import { errorText, media, personaReferenceUrl } from '../lib'
import { personaFor } from '../../../shared/persona'
import CandidateOverlay from './CandidateOverlay'
import PersonaGenerateDialog from './PersonaGenerateDialog'
import VariantDialog from './VariantDialog'
import ReviseDialog from './ReviseDialog'
import FormUpdateDialog from './FormUpdateDialog'
import { HideSwitches, RatingRow, ScreenSaidBox } from './ScreenBox'
import { StyleSelect } from './StylePicker'
import { PICTURE_LABEL, type PictureTag, type Rating } from '../../../shared/screen'

const STYLES = [
  'cinematic digital painting',
  'moody cinematic photograph with natural film grain',
  'anime-style illustration',
  'semi-realistic fantasy illustration',
  'soft watercolor illustration',
  'stylized 3D render',
  'gritty graphic-novel illustration'
]

const DEFAULT_VOICE: VoiceSettings = { voiceId: '', stability: 0.5, similarityBoost: 0.75, style: 0, speed: 1 }

type Job =
  | { state: 'running'; kind: CharacterImageKind; stage: string; progress: number; preview?: string }
  | { state: 'ready'; candidate: CharacterImageCandidate; source?: ReferenceSource }

const KIND_LABEL: Record<CharacterImageKind, string> = {
  thumbnail: 'Thumbnail',
  reference: 'Reference',
  'reference-back': 'Back',
  'reference-side': 'Side profile',
  'persona-reference': 'Persona reference',
  'persona-scene': 'Persona in the scenario'
}

const fieldValue = (c: Character, f: AssistField): string => (f === 'tags' ? c.tags.join(', ') : String(c[f] ?? ''))

export default function CharacterEditor({ initial }: { initial: Character }): React.JSX.Element {
  const { set, run, refresh, keys, toast, chat, openChat, characters, settings } = useStore()
  const [variantOpen, setVariantOpen] = useState(false)
  const [personaGenOpen, setPersonaGenOpen] = useState(false)
  const [reviseOpen, setReviseOpen] = useState(false)
  // opened from the Update button of the character's page, or from the note at the top of this editor
  const [updateOpen, setUpdateOpen] = useState(() => useStore.getState().formUpdateFor === initial.id)
  useEffect(() => {
    if (useStore.getState().formUpdateFor) set({ formUpdateFor: undefined })
    // once, when the editor opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const [c, setC] = useState<Character>(initial)
  const [voices, setVoices] = useState<ElevenVoice[]>([])
  const [models, setModels] = useState<ElevenModel[]>([])
  const [saving, setSaving] = useState(false)
  const [assisting, setAssisting] = useState<Partial<Record<AssistField, AssistMode>>>({})
  const [undo, setUndo] = useState<Partial<Record<AssistField, string>>>({})
  const [job, setJob] = useState<Job | undefined>()
  const [lastSource, setLastSource] = useState<ReferenceSource | undefined>()
  const isNew = !initial.name

  // the tags of this character's pictures (shared/screen.ts), asked for again when a picture changes
  const [tags, setTags] = useState<PictureTag[]>([])
  const pictures = (
    [
      ['thumbnail', c.avatar],
      ['reference', c.reference],
      ['reference-back', c.views?.back?.file],
      ['reference-side', c.views?.side?.file],
      ['persona-reference', c.persona?.reference],
      ['persona-scene', c.personaScene?.file]
    ] as [string, string | undefined][]
  ).flatMap(([what, file]) => (file ? [{ what, file }] : []))
  const pictureKey = pictures.map((p) => p.what + ':' + p.file).join('|')
  const rateWhenAsked = !!settings?.screen?.auto
  const loadTags = useRef<(again?: boolean) => void>(() => undefined)
  useEffect(() => {
    let open = true
    let tries = 0
    let timer: number | undefined
    const load = (again?: boolean): void => {
      if (!pictureKey) return setTags([])
      window.api.chars
        .pictureTags(c.id, pictures)
        .then((got) => {
          if (!open) return
          setTags(got)
          // one that is being rated now has its tag a few seconds later
          window.clearTimeout(timer)
          if (got.some((t) => !t.rating) && (again || rateWhenAsked) && tries++ < 4) timer = window.setTimeout(() => load(again), 4000)
        })
        .catch(() => undefined)
    }
    loadTags.current = load
    load()
    return () => {
      open = false
      window.clearTimeout(timer)
    }
    // the pictures are named by pictureKey
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [c.id, pictureKey, rateWhenAsked])
  const tagPicture = (file: string, rating: Rating | null): void => {
    window.api.chars
      .tagPicture(c.id, file, rating)
      // back to automatic, it is rated anew in the background
      .then(() => loadTags.current(rating === null))
      .catch((e) => toast(errorText(e)))
  }

  useEffect(() => {
    if (!keys?.eleven) return
    window.api.eleven.voices().then(setVoices).catch(() => undefined)
    window.api.eleven.models().then(setModels).catch(() => undefined)
  }, [keys?.eleven])

  useEffect(
    () =>
      window.api.events.onCharImage((e: CharacterImageProgress) => {
        if (e.characterId !== c.id) return
        setJob((j) =>
          j?.state === 'running'
            ? { ...j, stage: e.stage, progress: e.progress >= 0 ? e.progress : j.progress, preview: e.preview ?? j.preview }
            : j
        )
      }),
    [c.id]
  )

  const up = <K extends keyof Character>(k: K, v: Character[K]): void => setC((p) => ({ ...p, [k]: v }))
  const setField = (f: AssistField, v: string): void =>
    f === 'tags' ? up('tags', v.split(',').map((t) => t.trim()).filter(Boolean)) : up(f, v)
  const upPersona = (patch: Partial<Persona>): void => setC((p) => ({ ...p, persona: { ...p.persona, ...patch } }))
  const basePersona: Persona = settings?.persona ?? { name: '', description: '', appearance: '' }
  const you = personaFor(c, basePersona) // the persona in effect with this character
  const voice = c.voice ?? DEFAULT_VOICE
  const upVoice = (patch: Partial<VoiceSettings>): void => setC((p) => ({ ...p, voice: { ...(p.voice ?? DEFAULT_VOICE), ...patch } }))
  // the voice a speech model on this PC reads with (Settings → Voice & sound): a recording, what is said in it, a description
  const upLocalVoice = (patch: Partial<LocalVoice>): void => setC((p) => ({ ...p, localVoice: { ...p.localVoice, ...patch } }))
  const localReads = settings?.sound?.voice?.workflow

  const close = (): void => {
    if (job?.state === 'ready') void window.api.chars.discardImage(c.id, job.candidate.file)
    set({ editing: undefined })
  }

  const save = async (): Promise<Character | undefined> => {
    if (!c.name.trim()) {
      toast('Give the character a name.')
      return
    }
    setSaving(true)
    const saved = await run(window.api.chars.save(c))
    setSaving(false)
    if (saved) {
      setC(saved)
      await refresh()
    }
    return saved
  }

  const assist = async (field: AssistField, mode: AssistMode): Promise<void> => {
    setAssisting((a) => ({ ...a, [field]: mode }))
    try {
      const text = await window.api.chars.assist(c, field, mode)
      setUndo((u) => ({ ...u, [field]: fieldValue(c, field) }))
      setField(field, text)
    } catch (e) {
      toast(errorText(e))
    } finally {
      setAssisting((a) => ({ ...a, [field]: undefined }))
    }
  }

  // ---- images ----

  const renderImage = async (kind: CharacterImageKind, source?: ReferenceSource, freshSeed = false): Promise<void> => {
    const saved = await save()
    if (!saved) return
    if (job?.state === 'ready') void window.api.chars.discardImage(c.id, job.candidate.file)
    setLastSource(source)
    setJob({ state: 'running', kind, stage: 'Starting', progress: 0 })
    try {
      const candidate = await window.api.chars.renderImage(saved.id, kind, source, freshSeed)
      setJob({ state: 'ready', candidate, source })
    } catch (e) {
      setJob(undefined)
      toast(errorText(e))
    }
  }

  const adopt = async (): Promise<void> => {
    if (job?.state !== 'ready') return
    const next = await run(window.api.chars.adoptImage(c.id, job.candidate))
    if (!next) return
    // keep any unsaved text edits; take only the image fields from the server
    setC((p) => ({
      ...p,
      avatar: next.avatar,
      avatarPrompt: next.avatarPrompt,
      avatarSeed: next.avatarSeed,
      reference: next.reference,
      referencePrompt: next.referencePrompt,
      referenceSeed: next.referenceSeed,
      views: next.views,
      persona:
        p.persona || next.persona
          ? { ...p.persona, reference: next.persona?.reference, referencePrompt: next.persona?.referencePrompt, referenceSeed: next.persona?.referenceSeed }
          : undefined,
      personaScene: next.personaScene
    }))
    setJob(undefined)
    await refresh()
  }

  const discard = async (): Promise<void> => {
    if (job?.state === 'ready') await window.api.chars.discardImage(c.id, job.candidate.file)
    setJob(undefined)
  }

  const avatarPicker = useRef<HTMLInputElement>(null)
  const pickAvatar = (): void => avatarPicker.current?.click()
  const onAvatarPicked = async (file: File | undefined): Promise<void> => {
    if (avatarPicker.current) avatarPicker.current.value = ''
    if (!file) return
    const saved = await save()
    if (!saved) return
    const next = await run(window.api.chars.uploadAvatar(saved, file))
    if (next) {
      setC((p) => ({ ...p, avatar: next.avatar, avatarPrompt: undefined, avatarSeed: undefined }))
      await refresh()
    }
  }

  const voicePicker = useRef<HTMLInputElement>(null)
  const onVoicePicked = async (file: File | undefined): Promise<void> => {
    if (voicePicker.current) voicePicker.current.value = ''
    if (!file) return
    // the recording is kept in the character's folder, so the card has to be there first
    const saved = await save()
    if (!saved) return
    const next = await run(window.api.chars.uploadVoice(saved, file))
    if (next) {
      upLocalVoice({ sample: next.localVoice?.sample })
      await refresh()
    }
  }
  const dropVoice = async (): Promise<void> => {
    await run(window.api.chars.dropVoice(c.id))
    upLocalVoice({ sample: undefined })
    await refresh()
  }

  const remove = async (): Promise<void> => {
    if (!confirm(`Delete ${c.name} and all of their chats?`)) return
    await run(window.api.chars.remove(c.id))
    if (chat?.characterId === c.id || useStore.getState().characterPage === c.id) await openChat(undefined)
    await refresh()
    set({ editing: undefined })
  }

  const preview = voices.find((v) => v.id === voice.voiceId)?.previewUrl
  const busy = job?.state === 'running'

  // ---- field with Optimize / Add ----

  const Assisted = ({
    field,
    label,
    hint,
    note,
    rows,
    placeholder,
    list
  }: {
    field: AssistField
    label: string
    hint?: string
    /** A line of advice under the field: what to write there, said plainly. */
    note?: React.ReactNode
    rows?: number
    placeholder?: string
    list?: string
  }): React.JSX.Element => {
    const working = assisting[field]
    const value = fieldValue(c, field)
    return (
      <div className="field">
        <div className="field-head">
          <span>
            {label}
            {hint && <em className="hint"> — {hint}</em>}
          </span>
          <div className="assist">
            {undo[field] !== undefined && !working && (
              <button
                className="assist-btn"
                title="Undo the last rewrite"
                onClick={() => {
                  setField(field, undo[field]!)
                  setUndo((u) => ({ ...u, [field]: undefined }))
                }}
              >
                <Undo2 size={12} /> Undo
              </button>
            )}
            <button
              className="assist-btn"
              disabled={!!working || !value.trim()}
              title="Rewrite this field so the backend models use it best — keeps every fact, adds nothing"
              onClick={() => void assist(field, 'optimize')}
            >
              {working === 'optimize' ? <Loader2 size={12} className="spin" /> : <Wand2 size={12} />} Optimize
            </button>
            <button
              className="assist-btn"
              disabled={!!working}
              title="Fill in detail where it's missing (nothing if it's already sufficient), then optimize"
              onClick={() => void assist(field, 'expand')}
            >
              {working === 'expand' ? <Loader2 size={12} className="spin" /> : <Plus size={12} />} Add
            </button>
          </div>
        </div>
        {rows ? (
          <textarea
            className={`input ${working ? 'working' : ''}`}
            rows={rows}
            value={value}
            placeholder={placeholder}
            readOnly={!!working}
            onChange={(e) => setField(field, e.target.value)}
          />
        ) : (
          <input
            className={`input ${working ? 'working' : ''}`}
            value={field === 'tags' ? undefined : value}
            defaultValue={field === 'tags' ? value : undefined}
            key={field === 'tags' ? value : undefined}
            placeholder={placeholder}
            list={list}
            readOnly={!!working}
            onChange={field === 'tags' ? undefined : (e) => setField(field, e.target.value)}
            onBlur={field === 'tags' ? (e) => setField(field, e.target.value) : undefined}
          />
        )}
        {note && <div className="muted small">{note}</div>}
      </div>
    )
  }

  /** Back / side profile: the front reference turned around, same setup. */
  const viewTile = (view: TurnaroundView): React.JSX.Element => {
    const kind: CharacterImageKind = `reference-${view}`
    const img = c.views?.[view]
    const url = img?.file ? media('characters', c.id, img.file) : undefined
    // turned from a front reference that has since been replaced
    const stale = !!img?.file && !!img.from && img.from !== c.reference
    return (
      <div className="img-tile" key={kind}>
        <div className="img-tile-head">
          <span>{KIND_LABEL[kind]}</span>
          {stale && (
            <em className="warn" title="Made from an older front reference: generate it again so it matches the current one">
              <AlertTriangle size={11} /> older
            </em>
          )}
        </div>
        <div className="img-tile-img" onClick={() => url && set({ lightbox: url })}>
          {url ? <img src={url} alt="" draggable={false} /> : <div className="img-tile-empty"><ScanFace size={26} /></div>}
        </div>
        <div className="img-tile-actions">
          <button
            className="btn small block"
            disabled={busy || !c.reference || !c.referencePrompt || !settings?.comfy.referenceWorkflow}
            onClick={() => void renderImage(kind)}
            title={
              !settings?.comfy.referenceWorkflow
                ? 'Needs a reference workflow (Settings → Pictures): one that builds a picture on a reference picture. The lab can set one up.'
                : !c.reference || !c.referencePrompt
                  ? 'Create the front reference first'
                  : `Turn the reference ${view === 'back' ? 'around: seen from behind' : 'sideways: side profile'}, same setup`
            }
          >
            <Sparkles size={13} /> Generate
          </button>
        </div>
      </div>
    )
  }

  /** The user's persona with this character: its reference (own or the default persona's), and the user in the scenario. */
  const personaTile = (kind: 'persona-reference' | 'persona-scene'): React.JSX.Element => {
    const isRef = kind === 'persona-reference'
    const url = isRef ? personaReferenceUrl(c, basePersona) : c.personaScene?.file ? media('characters', c.id, c.personaScene.file) : undefined
    const caption = isRef ? you.referencePrompt : c.personaScene?.prompt
    return (
      <div className="img-tile" key={kind}>
        <div className="img-tile-head">
          <span>{isRef ? 'Reference' : 'In the scenario'}</span>
          {isRef && !you.own && <em className="hint" title="Your default persona's reference (Settings → You). Write a physical description here to give this persona its own.">default</em>}
          {isRef && you.own && caption && <em className="ok" title={caption}><Check size={11} /> locked</em>}
        </div>
        <div className="img-tile-img" onClick={() => url && set({ lightbox: url })} title={caption}>
          {url ? <img src={url} alt="" draggable={false} /> : <div className="img-tile-empty">{isRef ? <ScanFace size={26} /> : <ImagePlus size={26} />}</div>}
        </div>
        <div className="img-tile-actions">
          {isRef ? (
            <button
              className="btn small block"
              disabled={busy || !you.own}
              onClick={() => void renderImage('persona-reference')}
              title={you.own ? 'Render a neutral reference from this physical description' : "Uses your default persona's reference. Write a physical description here to render one for this character."}
            >
              <Sparkles size={13} /> Generate
            </button>
          ) : (
            <button
              className="btn small block"
              disabled={busy || !you.referencePrompt || !c.scenario.trim()}
              onClick={() => void renderImage('persona-scene')}
              title={
                !you.referencePrompt
                  ? you.own
                    ? 'Create the reference first'
                    : 'Create your default persona’s reference first (Settings → You), or describe this persona here'
                  : !c.scenario.trim()
                    ? 'Write a scenario first'
                    : 'Render you in this scenario, dressed for your role'
              }
            >
              <Sparkles size={13} /> Generate
            </button>
          )}
        </div>
      </div>
    )
  }

  const tile = (kind: CharacterImageKind): React.JSX.Element => {
    const file = kind === 'reference' ? c.reference : c.avatar
    const url = file ? media('characters', c.id, file) : undefined
    return (
      <div className="img-tile">
        <div className="img-tile-head">
          <span>{KIND_LABEL[kind]}</span>
          {kind === 'reference' && c.referencePrompt && <em className="ok" title={c.referencePrompt}><Check size={11} /> locked</em>}
        </div>
        <div className="img-tile-img" onClick={() => url && set({ lightbox: url })}>
          {url ? <img src={url} alt="" draggable={false} /> : <div className="img-tile-empty">{kind === 'reference' ? <ScanFace size={26} /> : <ImagePlus size={26} />}</div>}
        </div>
        {kind === 'reference' ? (
          <div className="img-tile-actions">
            <button className="btn small block" disabled={busy || !c.avatar} onClick={() => void renderImage('reference', 'thumbnail')} title="Reverse-generate a neutral reference of the person in the thumbnail">
              From thumbnail
            </button>
            <button className="btn small block" disabled={busy || !c.appearance.trim()} onClick={() => void renderImage('reference', 'description')} title="Render a neutral reference from the physical description">
              From description
            </button>
          </div>
        ) : (
          <div className="img-tile-actions">
            <input ref={avatarPicker} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => void onAvatarPicked(e.target.files?.[0])} />
            <button className="btn small block" disabled={busy} onClick={pickAvatar}>
              Upload
            </button>
            <button
              className="btn small block"
              disabled={busy || !(c.referencePrompt || c.appearance.trim()) || !c.scenario.trim()}
              onClick={() => void renderImage('thumbnail')}
              title={
                !(c.referencePrompt || c.appearance.trim())
                  ? 'Write a physical description or create a reference first'
                  : !c.scenario.trim()
                    ? 'Write a scenario first'
                    : c.referencePrompt
                      ? 'Render the character in their scenario, in the reference’s identity wording'
                      : 'Render the character in their scenario from the physical description'
              }
            >
              <Sparkles size={13} /> Generate
            </button>
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal wide">
        <header className="modal-head">
          <h2>{isNew ? 'New character' : `Edit ${initial.name}`}</h2>
          <button
            className={`btn small variant-btn ${isNew && characters.length > 0 ? 'with-next' : ''}`}
            onClick={() => setReviseOpen(true)}
            title="Say what should change; every affected field is rewritten for you to review"
          >
            <PenLine size={14} /> Revise…
          </button>
          {isNew && characters.length > 0 && (
            <button className="btn small variant-btn" onClick={() => setVariantOpen(true)} title="Start from another character: copy its reference, choose what to keep or change">
              <Copy size={14} /> Make variant…
            </button>
          )}
          <button className="icon-btn ghost" onClick={close}>
            <X size={18} />
          </button>
        </header>

        {pendingFormChanges(c).length > 0 && (
          <div className="form-note">
            <RefreshCw size={15} />
            <span>
              <b>
                This card is {pendingFormChanges(c).length === 1 ? 'one update' : pendingFormChanges(c).length + ' updates'} behind the character form.
              </b>{' '}
              The app has learned more about what a card should say since it was written.
            </span>
            <button className="btn small" onClick={() => setUpdateOpen(true)}>
              Update…
            </button>
          </div>
        )}

        <div className="modal-body editor">
          <div className="editor-side">
            <div className="img-tiles">
              {tile('thumbnail')}
              {tile('reference')}
              {viewTile('back')}
              {viewTile('side')}
            </div>
            <p className="muted small">
              Flow: physical description → <b>reference</b> (neutral pose, plain backdrop) → <b>thumbnail</b> (reference + scenario; without a reference, the description + scenario). Every scene image reuses the reference's identity wording.
              The <b>back</b> and <b>side profile</b> views turn the reference around in the same setup (they need a reference workflow, Settings → Pictures); with chat pictures drawn from the reference, the director picks the view that matches each shot.
            </p>

            {Assisted({ field: 'imageStyle', label: 'Image style', list: 'style-presets' })}
            <datalist id="style-presets">
              {STYLES.map((s) => (
                <option key={s} value={s} />
              ))}
            </datalist>

            <div className="voice-box">
              <h4>Voice (ElevenLabs)</h4>
              {!keys?.eleven ? (
                <p className="muted small">Add your ElevenLabs key in Settings to pick a voice.</p>
              ) : (
                <>
                  <div className="row gap-sm">
                    <select
                      className="input"
                      value={voice.voiceId}
                      onChange={(e) => upVoice({ voiceId: e.target.value, voiceName: voices.find((v) => v.id === e.target.value)?.name })}
                    >
                      <option value="">— No voice —</option>
                      {voices.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.name}
                          {v.labels?.accent ? ` · ${v.labels.accent}` : ''}
                          {v.category && v.category !== 'premade' ? ` (${v.category})` : ''}
                        </option>
                      ))}
                    </select>
                    <button className="icon-btn" disabled={!preview} title="Preview voice" onClick={() => preview && void new Audio(preview).play()}>
                      <Play size={15} />
                    </button>
                  </div>
                  {voice.voiceId && (
                    <>
                      <label className="field-inline">
                        <span>Model</span>
                        <select className="input small" value={voice.modelId ?? ''} onChange={(e) => upVoice({ modelId: e.target.value || undefined })}>
                          <option value="">Default (Settings)</option>
                          {models.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      {(
                        [
                          ['stability', 'Stability', 0, 1, 0.01],
                          ['similarityBoost', 'Similarity', 0, 1, 0.01],
                          ['style', 'Style exaggeration', 0, 1, 0.01],
                          ['speed', 'Speed', 0.7, 1.2, 0.01]
                        ] as const
                      ).map(([k, label, min, max, step]) => (
                        <label key={k} className="slider">
                          <span>
                            {label} <b>{voice[k].toFixed(2)}</b>
                          </span>
                          <input type="range" min={min} max={max} step={step} value={voice[k]} onChange={(e) => upVoice({ [k]: Number(e.target.value) })} />
                        </label>
                      ))}
                    </>
                  )}
                </>
              )}
            </div>

            <div className="voice-box">
              <h4>Voice on this PC</h4>
              <p className="muted small">
                {localReads
                  ? `Replies are read by a speech model on this PC (the voice workflow “${localReads}”). It reads with what is here.`
                  : 'For a speech model on this PC, once a voice workflow is set (Settings → Voice & sound). Until then ElevenLabs reads.'}
              </p>
              <input ref={voicePicker} type="file" accept=".mp3,.wav,.flac,.ogg,.opus,.m4a,audio/*" hidden onChange={(e) => void onVoicePicked(e.target.files?.[0])} />
              <div className="field">
                <span>
                  Recording <em className="hint">— a few seconds of the voice, for a model that clones one</em>
                </span>
                {c.localVoice?.sample ? (
                  <div className="row gap-sm">
                    <audio className="voice-sample" src={media('characters', c.id, c.localVoice.sample)} controls preload="none" />
                    <button className="icon-btn" title="Use another recording" onClick={() => voicePicker.current?.click()}>
                      <Upload size={15} />
                    </button>
                    <button className="icon-btn" title="Take the recording away" onClick={() => void dropVoice()}>
                      <Trash2 size={15} />
                    </button>
                  </div>
                ) : (
                  <button className="btn small" onClick={() => voicePicker.current?.click()} title="An MP3, WAV, FLAC, OGG or M4A file. The character is saved first.">
                    <Upload size={13} /> Add a recording
                  </button>
                )}
              </div>
              {c.localVoice?.sample && (
                <label className="field">
                  <span>
                    What is said in it <em className="hint">— word for word; some models need it</em>
                  </span>
                  <textarea className="input" rows={2} value={c.localVoice?.sampleText ?? ''} onChange={(e) => upLocalVoice({ sampleText: e.target.value })} />
                </label>
              )}
              <label className="field">
                <span>
                  The voice in words <em className="hint">— for a model that makes a voice from a description</em>
                </span>
                <textarea
                  className="input"
                  rows={2}
                  value={c.localVoice?.description ?? ''}
                  onChange={(e) => upLocalVoice({ description: e.target.value })}
                  placeholder="e.g. a woman in her thirties, low and warm, unhurried, a slight rasp"
                />
              </label>
              <p className="muted small">
                Use a recording you have the right to use: your own voice, a voice actor's with their consent, or one a voice model made up. Not the voice of a real person who has not
                agreed to it.
              </p>
            </div>
          </div>

          <div className="editor-main">
            <div className="grid-2">
              <label className="field">
                <span>
                  Card name <em className="hint">— gallery and chat list</em>
                </span>
                <input className="input" value={c.name} onChange={(e) => up('name', e.target.value)} autoFocus={isNew} placeholder="e.g. Hypno Emmie" />
              </label>
              <label className="field">
                <span>
                  Name in chats <em className="hint">— what the story calls them</em>
                </span>
                <input className="input" value={c.chatName ?? ''} onChange={(e) => up('chatName', e.target.value)} placeholder={c.name || 'same as card name'} />
              </label>
              {Assisted({ field: 'tagline', label: 'Tagline', hint: 'gallery hook' })}
            </div>
            {Assisted({ field: 'tags', label: 'Tags', hint: 'comma separated' })}
            {Assisted({
              field: 'appearance',
              label: 'Physical description',
              hint: 'the starting look; it can change during a chat',
              rows: 5,
              note: (
                <>
                  Say where they are from when they have a heritage ("a Nigerian woman", "a Korean man"), and what their hair is like ("tightly coiled", "straight and fine"). A skin or hair colour alone
                  lets the face drift from picture to picture; these hold it.{c.reference ? ' A change here reaches the pictures once the reference is made again.' : ''}
                </>
              )
            })}
            {Assisted({ field: 'personality', label: 'Personality & background', hint: '{{char}} and {{user}} work here', rows: 7 })}
            {Assisted({ field: 'scenario', label: 'Scenario', hint: 'the opening scene; the director evolves it', rows: 4 })}
            {Assisted({ field: 'firstMessage', label: 'First message', rows: 6 })}
            {Assisted({ field: 'exampleDialogue', label: 'Example dialogue', hint: 'optional, shows the voice', rows: 4 })}
            {Assisted({ field: 'systemPrompt', label: 'Direction for this character', hint: 'optional: what the director and the writer follow in every chat with them', rows: 3 })}
            <label className="field">
              <span>
                Default style <em className="hint">— what a new chat with them is made in; a chat can be switched to another</em>
              </span>
              <StyleSelect value={c.style} label="Default style of this character" emptyLabel="Follow Settings" follows={settings?.style || DEFAULT_STYLE} onChange={(style) => up('style', style)} />
            </label>

            <div className="persona-box">
              <div className="field-head">
                <span>
                  You, with this character <em className="hint">— empty fields use your default persona (Settings)</em>
                </span>
                <div className="assist">
                  <button className="assist-btn" onClick={() => setPersonaGenOpen(true)} title="Write your persona for this character from its card and a prompt">
                    <Sparkles size={12} /> Generate…
                  </button>
                </div>
              </div>
              <div className="persona-grid">
                <div className="img-tiles">
                  {personaTile('persona-reference')}
                  {personaTile('persona-scene')}
                </div>
                <div className="persona-fields">
                  <label className="field">
                    <span>Your name</span>
                    <input className="input" value={c.persona?.name ?? ''} onChange={(e) => upPersona({ name: e.target.value })} placeholder={basePersona.name || 'User'} />
                  </label>
                  <label className="field">
                    <span>
                      Your role <em className="hint">— who you are to them</em>
                    </span>
                    <textarea
                      className="input"
                      rows={3}
                      value={c.persona?.description ?? ''}
                      onChange={(e) => upPersona({ description: e.target.value })}
                      placeholder={basePersona.description || 'e.g. her new flatmate; the night-shift guard at her museum'}
                    />
                  </label>
                  <label className="field">
                    <span>
                      Your physical description <em className="hint">— gets its own reference</em>
                    </span>
                    <textarea
                      className="input"
                      rows={4}
                      value={c.persona?.appearance ?? ''}
                      onChange={(e) => upPersona({ appearance: e.target.value })}
                      placeholder={basePersona.appearance || 'Same as your default persona'}
                    />
                  </label>
                </div>
              </div>
              <p className="muted small">
                Flow: physical description → <b>reference</b> → <b>in the scenario</b> (you in your role, also your picture in this character's chats). In 3PV the director draws
                you from these; with chat pictures drawn from the reference, your reference goes into the render beside the character's.
              </p>
            </div>

            <div className="persona-box screen-box">
              <div className="field-head">
                <span>
                  Who may read this character <em className="hint">— the card, its pictures and every chat with them</em>
                </span>
              </div>
              <HideSwitches value={c.hideFrom} what="this character" onChange={(hide) => setC({ ...c, hideFrom: hide.engineer || hide.moderated ? hide : undefined })} />
              <p className="muted small">You always see everything. A hidden character still shows up for those readers as an id with its counts and costs, and nothing else.</p>
              {tags.length > 0 && (
                <div className="screen-pictures">
                  <p className="muted small">
                    Its pictures. Those readers are handed a picture only when it is tagged public. The checking model tags one private when it answers yes to one of your questions about a picture (Settings, Screen) at{' '}
                    {Math.round((settings?.screen?.limit ?? 0.25) * 100)}% or more; your own tag stands over that.
                  </p>
                  {tags.map((t) => (
                    <RatingRow key={t.file} label={PICTURE_LABEL[t.what] ?? 'Picture'} rating={t.rating} ratedBy={t.ratedBy} chance={t.p} onTag={(rating) => tagPicture(t.file, rating)} />
                  ))}
                </div>
              )}
              {!isNew && <ScreenSaidBox of={{ characterId: c.id }} watch={pictureKey + '|' + tags.map((t) => t.rating + ':' + t.ratedBy).join(',') + '|' + c.updatedAt} />}
            </div>
          </div>
        </div>

        <footer className="modal-foot">
          {!isNew && (
            <button className="btn danger" onClick={() => void remove()}>
              <Trash2 size={15} /> Delete
            </button>
          )}
          <span className="muted small form-version-note" title="What the app asks a card to say changes as it is learned what the models need. A card keeps the version of the form it was written for.">
            Character form: version {formVersionOf(c)} of {cardFormVersion()}
          </span>
          <div className="spacer" />
          <button className="btn" onClick={close}>
            Cancel
          </button>
          <button
            className="btn primary"
            disabled={saving}
            onClick={async () => {
              if (await save()) close()
            }}
          >
            Save
          </button>
        </footer>

        {updateOpen && (
          <FormUpdateDialog
            draft={c}
            onCancel={() => setUpdateOpen(false)}
            onDone={(card, changed) => {
              setUpdateOpen(false)
              const undoPatch: Partial<Record<AssistField, string>> = {}
              for (const f of changed) if (f !== 'referencePrompt') undoPatch[f] = fieldValue(c, f)
              setUndo((u) => ({ ...u, ...undoPatch }))
              setC(card)
              toast(changed.length ? 'The card is updated in the editor. Look the changes over (Undo is on each field), then Save.' : 'The card counts as up to date. Save to keep that.', 'info')
            }}
          />
        )}

        {reviseOpen && (
          <ReviseDialog
            draft={c}
            onCancel={() => setReviseOpen(false)}
            onApply={(changes) => {
              setReviseOpen(false)
              const undoPatch: Partial<Record<AssistField, string>> = {}
              let next = { ...c }
              for (const ch of changes) {
                if (ch.field === 'referencePrompt') next = { ...next, referencePrompt: ch.after }
                else {
                  undoPatch[ch.field] = fieldValue(c, ch.field)
                  next = ch.field === 'tags' ? { ...next, tags: ch.after.split(',').map((t) => t.trim()).filter(Boolean) } : { ...next, [ch.field]: ch.after }
                }
              }
              setUndo((u) => ({ ...u, ...undoPatch }))
              setC(next)
              toast(`Revised ${changes.length} field${changes.length === 1 ? '' : 's'}. Review them (Undo is on each field), then Save.`, 'info')
            }}
          />
        )}

        {variantOpen && (
          <VariantDialog
            characters={characters}
            targetId={c.id}
            onCancel={() => setVariantOpen(false)}
            onDone={async (made) => {
              setVariantOpen(false)
              setC(made)
              await refresh()
              toast(`Created ${made.name}. Review the fields, then save.`, 'info')
            }}
          />
        )}

        {personaGenOpen && (
          <PersonaGenerateDialog
            card={c}
            onCancel={() => setPersonaGenOpen(false)}
            onDone={(draft) => {
              setPersonaGenOpen(false)
              // an empty name or appearance means "keep the default persona's"
              upPersona(draft)
              toast('Persona written. Review it, then generate its images.', 'info')
            }}
          />
        )}

        {job && (
          <CandidateOverlay
            title={`New ${KIND_LABEL[job.state === 'running' ? job.kind : job.candidate.kind].toLowerCase()}`}
            running={job.state === 'running' ? job : undefined}
            candidate={job.state === 'ready' ? { ...job.candidate, src: media('characters', c.id, job.candidate.file) } : undefined}
            onDiscard={() => void discard()}
            onRetry={() => job.state === 'ready' && void renderImage(job.candidate.kind, lastSource, true)}
            onUse={() => void adopt()}
          />
        )}
      </div>
    </div>
  )
}

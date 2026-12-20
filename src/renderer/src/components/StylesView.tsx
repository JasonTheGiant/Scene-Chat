import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft, Copy, ExternalLink, FileDown, FileUp, Loader2, Menu, Palette, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { DEFAULT_PRIVATE_STYLE, DEFAULT_STYLE, type Style, type StylePrivacy } from '../../../shared/styles'
import type { PackImportCheck, PackInput, PackList } from '../../../shared/packs'
import { bytesText, sourceLink } from '../../../shared/presets'
import type { StyleFileEntry, StyleImportCheck, StyleImportChoices } from '../../../shared/stylefile'
import type { LevelName, LevelText, StyleModels, StyleOverview, StyleRules, StyleStep, StyleStepRules, StylesOverview } from '../../../shared/stylepage'
import type { PictureWorkflowInfo, VideoWorkflowInfo } from '../../../shared/types'
import { AuthRequired, onReconnect } from '../api'
import { errorText } from '../lib'
import { styleRoute, STYLES_ROUTE } from '../router'
import { useStore } from '../store'
import { useLayout } from '../useMobile'
import ChoiceDialog from './ChoiceDialog'
import { blockLabel, INPUT_WORDS, inputLabel } from './ModelRules'
import NavLink from './NavLink'
import { Field, Fold } from './settings/parts'
import { useAlternates } from '../alternates'
import Hint, { HintButton } from './Hint'

/**
 * The Styles page (slice 5 of styles, docs/styles.md): the styles a chat is made in, and one style's
 * page. A style is an end-to-end setup: the rules each step of a turn is told, the picture model and
 * the video model. Its page has three parts: what it is (name, sentence, its tag), what it is made with
 * (the picture and the video workflow, by the name of their model pack), and its rule book: what each
 * step is told, passage by passage, with the level each passage comes from. Only the style's own rules
 * are written here; a passage of a higher level says where it is edited and how many styles a change
 * of it reaches.
 */

// ---------------------------------------------------------------- words

/** The steps of a turn, as the owner calls them. */
const STEP_LABEL: Record<StyleStep, string> = {
  writer: 'The reply',
  director: 'The direction',
  caption: 'The picture prompt',
  motion_prompt: 'The motion prompt',
  line: 'The line said in a video'
}
const STEP_HINT: Record<StyleStep, string> = {
  writer: 'what the story writer is told when it writes a reply',
  director: 'what the director is told when it sets the scene and stages the picture',
  caption: 'what the caption writer is told when it describes the picture for the picture model',
  motion_prompt: 'what the writer of a video prompt is told when it describes the motion for the video model',
  line: 'what decides the line a character says in a video'
}

/** The levels, from the most general to the most specific, in the colours of the legend. */
// rule isolation (slice D): a model family is no level any more; its texts are the archive, told to no turn
const LEVELS: { level: LevelName; label: string; what: string }[] = [
  { level: 'shared', label: 'Every style', what: 'the wording every style is told (not the rules of a picture or video model: those are each model’s own)' },
  { level: 'pack', label: 'This model', what: 'the rules written for that model, for the kind of input it is given: told to every style made with it' },
  { level: 'style', label: 'This style', what: "this style's own rules: told to this style only" },
  { level: 'tags', label: 'Other tags', what: 'told to a chat that has those tags, in any style' }
]

function levelLabel(t: LevelText): string {
  if (t.level === 'shared') return 'Every style'
  if (t.level === 'family') return `Model family · ${t.name ?? t.key}`
  if (t.level === 'pack') return `This model · ${t.name ?? t.key}`
  if (t.level === 'style') return 'This style'
  return `Tags · ${(t.tags ?? []).join(' + ')}`
}

/** What stands in place of a passage, in the legend's words. */
function replacedLabel(r: NonNullable<LevelText['replacedBy']>): string {
  if (r.level === 'shared') return 'every style’s wording'
  if (r.level === 'family') return `the model family ${r.name ?? r.key}`
  if (r.level === 'pack') return `the model ${r.name ?? r.key}`
  if (r.level === 'style') return 'this style’s own rule'
  return `the rule of the tags ${r.of.replace(/\.[a-z_]+$/, '')}`
}

/** The question before a style is removed: who names it, and where they go. */
function removeText(o: StyleOverview, overview: StylesOverview | undefined): string {
  const fallback = overview?.styles.find((x) => x.style.id === DEFAULT_STYLE)?.style.name ?? 'Default Public'
  const app = overview?.styles.find((x) => x.appDefault)?.style.name ?? fallback
  const who = `${plural(o.ownChats, 'chat')} and ${plural(o.ownCards, 'character')} name it${o.appDefault ? ', and Settings has it as the app’s default' : ''}.`
  const where = o.appDefault ? ` They fall back to the default style (${fallback}).` : ` They fall back to the default: a chat to its character’s style, else the app’s (${app}).`
  return `${who}${where} Its own rules stay in the rule library under its tag; nothing else is removed.`
}

/** How far a passage is told, in plain words. */
function reachWords(t: LevelText, style: StyleRules['style']): string {
  const others = (t.tags ?? []).filter((x) => x !== style.tag)
  const withTags = others.length ? `, in a chat with the tag${others.length === 1 ? '' : 's'} ${others.join(' + ')}` : ''
  const forModel = t.key && (t.level === 'style' || t.level === 'tags') ? ` (worded for the model ${t.name ?? t.key})` : ''
  if (t.level === 'shared') return 'Told to every style'
  if (t.level === 'family') return `Told to every style on the model family ${t.name ?? t.key}`
  if (t.level === 'pack') return `Told to every style made with ${t.name ?? t.key}`
  if (t.level === 'style') return `Told to this style only${withTags}${forModel}`
  return `Told to any style${withTags}${forModel}`
}

const modeWords = (t: LevelText, first: boolean): string => (first ? '' : t.mode === 'in place' ? 'in place of what is above' : 'after what is above')

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`
const startIn = (n: number): string => `${plural(n, 'character')} ${n === 1 ? 'starts' : 'start'} new chats in it`

/** A picture workflow in words: its pack's name where it has one. */
function pictureName(packs: PackList | undefined, workflow: string): string {
  const p = packs?.packs.find((x) => x.pack.kind === 'picture' && (x.pack.picture?.workflow ?? '') === workflow)
  if (p) return workflow ? `${p.pack.name} (${workflow})` : p.pack.name
  return workflow || 'No picture workflow set up'
}
function videoName(packs: PackList | undefined, workflow: string): string {
  const p = packs?.packs.find((x) => x.pack.kind === 'video' && (x.pack.video.workflow === workflow || x.pack.video.more?.includes(workflow)))
  return p ? `${p.pack.name} (${workflow})` : workflow
}
/** What a style's pictures or videos are made with, in a line: the model (pack). */
function madeWithLine(m: StyleOverview['picture'] | StyleOverview['video'], kind: 'picture' | 'video'): string {
  if (!m.workflow) return kind === 'picture' ? 'no picture workflow set' : 'no video workflow set'
  return m.pack?.name ?? m.workflow
}

const packName = (packs: PackList | undefined, id: string | undefined): string | undefined => (id ? (packs?.packs.find((x) => x.pack.id === id)?.pack.name ?? id) : undefined)
const plainFile = (file: string): string => (file.replace(/\\/g, '/').split('/').pop() ?? file).replace(/\.(safetensors|sft|gguf|ckpt)$/i, '')

/**
 * What a style is made with, in one place (rule isolation, slice C's styles:models, StyleModels): its
 * one picture model with the add-ons on every picture, its video model and the video model of each
 * alternate (that alternate's profile, its own, which may be another model), each with the workflows of each kind of video,
 * per kind of moment what a ruleset adds, and everything that is kept but not applied. Each model links
 * to its rules.
 */
function MadeWithAll({ m, packs }: { m: StyleModels; packs?: PackList }): React.JSX.Element {
  const { openRules } = useStore()
  const rulesLink = (pack: string | undefined): React.ReactNode =>
    pack ? (
      <button type="button" className="sv-link" onClick={() => openRules(`model:${pack}`)} title="Opens this model's rules on the Rules page">
        its rules <ExternalLink size={12} />
      </button>
    ) : (
      <span className="muted small">no model record</span>
    )
  const alternates = useAlternates()
  const conditions = m.byCondition.filter((c) => c.loras?.length || c.video || c.model)
  return (
    <div className="sv-all">
      <div className="sv-all-row">
        <span className="sv-made-label">Pictures</span>
        <div>
          <b>{packName(packs, m.picture.pack) ?? (m.picture.workflow || 'No picture workflow set up')}</b>
          <div className="muted small">
            {m.picture.workflow ? `workflow ${m.picture.workflow}` : 'the lab sets one up'}
            {m.picture.model ? ` · model file ${plainFile(m.picture.model)}` : ''}
            {m.picture.loras.length ? ` · on every picture: ${m.picture.loras.map((l) => `${plainFile(l.name)} (${l.strength})`).join(', ')}` : ''}
          </div>
        </div>
        {rulesLink(m.picture.pack)}
      </div>
      <div className="sv-all-row">
        <span className="sv-made-label">Videos</span>
        <div>
          <b>{m.video.workflow ? (packName(packs, m.video.pack) ?? m.video.workflow) : 'No video workflow set'}</b>
          {m.video.workflow && (
            <ul className="sv-all-list">
              <li>
                From a picture (image-to-video): <b>{m.video.workflow}</b>
              </li>
              <li>
                From a first to a last picture (first-and-last): {m.video.endWorkflow ? <b>{m.video.endWorkflow}</b> : <span className="muted">none: such a video is made from its first picture only</span>}
              </li>
              <li>
                Made longer (continue): {m.video.extendWorkflow ? <b>{m.video.extendWorkflow}</b> : <span className="muted">none: its own workflow again, from the last frame</span>}
              </li>
            </ul>
          )}
        </div>
        {rulesLink(m.video.pack)}
      </div>
      {alternates.map(({ name }) => {
        const pic = m.picture.alternates?.[name]
        if (!pic) return null
        return (
          <div className="sv-all-row" key={`picture-${name}`}>
            <span className="sv-made-label">Pictures of {name}</span>
            <div>
              <b>{packName(packs, pic.pack) ?? pic.workflow}</b>
              <div className="muted small">
                workflow {pic.workflow}
                {pic.model ? ` · model file ${plainFile(pic.model)}` : ''}
                {pic.loras.length ? ` · add-ons: ${pic.loras.map((l) => `${plainFile(l.name)} (${l.strength})`).join(', ')}` : ''}
              </div>
              <div className={pic.sameModel ? 'muted small' : 'sv-not-applied small'}>
                {pic.sameModel
                  ? 'The same model as the pictures above, with add-ons or numbers of its own: characters keep their look.'
                  : `Another model than the pictures above: characters look different in the pictures of ${name} than in the rest of a chat. A style of its own with this model keeps every picture of a chat alike.`}
              </div>
            </div>
            {rulesLink(pic.pack)}
          </div>
        )
      })}
      {alternates.map(({ name }) => {
        const alt = m.video.alternates?.[name]
        return (
          <div className="sv-all-row" key={name}>
            <span className="sv-made-label">Videos of {name}</span>
            <div>
              {alt?.workflow ? (
                <>
                  <b>{packName(packs, alt.pack) ?? alt.workflow}</b>
                  <div className="muted small">{alt.sameModel ? 'The same model as the videos above, with add-ons of its own.' : `A model of its own: every video of ${name} in this style is made with it.`}</div>
                  <ul className="sv-all-list">
                    <li>
                      From a picture: <b>{alt.workflow}</b>
                    </li>
                    <li>
                      From a first to a last picture:{' '}
                      {alt.endWorkflow && !alt.notUsed?.includes('endWorkflow') ? <b>{alt.endWorkflow}</b> : <span className="muted">none: such a video cannot end on a picture</span>}
                      {alt.endWorkflow && alt.notUsed?.includes('endWorkflow') ? <span className="sv-not-applied"> · {alt.endWorkflow} is of another model, so it is not used</span> : null}
                    </li>
                    <li>
                      Made longer:{' '}
                      {alt.extendWorkflow && !alt.notUsed?.includes('extendWorkflow') ? <b>{alt.extendWorkflow}</b> : <span className="muted">its own workflow again, from the last frame</span>}
                      {alt.extendWorkflow && alt.notUsed?.includes('extendWorkflow') ? <span className="sv-not-applied"> · {alt.extendWorkflow} is of another model, so it is not used</span> : null}
                    </li>
                  </ul>
                </>
              ) : (
                <span className="muted small">No model of its own: its videos are made with the video model above.</span>
              )}
            </div>
            {alt?.workflow ? rulesLink(alt.pack) : <span />}
          </div>
        )
      })}
      {conditions.length > 0 && (
        <div className="sv-all-row">
          <span className="sv-made-label">By kind</span>
          <ul className="sv-all-list">
            {conditions.map((c) => (
              <li key={c.tags.join('+')}>
                <span className="sv-all-tags">
                  {c.tags.map((t) => (
                    <span key={t} className="rule-tag sv-tag">
                      {t}
                    </span>
                  ))}
                </span>
                {c.loras?.length ? (
                  <div>
                    Add-ons: {c.loras.map((l) => `${plainFile(l.name)} (${l.strength})`).join(', ')}
                    {c.lorasApply === false && <span className="sv-not-applied"> · not applied: the picture workflow has no place for add-ons</span>}
                  </div>
                ) : null}
                {c.video && (
                  <div>
                    Video workflow {c.video.workflow}
                    {c.video.applies ? <span className="sv-applies"> · applies (same video model{c.video.of ? `, for ${c.video.of.map((x) => (x === 'standard' ? 'standard videos' : `videos of ${x}`)).join(' and ')}` : ''})</span> : <span className="sv-not-applied"> · not applied: {c.video.why ?? 'another video model'}</span>}
                  </div>
                )}
                {c.model && (
                  <div>
                    Picture model {plainFile(c.model.name)}
                    <span className="sv-not-applied"> · not applied: {c.model.why}</span>
                  </div>
                )}
              </li>
            ))}
          </ul>
          <span />
        </div>
      )}
      {m.notApplied.length > 0 && (
        <Fold title="Kept, not applied" summary={plural(m.notApplied.length, 'thing')}>
          <ul className="sv-all-list">
            {m.notApplied.map((x, i) => (
              <li key={i}>{x}</li>
            ))}
          </ul>
        </Fold>
      )}
    </div>
  )
}

// ---------------------------------------------------------------- a name, asked for

function NameDialog({ title, text, initial, action, onDone, onCancel }: { title: string; text: string; initial: string; action: string; onDone: (name: string) => Promise<void>; onCancel: () => void }): React.JSX.Element {
  const [name, setName] = useState(initial)
  const [busy, setBusy] = useState(false)
  const go = async (): Promise<void> => {
    if (!name.trim() || busy) return
    setBusy(true)
    try {
      await onDone(name.trim())
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onCancel()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onCancel])
  return createPortal(
    <div className="choice-backdrop" onClick={onCancel}>
      <form
        className="choice"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault()
          void go()
        }}
      >
        <h3>{title}</h3>
        <p className="muted">{text}</p>
        <label className="field">
          <span>Name</span>
          <input className="input" autoFocus value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        </label>
        <div className="choice-buttons">
          <button type="submit" className="btn primary" disabled={!name.trim() || busy}>
            {busy ? <Loader2 size={15} className="spin" /> : null} {action}
          </button>
          <button type="button" className="btn" onClick={onCancel}>
            Cancel
          </button>
        </div>
      </form>
    </div>,
    document.body
  )
}

// ---------------------------------------------------------------- a passage of the rule book

/** A text long enough to be folded: more than this many characters or lines. */
const LONG_CHARS = 420
const LONG_LINES = 7

function PassageText({ text, struck }: { text: string; struck?: boolean }): React.JSX.Element {
  const long = text.length > LONG_CHARS || text.split('\n').length > LONG_LINES
  const [all, setAll] = useState(false)
  return (
    <div className={`sv-text-wrap ${long && !all ? 'clipped' : ''}`}>
      <div className={`sv-text ${struck ? 'struck' : ''}`}>{text}</div>
      {long && (
        <button type="button" className="sv-more" onClick={() => setAll(!all)}>
          {all ? 'Show less' : `Show all · ${text.length.toLocaleString()} characters`}
        </button>
      )}
    </div>
  )
}

interface EditTarget {
  step: StyleStep
  part: string
  key?: string
  /** The text it starts with: '' for a new one. */
  text: string
}

function OwnEditor({ target, model, onSave, onClear, onCancel }: { target: EditTarget; model?: string; onSave: (text: string) => Promise<void>; onClear?: () => Promise<void>; onCancel: () => void }): React.JSX.Element {
  const [text, setText] = useState(target.text)
  const [busy, setBusy] = useState(false)
  const act = async (f: () => Promise<void>): Promise<void> => {
    setBusy(true)
    try {
      await f()
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="sv-editor">
      {target.key && (
        <p className="muted small">
          Worded for the model <b>{model ?? target.key}</b>, the one this style is made with now: no other model is told it, and this style is not told it either once it is made with another model.
        </p>
      )}
      <textarea className="input sv-textarea" autoFocus rows={Math.min(14, Math.max(4, text.split('\n').length + 1))} value={text} onChange={(e) => setText(e.target.value)} placeholder="What this step is told in this style, beside what every style is told." />
      <div className="sv-editor-foot">
        {onClear && (
          <button type="button" className="btn small danger" disabled={busy} onClick={() => void act(onClear)}>
            <Trash2 size={14} /> Take it away
          </button>
        )}
        <span className="spacer" />
        <button type="button" className="btn small" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="btn small primary" disabled={busy || !text.trim() || text.trim() === target.text.trim()} onClick={() => void act(() => onSave(text))}>
          {busy ? <Loader2 size={14} className="spin" /> : null} Save
        </button>
      </div>
    </div>
  )
}

function Passage({
  t,
  first,
  rules,
  editing,
  onEdit,
  onSave,
  onClear,
  onCancel
}: {
  t: LevelText
  first: boolean
  rules: StyleRules
  editing: boolean
  onEdit: () => void
  onSave: (text: string) => Promise<void>
  onClear: () => Promise<void>
  onCancel: () => void
}): React.JSX.Element {
  const { openRules } = useStore()
  const replaced = !t.told && !!t.characters
  const head = (
    <>
      <span className={`sv-level lv-${t.level}`}>{levelLabel(t)}</span>
      <span className="sv-of">{t.level === 'style' || t.level === 'tags' ? `${t.part ?? ''} rule` : t.level === 'pack' ? `${blockLabel(t.of)} · ${t.of}` : t.of}</span>
      {modeWords(t, first) && <span className="sv-mode">{modeWords(t, first)}</span>}
      {t.untested && (
        <span className="mr-untested" title={t.copiedFrom ? 'A copy, not yet compared by a trial on this model' : 'Edited by hand, not yet compared by a trial on this model'}>
          untested on this model
        </span>
      )}
    </>
  )
  const reach = (
    <div className="sv-reach">
      {reachWords(t, rules.style)}
      {t.reach && (t.level === 'shared' || t.level === 'family' || t.level === 'pack') && (
        <span className="muted">
          {' '}
          · a change of it reaches {t.reach.styles === t.reach.of ? `all ${plural(t.reach.of, 'style')}` : `${t.reach.styles} of ${plural(t.reach.of, 'style')}`}
        </span>
      )}
    </div>
  )
  const where = t.level === 'pack' && t.key ? (
    <button type="button" className="sv-link" onClick={() => openRules(`model:${t.key}`)} title="Opens this model's rules on the Rules page">
      Edited with the model's rules <ExternalLink size={12} />
    </button>
  ) : t.own ? (
    !editing && (
      <button type="button" className="btn small" onClick={onEdit}>
        <Pencil size={13} /> Edit
      </button>
    )
  ) : t.edit ? (
    <button type="button" className="sv-link" onClick={() => openRules(t.edit!.at)} title="Opens the Rules page at this text">
      Edited on the Rules page <ExternalLink size={12} />
    </button>
  ) : null

  if (replaced)
    return (
      <details className={`sv-passage lv-${t.level} replaced`}>
        <summary>
          <div className="sv-passage-head">
            {head}
            <span className="sv-replaced">
              replaced by {t.replacedBy ? replacedLabel(t.replacedBy) : 'a more specific level'}
            </span>
          </div>
        </summary>
        {reach}
        <PassageText text={t.text ?? ''} struck />
        <div className="sv-passage-foot">{where}</div>
      </details>
    )
  return (
    <div className={`sv-passage lv-${t.level} ${t.own ? 'own' : ''}`}>
      <div className="sv-passage-head">{head}</div>
      {reach}
      {editing ? <OwnEditor target={{ step: 'writer', part: t.part ?? '', key: t.key, text: t.text ?? '' }} model={t.name} onSave={onSave} onClear={onClear} onCancel={onCancel} /> : <PassageText text={t.text ?? ''} />}
      {!editing && <div className="sv-passage-foot">{where}</div>}
    </div>
  )
}

function StepBook({ step, rules, editing, setEditing, onSave, onClear }: { step: StyleStepRules; rules: StyleRules; editing?: string; setEditing: (k?: string) => void; onSave: (part: string, text: string, key?: string) => Promise<void>; onClear: (part: string, key?: string) => Promise<void> }): React.JSX.Element {
  const { openRules } = useStore()
  // only what is told now is listed (rule isolation, slice D): the archive (shared and family texts of a model's rules, a ruleset's
  // general text of a generator part) is told to no turn, and is counted and linked instead
  const archived = step.texts.filter((t) => t.archive && t.characters > 0)
  const shown = step.texts.filter((t) => t.characters > 0 && !t.archive)
  const hasOwn = shown.some((t) => t.own)
  const addKey = `${step.step}|add`
  const told = shown.filter((t) => t.told).length
  // the motion prompt: the video model's texts for its other kinds of input, each under its own heading
  const groups: { input: PackInput; texts: LevelText[] }[] = [{ input: 'main', texts: shown.filter((t) => !t.input || t.input === 'main') }]
  for (const input of ['end', 'extend'] as const) {
    const of = shown.filter((t) => t.input === input)
    if (of.length) groups.push({ input, texts: of })
  }
  // a model's step with nothing of its own told: what it makes is made with no rules for this model
  const kind = step.step === 'caption' ? 'picture' : step.step === 'motion_prompt' ? 'video' : undefined
  const modelOf = kind === 'picture' ? rules.picture : kind === 'video' ? rules.video : undefined
  const unguided = kind && !shown.some((t) => t.level === 'pack' && t.told && (!t.input || t.input === 'main'))
  return (
    <div className="sv-step">
      <div className="sv-step-head">
        <h4>{STEP_LABEL[step.step]}</h4>
        <span className="muted small">
          {STEP_HINT[step.step]} · {plural(told, 'passage')} told
        </span>
      </div>
      {unguided && (
        <div className="mr-unguided">
          <b>No rules for this model</b>
          {modelOf?.packName ? ` (${modelOf.packName})` : ''}: nothing is written for it, so its {kind === 'picture' ? 'pictures' : 'videos'} are made without guidance written for it, and the chat marks them.{' '}
          {modelOf?.pack && (
            <button type="button" className="sv-link" onClick={() => openRules(`model:${modelOf.pack}`)}>
              Its rules <ExternalLink size={12} />
            </button>
          )}
        </div>
      )}
      {shown.length === 0 && !unguided && <p className="muted small">Nothing is told at this step yet.</p>}
      {groups.map((g) => (
        <div key={g.input} className="sv-group">
          {g.input !== 'main' && <div className="sv-group-head">{inputLabel('video', g.input)} ({INPUT_WORDS.video[g.input]?.term}): such a video is told these, not the model's texts above</div>}
          {g.texts.map((t, i) => {
            const k = `${step.step}|${t.of}|${t.key ?? ''}|${t.input ?? ''}`
            return (
              <Passage
                key={k}
                t={t}
                first={i === 0 || t.of !== g.texts[i - 1].of}
                rules={rules}
                editing={editing === k}
                onEdit={() => setEditing(k)}
                onCancel={() => setEditing(undefined)}
                onSave={(text) => onSave(t.part ?? step.own?.part ?? '', text, t.key)}
                onClear={() => onClear(t.part ?? step.own?.part ?? '', t.key)}
              />
            )
          })}
        </div>
      ))}
      {archived.length > 0 && (
        <p className="muted small sv-archived">
          {plural(archived.length, 'archived text')} of this step {archived.length === 1 ? 'is' : 'are'} not told: {archived.length === 1 ? 'it was' : 'they were'} shared by every model, or a family of models, before each model had its own rules.{' '}
          <button type="button" className="sv-link" onClick={() => openRules('archive')}>
            The archive <ExternalLink size={12} />
          </button>
        </p>
      )}
      {!hasOwn &&
        step.own &&
        (editing === addKey ? (
          <div className="sv-passage lv-style own adding">
            <div className="sv-passage-head">
              <span className="sv-level lv-style">This style</span>
              <span className="sv-of">a new {step.own.part} rule</span>
            </div>
            <OwnEditor target={{ step: step.step, part: step.own.part, key: step.own.key, text: '' }} model={step.own.name} onSave={(text) => onSave(step.own!.part, text, step.own!.key)} onCancel={() => setEditing(undefined)} />
          </div>
        ) : (
          // a rule of the picture or motion prompt is worded for one model: none can be added while the style has no model record
          (step.own.key || (step.own.part !== 'caption' && step.own.part !== 'video')) && (
            <button type="button" className="sv-add" onClick={() => setEditing(addKey)}>
              <Plus size={14} /> Add a rule for this style
              {step.own.key && <span className="muted small"> · worded for the model {step.own.name ?? step.own.key}</span>}
            </button>
          )
        ))}
    </div>
  )
}

// ---------------------------------------------------------------- one style's page

function StylePage({ id, overview, packs, onChanged }: { id: string; overview: StylesOverview; packs?: PackList; onChanged: () => Promise<void> }): React.JSX.Element {
  const { toast, openSettings, openStyles } = useStore()
  const entry = overview.styles.find((x) => x.style.id === id)
  const style = entry?.style
  const [rules, setRules] = useState<StyleRules>()
  const [reading, setReading] = useState(false)
  const [editing, setEditing] = useState<string>()
  const [name, setName] = useState(style?.name ?? '')
  const [about, setAbout] = useState(style?.about ?? '')
  const [pictures, setPictures] = useState<PictureWorkflowInfo[]>([])
  const [videos, setVideos] = useState<VideoWorkflowInfo[]>([])
  const [ask, setAsk] = useState<'duplicate' | 'remove'>()
  const [note, setNote] = useState<string>()
  // a tag of a moment to look at the style's turns with: its rulesets come in at the level of other tags
  const [withTag, setWithTag] = useState('')
  const [tagNames, setTagNames] = useState<string[]>([])
  const alternates = useAlternates()
  const complain = useCallback((e: unknown): void => (e instanceof AuthRequired ? undefined : toast(errorText(e))), [toast])

  const readRules = useCallback(async (): Promise<void> => {
    setReading(true)
    try {
      setRules(await window.api.styles.rules(id, withTag ? [withTag] : []))
    } catch (e) {
      complain(e)
    } finally {
      setReading(false)
    }
  }, [id, withTag, complain])
  useEffect(() => {
    void readRules()
  }, [readRules])
  useEffect(() => {
    const styleTags = new Set(overview.styles.map((x) => x.style.tag).filter(Boolean))
    // the tags some ruleset has, less the styles' own: what a chat can carry beside its style
    void window.api.rulesets.get().then(
      (lib) => setTagNames(lib.tags.filter((t) => !styleTags.has(t.name) && lib.rulesets.some((r) => r.tags.includes(t.name))).map((t) => t.name)),
      () => undefined
    )
    void window.api.picture.workflows().then(setPictures, () => undefined)
    void window.api.video.workflows().then(setVideos, () => undefined)
  }, [overview])
  useEffect(() => {
    setName(style?.name ?? '')
    setAbout(style?.about ?? '')
  }, [style?.name, style?.about])

  if (!entry || !style) return <p className="muted">There is no such style. It may have been removed.</p>
  const isDefault = style.id === DEFAULT_STYLE
  const changed = name.trim() !== style.name || about.trim() !== style.about

  const saveWhat = async (): Promise<void> => {
    try {
      await window.api.styles.save({ id: style.id, name: name.trim(), about: about.trim() })
      await onChanged()
    } catch (e) {
      complain(e)
    }
  }
  /** Its mark, written at once. */
  const mark = async (value: StylePrivacy | ''): Promise<void> => {
    if ((style.privacy ?? '') === value) return
    try {
      await window.api.styles.save({ id: style.id, privacy: value || null })
      await onChanged()
    } catch (e) {
      complain(e)
    }
  }
  /** A picker changed: the model may have changed with it, so the rule book is read again, visibly. */
  const pick = async (change: { image?: Style['image'] | null; video?: Style['video'] | null }, what: string): Promise<void> => {
    const before = rules ? { picture: rules.picture.packName, video: rules.video.packName } : undefined
    try {
      await window.api.styles.save({ id: style.id, ...change })
      await onChanged()
      setReading(true)
      const next = await window.api.styles.rules(id, withTag ? [withTag] : [])
      setRules(next)
      setReading(false)
      const now = what === 'picture' ? next.picture.packName : next.video.packName
      const was = what === 'picture' ? before?.picture : before?.video
      setNote(now !== was ? `The rule book was read again: the ${what === 'picture' ? 'picture prompt' : 'motion prompt'} now follows ${now ? `the rules of the model ${now}` : 'no model’s rules'}${was ? ` (it followed ${was})` : ''}.` : `The rule book was read again for the new ${what} workflow.`)
    } catch (e) {
      setReading(false)
      complain(e)
    }
  }
  const saveOwn = async (part: string, text: string, key?: string): Promise<void> => {
    try {
      const r = await window.api.styles.writeOwn(style.id, part, text, key)
      setEditing(undefined)
      if (r.madeTag) await onChanged()
      await readRules()
    } catch (e) {
      complain(e)
    }
  }
  const clearOwn = async (part: string, key?: string): Promise<void> => {
    if (!confirm('Take this rule away from the style? It stays in the change log of the rule library.')) return
    try {
      await window.api.styles.clearOwn(style.id, part, key)
      setEditing(undefined)
      await readRules()
    } catch (e) {
      complain(e)
    }
  }

  // a reference workflow builds on a reference picture: it is not one to make a style's pictures from their caption with
  const startPictures = pictures.filter((w) => !w.reference)
  const startVideos = videos.filter((w) => !w.continues && !w.end)
  const pictureValue = style.image?.workflow === undefined ? '~settings' : style.image.workflow
  const videoValue = style.video?.workflow === undefined ? '~settings' : style.video.workflow
  const alternateValue = (name: string): string => style.video?.byAlternate?.[name]?.workflow ?? ''
  const settingsStyle = overview.styles.find((x) => x.style.id === DEFAULT_STYLE)
  const v = entry.picture.values
  const vv = entry.video.values

  return (
    <>
      <div className="sv-back">
        <NavLink to={STYLES_ROUTE} className="sv-link" onGo={() => openStyles()}>
          <ArrowLeft size={14} /> All styles
        </NavLink>
      </div>

      <section className="rules-section">
        <h3>What it is</h3>
        <div className="sv-what">
          <Field label="Name">
            <input className="input" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="In a sentence" hint="for you: what a chat in this style is like">
            <textarea className="input" rows={2} maxLength={400} value={about} onChange={(e) => setAbout(e.target.value)} />
          </Field>
        </div>
        <Field label="Private or public" hint="what is made in a chat of this style, and who is handed it">
          <div className="sv-privacy">
            <div className="segmented" role="radiogroup" aria-label="Private or public">
              {MARKS.map(([value, label]) => {
                const on = (style.privacy ?? '') === value
                return (
                  <button key={label} type="button" role="radio" aria-checked={on} className={on ? `active ${value || 'none'}` : ''} onClick={() => void mark(value)}>
                    {label}
                  </button>
                )
              })}
            </div>
            <span className="muted small">{MARK_SAYS[style.privacy ?? '']}</span>
          </div>
        </Field>
        <div className="sv-tagline muted small">
          {style.tag ? (
            <>
              Its tag: <span className="rule-tag sv-tag">{style.tag}</span> — the rules on this page that are this style's own are kept under this tag, which every turn in the style carries. A style made here gets one by itself.
            </>
          ) : (
            <>It has no tag yet. One is made by itself when you write its first own rule below: the tag is how the app keeps a style's own rules apart.</>
          )}
        </div>
        <div className="rules-save sv-page-save">
          {entry.appDefault && <span className="sv-badge">The app's default</span>}
          <span className="muted small sv-counts">
            {plural(entry.chats, 'chat')} in it · {startIn(entry.cards)}
          </span>
          <span className="spacer" />
          <button className="btn small" onClick={() => setAsk('duplicate')}>
            <Copy size={14} /> Duplicate
          </button>
          <button
            className="btn small"
            title="Writes this style, its models and its own rules into a file that works on another PC"
            onClick={() =>
              void window.api.styles
                .exportFile(style.id)
                .then((r) => toast(`Saved as ${r.file}, in ${r.path.slice(0, r.path.length - r.file.length - 1)}.`, 'info'))
                .catch(complain)
            }
          >
            <FileDown size={14} /> Save as a file
          </button>
          {!isDefault && style.id !== DEFAULT_PRIVATE_STYLE && (
            <button className="btn small danger" onClick={() => setAsk('remove')}>
              <Trash2 size={14} /> Remove
            </button>
          )}
          <button className="btn small primary" disabled={!changed || !name.trim()} onClick={() => void saveWhat()}>
            Save
          </button>
        </div>
      </section>

      <section className="rules-section">
        <h3>What it is made with</h3>
        {isDefault ? (
          <>
            <p className="muted small">The default style is made with what Settings has: its picture model is edited in Settings → Pictures, and its video models in Settings → Video. A new style starts with a copy of these and keeps it as its own: a change here does not reach any other style.</p>
            <div className="sv-made">
              <div className="sv-made-row">
                <span className="sv-made-label">Pictures</span>
                <b>{pictureName(packs, entry.picture.workflow)}</b>
                <span />

                <button type="button" className="sv-link" onClick={() => openSettings('images')}>
                  Settings → Pictures <ExternalLink size={12} />
                </button>
              </div>
              <div className="sv-made-row">
                <span className="sv-made-label">Videos</span>
                <b>{entry.video.workflow ? videoName(packs, entry.video.workflow) : 'none set'}</b>
                <span />

                <button type="button" className="sv-link" onClick={() => openSettings('video')}>
                  Settings, Video <ExternalLink size={12} />
                </button>
              </div>
            </div>
          </>
        ) : (
          <div className="sv-made">
            <Field label="Pictures" hint="the one picture model of the style: every picture of it is drawn with this">
              <select className="input" value={pictureValue} onChange={(e) => void pick({ image: e.target.value === '~settings' ? null : { workflow: e.target.value } }, 'picture')}>
                <option value="~settings">Copy the default style's ({pictureName(packs, settingsStyle?.picture.workflow ?? '')})</option>
                {pictureValue === '' && <option value="">{pictureName(packs, '')}</option>}
                {startPictures.map((w) => (
                  <option key={w.name} value={w.name}>
                    {pictureName(packs, w.name)}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Videos" hint="the one video model of the style: its workflows for each kind of video come with it">
              <select className="input" value={videoValue} onChange={(e) => void pick({ video: e.target.value === '~settings' ? null : { workflow: e.target.value } }, 'video')}>
                <option value="~settings">Copy the default style's ({settingsStyle?.video.workflow ? videoName(packs, settingsStyle.video.workflow) : 'none set'})</option>
                {startVideos.map((w) => (
                  <option key={w.name} value={w.name}>
                    {videoName(packs, w.name)}
                  </option>
                ))}
              </select>
            </Field>
            {alternates.map(({ name }) => (
              <Field key={name} label={`Videos of ${name}`} hint={`the model that makes this style's videos of ${name}: the same as above with add-ons of its own, or a model of its own`}>
                <select className="input" value={alternateValue(name)} onChange={(e) => void pick({ video: { byAlternate: { [name]: { workflow: e.target.value } } } }, 'video')}>
                  <option value="">No model of its own: the video model above makes them</option>
                  {startVideos.map((w) => (
                    <option key={w.name} value={w.name}>
                      {videoName(packs, w.name)}
                    </option>
                  ))}
                </select>
              </Field>
            ))}
          </div>
        )}
        {entry.models && (
          <>
            <h4 className="sv-sub">In one place</h4>
            <MadeWithAll m={entry.models} packs={packs} />
          </>
        )}
        <Fold title="Advanced" summary="the values a turn in this style is made with">
          <div className="sv-values">
            <span>Picture workflow</span>
            <b>{v.workflow || 'none set up'}</b>
            <span>Model file</span>
            <b>{v.unet || '—'}</b>
            <span>Text encoder</span>
            <b>{v.clip || '—'}</b>
            <span>VAE</span>
            <b>{v.vae || '—'}</b>
            <span>Steps · CFG</span>
            <b>
              {v.steps} · {v.cfg}
            </b>
            <span>Sampler · scheduler</span>
            <b>
              {v.sampler} · {v.scheduler}
            </b>
            <span>Add-ons</span>
            <b>{v.loras?.length ? v.loras.map((l) => l.name).join(', ') : 'none'}</b>
            <span>Video workflow</span>
            <b>{vv.workflow || 'none set'}</b>
            <span>Length · frame rate</span>
            <b>
              {vv.seconds} s · {vv.fps} fps
            </b>
            <span>Size</span>
            <b>{vv.megapixels} MP</b>
          </div>
          {!isDefault && <p className="muted small">These are the style's own: a change in Settings or in another style does not reach them. A picture workflow picked above brings back the values kept with it the last time it was in force; a video model brings its workflows for each kind of video and its numbers.</p>}
        </Fold>
      </section>

      <section className="rules-section sv-book">
        <h3>
          Rule book {reading && <Loader2 size={15} className="spin" />}
        </h3>
        <p className="muted small">What each step of a turn in this style is told, in the order it is told. A passage lower down is more specific: it is said after the ones above it, or in their place.</p>
        <div className="sv-legend" aria-label="The levels">
          {LEVELS.map((l) => (
            <span key={l.level} className={`sv-legend-item lv-${l.level}`} title={l.what}>
              <i /> {l.label}
            </span>
          ))}
        </div>
        {tagNames.length > 0 && (
          <label className="sv-with-tag muted small">
            Also show what a chat with this tag is told:
            <select className="input" value={withTag} onChange={(e) => setWithTag(e.target.value)}>
              <option value="">no other tag</option>
              {tagNames.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
        )}
        {note && (
          <div className="sv-note">
            {note}
            <button type="button" className="sv-link" onClick={() => setNote(undefined)}>
              OK
            </button>
          </div>
        )}
        {rules && (
          <p className="muted small">
            The picture prompt follows {rules.picture.packName ? `the rules of the model ${rules.picture.packName}` : 'no model’s rules (no model record for its workflow)'}; the motion prompt follows{' '}
            {rules.video.packName ? `the rules of the model ${rules.video.packName}` : 'no model’s rules (no video model set)'}
            {Object.entries(entry.models?.video.alternates ?? {})
              .filter(([, a]) => a.applies && !a.sameModel)
              .map(([name, a]) => `, and for videos of ${name} those of their own model ${packName(packs, a.pack) ?? a.workflow}`)
              .join('')}
            . Each model is told its own rules only.
          </p>
        )}
        <div className={`sv-steps ${reading ? 'reading' : ''}`}>
          {!rules && reading && <p className="muted small">Reading the rule book…</p>}
          {rules?.steps.map((s) => (
            <StepBook key={s.step} step={s} rules={rules} editing={editing} setEditing={setEditing} onSave={saveOwn} onClear={clearOwn} />
          ))}
        </div>
      </section>

      {ask === 'duplicate' && (
        <NameDialog
          title={`Duplicate ${style.name}`}
          text="The copy has everything this style has: its picture and video models and its own rules, under a tag of its own. Change either afterwards without touching the other."
          initial={`${style.name} copy`}
          action="Duplicate"
          onCancel={() => setAsk(undefined)}
          onDone={async (n) => {
            try {
              const made = await window.api.styles.duplicate(style.id, n)
              setAsk(undefined)
              await onChanged()
              openStyles(made.id)
            } catch (e) {
              complain(e)
            }
          }}
        />
      )}
      {ask === 'remove' && (
        <ChoiceDialog
          title={`Remove ${style.name}?`}
          text={removeText(entry, overview)}
          choices={[
            {
              label: 'Remove',
              kind: 'danger',
              onPick: () =>
                void window.api.styles
                  .remove(style.id)
                  .then(async (r) => {
                    setAsk(undefined)
                    toast(`Removed. ${plural(r.chats, 'chat')} and ${plural(r.cards, 'character')} fall back to the default.`, 'info')
                    openStyles()
                    await onChanged()
                  })
                  .catch(complain)
            }
          ]}
          onCancel={() => setAsk(undefined)}
        />
      )}
    </>
  )
}

// ---------------------------------------------------------------- a style file: what it would do here, and bringing it in

type PackChoices = NonNullable<StyleImportChoices['picture']>

/** One choice of a file, as the check offers it. */
function ChoiceRow<T extends string>({ label, value, options, onChange }: { label: string; value?: T; options: { value: T; label: string }[]; onChange: (v: T | undefined) => void }): React.JSX.Element {
  return (
    <label className="field sv-file-choice">
      <span>{label}</span>
      <select className="input" value={value ?? ''} onChange={(e) => onChange((e.target.value || undefined) as T | undefined)}>
        <option value="">Choose…</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  )
}

/** A pack of the file as the check reads it, with the choices it needs. */
function FilePack({ which, c, choices, onChoices }: { which: 'picture' | 'video'; c: PackImportCheck; choices: PackChoices; onChoices: (c: PackChoices) => void }): React.JSX.Element {
  const meets = c.workflows.filter((w) => w.state === 'differs' || w.state === 'in another pack')
  return (
    <div className="sv-file-pack">
      <b>
        {which === 'picture' ? 'Picture model' : 'Video model'}: {c.pack.name}
      </b>
      <span className="muted small">
        {c.pack.state === 'here' ? 'A model pack of this id is here already.' : 'New here.'} Workflows: {c.workflows.map((w) => `${w.name} (${w.state}${w.becomes ? ` → ${w.becomes}` : ''})`).join(', ') || 'none'}.
        {c.family ? ` Family ${c.family.name}: ${c.family.state === 'differs' ? `worded otherwise here (${(c.family.differs ?? []).join(', ')})` : c.family.state}.` : ''}
      </span>
      {c.pack.state === 'here' && (
        <ChoiceRow
          label="The pack here"
          value={choices.pack}
          options={[
            { value: 'copy', label: 'Bring the file’s in beside it' },
            { value: 'replace', label: 'Put the file’s in its place' }
          ]}
          onChange={(v) => onChoices({ ...choices, pack: v })}
        />
      )}
      {(meets.length > 0 || choices.workflows) && (
        <ChoiceRow
          label="A workflow of the same name"
          value={choices.workflows}
          options={[
            { value: 'rename', label: 'Bring the file’s in under a new name' },
            { value: 'mine', label: 'Use the one that is here' },
            { value: 'replace', label: 'Put the file’s in its place' }
          ]}
          onChange={(v) => onChoices({ ...choices, workflows: v })}
        />
      )}
      {(c.family?.state === 'differs' || choices.family) && (
        <ChoiceRow
          label="The family’s wording"
          value={choices.family}
          options={[
            { value: 'mine', label: 'Keep the wording that is here' },
            { value: 'replace', label: 'Take the file’s (every pack of the family)' }
          ]}
          onChange={(v) => onChoices({ ...choices, family: v })}
        />
      )}
    </div>
  )
}

/**
 * A style file, checked before anything is written: what it holds and what it meets here, with a choice
 * for each point that needs one. Bring it in is offered once nothing is open; the model files it lacks
 * are fetched afterwards, pack by pack, when the owner asks.
 */
function StyleFileDialog({ file, onDone, onCancel }: { file: { name?: string; text?: string; label: string }; onDone: (style: Style) => Promise<void>; onCancel: () => void }): React.JSX.Element {
  const { toast } = useStore()
  const [choices, setChoices] = useState<StyleImportChoices>({})
  const [c, setC] = useState<StyleImportCheck>()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [came, setCame] = useState<{ style: Style; check: StyleImportCheck; packs: string[] }>()
  const source = file.name ?? file.text ?? ''
  useEffect(() => {
    let live = true
    window.api.styles.check(source, choices).then(
      (r) => live && (setC(r), setError(undefined)),
      (e) => live && setError(errorText(e))
    )
    return () => {
      live = false
    }
  }, [source, choices])
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onCancel()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onCancel])
  const bring = async (): Promise<void> => {
    setBusy(true)
    try {
      const r = await window.api.styles.importFile(source, choices)
      setCame(r)
    } catch (e) {
      if (!(e instanceof AuthRequired)) setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  const missing = (came?.check ?? c)?.files.filter((f) => f.state === 'missing') ?? []
  const fetchable = (pack: string): boolean => missing.some((f) => f.pack === pack && f.canFetch)
  const unplaced = missing.filter((f) => !f.canFetch).length
  /** A pack that came in, by its name (came.packs are ids). */
  const packName = (id: string): string => [came?.check.picture, came?.check.video].find((p) => p && (p.pack.becomes ?? p.pack.id) === id)?.pack.name ?? id
  const fetchFiles = async (pack: string, at: string): Promise<void> => {
    try {
      const r = await window.api.packs.fetch(at)
      toast(r.started.length ? `Fetching ${plural(r.started.length, 'file')} of ${pack}.` : `Nothing of ${pack} can be fetched.`, 'info')
    } catch (e) {
      if (!(e instanceof AuthRequired)) toast(errorText(e))
    }
  }
  const open = !!c && !c.problems.length && !c.conflicts.length
  return createPortal(
    <div className="choice-backdrop" onClick={onCancel}>
      <div className="choice sv-file-dialog" role="dialog" aria-modal="true" aria-label="A style from a file" onClick={(e) => e.stopPropagation()}>
        <h3>{came ? `${came.style.name} came in` : `From a file: ${file.label}`}</h3>
        {error && <p className="sv-file-problem">{error}</p>}
        {!c && !error && <p className="muted">Reading the file…</p>}
        {c && !came && (
          <>
            <div className="sv-card-lines">
              <span>Style</span>
              <b>
                {c.style.name}
                {c.style.becomes.name !== c.style.name ? ` → ${c.style.becomes.name}` : ''}
                {c.style.fromDefault ? ' (a default style: the values its Settings had)' : ''}
              </b>
              <span>Pictures</span>
              <b>{c.madeWith.picture}</b>
              <span>Videos</span>
              <b>{c.madeWith.video}</b>
              <span>Own rules</span>
              <b>
                {plural(c.rules.length, 'text')}
                {c.tag ? ` · tag ${c.tag.name}${c.tag.becomes ? ` → ${c.tag.becomes}` : ''}` : ''}
              </b>
              <span>Model files</span>
              <b>{c.files.length ? `${c.files.length - missing.length} of ${c.files.length} here` : 'none listed'}</b>
            </div>
            {missing.length > 0 && (
              <ul className="sv-file-list">
                {missing.map((f) => (
                  <li key={`${f.pack}/${f.folder}/${f.name}`}>
                    {f.folder}/{f.name} {f.bytes ? `· ${bytesText(f.bytes)}` : ''} · {f.source ? `from ${sourceLink(f.source)}` : 'nothing says where it comes from'}
                  </li>
                ))}
              </ul>
            )}
            {c.style.sameName && (
              <ChoiceRow
                label="A style of this name is here"
                value={choices.name}
                options={[
                  { value: 'rename', label: 'Bring it in under a new name' },
                  { value: 'same', label: 'Bring it in beside it, same name' }
                ]}
                onChange={(v) => setChoices({ ...choices, name: v })}
              />
            )}
            {(c.tag?.state === 'differs' || choices.tag) && (
              <ChoiceRow
                label={`Its tag ${c.tag?.name ?? ''} is here with other rules`}
                value={choices.tag}
                options={[
                  { value: 'own', label: 'A tag of its own, with the file’s rules' },
                  { value: 'skip', label: 'Leave its own rules out' }
                ]}
                onChange={(v) => setChoices({ ...choices, tag: v })}
              />
            )}
            {c.picture && <FilePack which="picture" c={c.picture} choices={choices.picture ?? {}} onChoices={(p) => setChoices({ ...choices, picture: p })} />}
            {c.video && <FilePack which="video" c={c.video} choices={choices.video ?? {}} onChoices={(p) => setChoices({ ...choices, video: p })} />}
            {c.problems.map((p) => (
              <p key={p} className="sv-file-problem">
                {p}
              </p>
            ))}
            {c.conflicts.length > 0 && <p className="muted small">{plural(c.conflicts.length, 'point needs', 'points need')} a choice before it can come in.</p>}
            {(c.notes.length > 0 || c.leftOut.length > 0) && (
              <Fold title="Notes, and what the file leaves out">
                <ul className="sv-file-list">
                  {[...c.notes, ...c.leftOut].map((n) => (
                    <li key={n}>{n}</li>
                  ))}
                </ul>
              </Fold>
            )}
          </>
        )}
        {came && (
          <>
            <p>
              It is a style of its own now{came.packs.length ? `, with ${plural(came.packs.length, 'model pack')}` : ''}. No chat is in it yet.
            </p>
            {missing.length > 0 && (
              <p className="muted small">
                {plural(missing.length, 'model file')} of it {missing.length === 1 ? 'is' : 'are'} not on this PC.
                {unplaced === missing.length
                  ? ` Nothing says where ${missing.length === 1 ? 'it' : 'they'} can be fetched from.`
                  : unplaced > 0
                    ? ` Nothing says where ${unplaced} of them can be fetched from.`
                    : ''}
              </p>
            )}
            {came.packs
              .filter((p) => fetchable(p))
              .map((p) => (
                <button key={p} className="btn small" onClick={() => void fetchFiles(packName(p), p)}>
                  Fetch the missing files of {packName(p)}
                </button>
              ))}
          </>
        )}
        <div className="choice-buttons">
          {came ? (
            <button className="btn primary" onClick={() => void onDone(came.style)}>
              Open it
            </button>
          ) : (
            <button className="btn primary" disabled={!open || busy} onClick={() => void bring()}>
              {busy ? <Loader2 size={15} className="spin" /> : null} Bring it in
            </button>
          )}
          <button className="btn" onClick={onCancel}>
            {came ? 'Close' : 'Cancel'}
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}

/** The style files in the folder of style files, each to be checked and brought in. */
function StyleFiles({ files, onPick }: { files: StyleFileEntry[]; onPick: (f: StyleFileEntry) => void }): React.JSX.Element | null {
  if (!files.length) return null
  return (
    <section className="sv-files">
      <h4>Style files</h4>
      <p className="muted small">Files in the folder of style files: written here with Save as a file, or put there from someone else.</p>
      <ul className="sv-file-list">
        {files.map((f) => (
          <li key={f.file}>
            <span>
              {f.style?.name ?? f.file} <span className="muted small">· {f.file}{f.exportedAt ? ` · ${f.exportedAt.slice(0, 10)}` : ''}</span>
            </span>
            <button className="sv-link" onClick={() => onPick(f)}>
              Bring in…
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}

// ---------------------------------------------------------------- its mark

/** A style's mark as the page offers it: not marked, public, private. */
const MARKS: [StylePrivacy | '', string][] = [
  ['', 'Not marked'],
  ['public', 'Public'],
  ['private', 'Private']
]
const MARK_SAYS: Record<StylePrivacy | '', string> = {
  '': 'The screen decides about what its chats make, as for anything else.',
  public: 'A label of what it is for: the screen still checks everything its chats make.',
  private: 'Everything of a chat in it is private at once, with no check: its pictures, its videos, its text, and this style. Only you take the mark away.'
}

/** The mark on a style's card in the list. */
const MarkBadge = ({ privacy }: { privacy?: StylePrivacy }): React.JSX.Element | null =>
  privacy ? <span className={`sv-badge sv-mark ${privacy}`}>{privacy === 'private' ? 'Private' : 'Public'}</span> : null

// ---------------------------------------------------------------- the list

function StyleCard({ o, onAsk }: { o: StyleOverview; onAsk: (what: 'duplicate' | 'remove', o: StyleOverview) => void }): React.JSX.Element {
  const { openStyles } = useStore()
  return (
    <div className="sv-card">
      <div className="sv-card-head">
        <NavLink to={styleRoute(o.style.id)} className="sv-card-name" onGo={() => openStyles(o.style.id)}>
          <Palette size={16} /> {o.style.name}
        </NavLink>
        {o.appDefault && <span className="sv-badge">The app's default</span>}
        <MarkBadge privacy={o.style.privacy} />
      </div>
      {o.style.about && <p className="sv-card-about">{o.style.about}</p>}
      <div className="sv-card-lines">
        <span>Pictures</span>
        <b>{madeWithLine(o.picture, 'picture')}</b>
        <span>Videos</span>
        <b>{madeWithLine(o.video, 'video')}</b>
        <span>In use</span>
        <b>
          {plural(o.chats, 'chat')} in it · {startIn(o.cards)}
        </b>
      </div>
      <div className="sv-card-actions">
        <NavLink to={styleRoute(o.style.id)} className="btn small" onGo={() => openStyles(o.style.id)}>
          Open
        </NavLink>
        <button className="btn small" onClick={() => onAsk('duplicate', o)}>
          <Copy size={14} /> Duplicate
        </button>
        {o.style.id !== DEFAULT_STYLE && o.style.id !== DEFAULT_PRIVATE_STYLE && (
          <button className="btn small danger" onClick={() => onAsk('remove', o)}>
            <Trash2 size={14} /> Remove
          </button>
        )}
      </div>
    </div>
  )
}

export default function StylesView(): React.JSX.Element {
  const { set, toast, stylePage, openStyles } = useStore()
  const layout = useLayout()
  const [overview, setOverview] = useState<StylesOverview>()
  const [packs, setPacks] = useState<PackList>()
  const [loading, setLoading] = useState(true)
  const [ask, setAsk] = useState<{ what: 'new' | 'duplicate' | 'remove'; o?: StyleOverview }>()
  const [files, setFiles] = useState<StyleFileEntry[]>([])
  const [fromFile, setFromFile] = useState<{ name?: string; text?: string; label: string }>()
  const picker = useRef<HTMLInputElement>(null)
  const complain = useCallback((e: unknown): void => (e instanceof AuthRequired ? undefined : toast(errorText(e))), [toast])

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    try {
      const o = await window.api.styles.overview()
      setOverview(o)
      set({ styleList: o.styles.map((x) => ({ id: x.style.id, name: x.style.name })) })
    } catch (e) {
      complain(e)
    } finally {
      setLoading(false)
    }
    void window.api.packs.list().then(setPacks, () => undefined)
    void window.api.styles.files().then(setFiles, () => undefined)
  }, [complain, set])
  useEffect(() => {
    void load()
    return onReconnect(() => void load())
  }, [load])

  const page = stylePage ? overview?.styles.find((x) => x.style.id === stylePage) : undefined
  const column = useRef<HTMLDivElement>(null)
  useEffect(() => {
    // braces: in newer browsers scrollTo returns a promise, which React would take for a cleanup
    column.current?.scrollTo(0, 0)
  }, [stylePage])
  const appDefault = useMemo(() => overview?.styles.find((x) => x.appDefault)?.style.name, [overview])

  return (
    <div className="chat rules styles-view">
      <header className="chat-head">
        {layout !== 'desktop' && (
          <button className="icon-btn menu-btn" title="Menu" aria-label="Open menu" onClick={() => set({ navOpen: true })}>
            <Menu size={18} />
          </button>
        )}
        <div className="lab-badge styles-head-badge">
          <Palette size={18} />
        </div>
        <div className="chat-head-text">
          <div className="chat-title">{page ? page.style.name : 'Styles'}</div>
          <div className="chat-sub muted">{page ? page.style.about || 'A style: its rules, its picture model and its video model' : overview ? `What a chat is made in · ${plural(overview.styles.length, 'style')}` : 'Reading the styles…'}</div>
        </div>
        <div className="row gap-sm head-actions">
          <HintButton id="styles" />
          <button className="icon-btn" title="Read again" disabled={loading} onClick={() => void load()}>
            {loading ? <Loader2 size={16} className="spin" /> : <RefreshCw size={16} />}
          </button>
        </div>
      </header>
      <Hint id="styles" className="hint-in-view" />

      <div className="messages" ref={column}>
        <div className="rules-inner">
          {stylePage && overview ? (
            <StylePage key={stylePage} id={stylePage} overview={overview} packs={packs} onChanged={load} />
          ) : (
            <>
              <p className="rules-lead">
                A style is what a chat is made in, end to end: what each step of a turn is told, the picture model and the video model. Every chat is in one, picked in its header; a character can start its chats in one of its own; the
                rest start in the app's default{appDefault ? ` (now ${appDefault})` : ''}, picked in Settings → Writing → Style.
              </p>
              <div className="sv-list-head">
                <button className="btn small" onClick={() => picker.current?.click()}>
                  <FileUp size={14} /> From a file…
                </button>
                <button className="btn primary small" onClick={() => setAsk({ what: 'new' })}>
                  <Plus size={14} /> New style
                </button>
                <input
                  ref={picker}
                  type="file"
                  accept=".json,application/json"
                  hidden
                  onChange={(e) => {
                    const f = e.target.files?.[0]
                    e.target.value = ''
                    if (f) void f.text().then((text) => setFromFile({ text, label: f.name }), complain)
                  }}
                />
              </div>
              <div className="sv-cards">
                {overview?.styles.map((o) => (
                  <StyleCard key={o.style.id} o={o} onAsk={(what, x) => setAsk({ what, o: x })} />
                ))}
              </div>
              <StyleFiles files={files} onPick={(f) => setFromFile({ name: f.file, label: f.style?.name ?? f.file })} />
            </>
          )}
        </div>
      </div>

      {fromFile && (
        <StyleFileDialog
          file={fromFile}
          onCancel={() => {
            setFromFile(undefined)
            void load()
          }}
          onDone={async (s) => {
            setFromFile(undefined)
            await load()
            openStyles(s.id)
          }}
        />
      )}
      {ask?.what === 'new' && (
        <NameDialog
          title="New style"
          text="A new style starts with a copy of the default style's picture and video models, which it keeps as its own until you pick others, and it has no rules of its own yet."
          initial=""
          action="Make it"
          onCancel={() => setAsk(undefined)}
          onDone={async (n) => {
            try {
              const made = await window.api.styles.create(n)
              setAsk(undefined)
              await load()
              openStyles(made.id)
            } catch (e) {
              complain(e)
            }
          }}
        />
      )}
      {ask?.what === 'duplicate' && ask.o && (
        <NameDialog
          title={`Duplicate ${ask.o.style.name}`}
          text="The copy has everything this style has: its picture and video models and its own rules, under a tag of its own. Change either afterwards without touching the other."
          initial={`${ask.o.style.name} copy`}
          action="Duplicate"
          onCancel={() => setAsk(undefined)}
          onDone={async (n) => {
            try {
              const made = await window.api.styles.duplicate(ask.o!.style.id, n)
              setAsk(undefined)
              await load()
              openStyles(made.id)
            } catch (e) {
              complain(e)
            }
          }}
        />
      )}
      {ask?.what === 'remove' && ask.o && (
        <ChoiceDialog
          title={`Remove ${ask.o.style.name}?`}
          text={removeText(ask.o, overview)}
          choices={[
            {
              label: 'Remove',
              kind: 'danger',
              onPick: () =>
                void window.api.styles
                  .remove(ask.o!.style.id)
                  .then(async (r) => {
                    setAsk(undefined)
                    toast(`Removed. ${plural(r.chats, 'chat')} and ${plural(r.cards, 'character')} fall back to the default.`, 'info')
                    await load()
                  })
                  .catch(complain)
            }
          ]}
          onCancel={() => setAsk(undefined)}
        />
      )}
    </div>
  )
}

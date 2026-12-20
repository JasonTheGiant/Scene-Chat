import { Fragment, useState } from 'react'
import { Copy, Loader2, Pencil, Plus, Trash2 } from 'lucide-react'
import type { ArchiveText, ModelRules, ModelRulesInput, ModelRulesText, ModelRulesView } from '../../../shared/modelrules'
import { OPENING_SOURCES_BUILT, PACK_BLOCKS, PACK_INPUTS, type OpeningSource, type PackInput, type PackKind, type PackOrigin } from '../../../shared/packs'
import { AuthRequired } from '../api'
import { errorText } from '../lib'
import { useStore } from '../store'
import { Fold } from './settings/parts'

/**
 * The rules written for each generator (rule isolation, slice D; docs/rule-isolation.md): every picture
 * and video model with its own texts, per kind of input it is given, and the archive of the texts that
 * were shared before, which no model is told any more. Read by the Rules page (RulesView), and in words
 * by the Styles page and the chat's "no rules for this model" mark.
 *
 * The owner may edit a model's text here: the lab writes a model's rules only with a trial as its proof,
 * the owner's own edit is saved without one and marked untested on that model, which the page says.
 */

// ---------------------------------------------------------------- words

/** The blocks of a model's rules, in plain words first and the block id second. */
export const BLOCK_WORDS: Record<string, { label: string; what: string }> = {
  'caption.rules': { label: 'How a picture is described', what: 'The main rules the picture prompt is written by for this model: what to say, in what order, in what shape.' },
  'caption.extra': { label: 'Further notes', what: 'Short additions to the rules above.' },
  'caption.standard': { label: 'Standard pictures', what: 'How a picture that is made the standard way (of no alternate) is worded for this model.' },
  'caption.alternate': { label: 'Pictures of the alternate', what: 'How a picture made as the alternate is worded for this model (with several alternates, an @when line tells them apart).' },
  'director.picture': { label: 'What the director knows of it', what: 'Told to the director, who stages each picture: how much detail this model can take, what it can and cannot show.' },
  'video.rules': { label: 'How the motion is described', what: 'The rules the changes of a video prompt are written by: what happens to each thing in the first frame, and what the camera does.' },
  'video.default': { label: 'The usual shape of a prompt', what: 'The shape of an ordinary video prompt, said after the rules above. A kind of moment can bring a shape of its own.' },
  'director.video': { label: 'What the director knows of it', what: 'Told to the director: what this video model can show in motion, and how much fits in one clip.' },
  'video.opening': { label: 'How the prompt opens', what: 'The first frame is put in by the app at the start of the prompt, in this template. Below a line of three dashes: how a converted opening is rewritten for this model.' },
  'video.dialogue': { label: 'How a spoken line is put in', what: 'Each piece of a line said in the video is put in by the app, in this template. Empty: no words go into the prompt.' }
}
export const blockLabel = (id: string): string => BLOCK_WORDS[id]?.label ?? id

/** The kinds of input a model is given, in plain words first and the term second. */
export const INPUT_WORDS: Record<PackKind, Partial<Record<PackInput, { label: string; term: string }>>> = {
  picture: { main: { label: 'Pictures from a prompt', term: 'text-to-picture' } },
  video: {
    main: { label: 'Videos that start from a picture', term: 'image-to-video' },
    end: { label: 'Videos from a first to a last picture', term: 'first-and-last' },
    extend: { label: 'Making a video longer', term: 'continue' }
  }
}
export const inputLabel = (kind: PackKind, input: PackInput): string => INPUT_WORDS[kind][input]?.label ?? input

const ORIGIN_WORDS: Record<PackOrigin, string> = {
  author: "from the model's makers",
  community: 'from a community guide',
  tested: 'tested here',
  carried: 'carried over, unchecked',
  copied: 'a copy',
  owner: 'your own edit'
}

const OPENING_WORDS: Record<OpeningSource, { label: string; what: string }> = {
  caption: { label: 'The picture prompt, word for word', what: 'The first frame is said exactly as the picture was asked for. Best when both models read the same kind of prompt.' },
  converted: { label: 'The picture prompt, rewritten for this model', what: 'One extra model call rewrites the picture prompt into the form this video model wants, by the rules under "How the prompt opens". For a pair of models that read prompts differently.' },
  staging: { label: "The director's staging", what: 'Not built.' }
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`
const when = (iso: string | undefined): string => (iso ? new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '')

/** Where a copy came from, in words. */
export function copiedFromWords(from: string, view: Pick<ModelRulesView, 'models' | 'archive'> | undefined): string {
  if (from === 'archive') return 'the archive (the text every model shared before)'
  if (from.startsWith('archive:family:')) {
    const id = from.slice('archive:family:'.length)
    return `the archive (the family ${view?.archive.find((a) => a.family === id)?.familyName ?? id})`
  }
  return `the model ${view?.models.find((m) => m.id === from)?.name ?? from}`
}

/** A model's rules in a line: how many texts, how many untested, which kinds of input have none. */
function summaryOf(m: ModelRules): string {
  const texts = m.inputs.flatMap((i) => i.texts)
  if (!texts.length) return 'no rules yet'
  const untested = texts.filter((t) => t.untested).length
  return [plural(texts.length, 'text'), untested ? `${untested} untested` : 'all tested or written by hand'].join(' · ')
}

// ---------------------------------------------------------------- a text, clipped

const LONG_CHARS = 420
const LONG_LINES = 7

export function ClippedText({ text }: { text: string }): React.JSX.Element {
  const long = text.length > LONG_CHARS || text.split('\n').length > LONG_LINES
  const [all, setAll] = useState(false)
  return (
    <div className={`sv-text-wrap ${long && !all ? 'clipped' : ''}`}>
      <div className="sv-text">{text}</div>
      {long && (
        <button type="button" className="sv-more" onClick={() => setAll(!all)}>
          {all ? 'Show less' : `Show all · ${text.length.toLocaleString()} characters`}
        </button>
      )}
    </div>
  )
}

// ---------------------------------------------------------------- the owner's edit of a model's text

function TextEditor({ initial, onSave, onCancel }: { initial: string; onSave: (text: string) => Promise<void>; onCancel: () => void }): React.JSX.Element {
  const [text, setText] = useState(initial)
  const [busy, setBusy] = useState(false)
  return (
    <div className="mr-editor">
      <p className="muted small">Your edit is saved without a trial, so it is marked untested on this model until the lab has compared it on test scenes. It reaches this model only.</p>
      <textarea className="input sv-textarea" autoFocus rows={Math.min(16, Math.max(5, text.split('\n').length + 1))} value={text} onChange={(e) => setText(e.target.value)} />
      <div className="sv-editor-foot">
        <span className="spacer" />
        <button type="button" className="btn small" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className="btn small primary"
          disabled={busy || !text.trim() || text.trim() === initial.trim()}
          onClick={() => {
            setBusy(true)
            void onSave(text).finally(() => setBusy(false))
          }}
        >
          {busy ? <Loader2 size={14} className="spin" /> : null} Save
        </button>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------- a copy into a model

/**
 * Copies texts into a model: from an archive text (one block) into a model of its kind and a kind of
 * input, or, for a model, every text of a source (the archive, a family's archive, another model).
 */
function CopyForm({
  view,
  kind,
  from,
  block,
  to,
  input,
  onDone,
  onCancel
}: {
  view: ModelRulesView
  kind: PackKind
  /** Fixed source (an archive text), or none: the form offers the sources. */
  from?: string
  block?: string
  /** Fixed target (a model's card), or none: the form offers the models of the kind. */
  to?: string
  input?: PackInput
  onDone: () => void
  onCancel: () => void
}): React.JSX.Element {
  const { toast } = useStore()
  const targets = view.models.filter((m) => m.kind === kind)
  const families = [...new Map(view.archive.filter((a) => a.kind === kind && a.family).map((a) => [a.family!, a.familyName ?? a.family!])).entries()]
  const sources = [
    { value: 'archive', label: 'The archive: the texts every model shared before' },
    ...families.map(([id, name]) => ({ value: `archive:family:${id}`, label: `The archive: the family ${name}` })),
    ...targets.filter((m) => m.id !== to).map((m) => ({ value: m.id, label: `The model ${m.name}` }))
  ]
  const [source, setSource] = useState(from ?? 'archive')
  const [target, setTarget] = useState(to ?? targets[0]?.id ?? '')
  const [into, setInto] = useState<PackInput>(input ?? 'main')
  const [over, setOver] = useState(false)
  const [busy, setBusy] = useState(false)
  const model = view.models.find((m) => m.id === target)
  const has = model?.inputs.find((i) => i.input === into)?.texts.filter((t) => !block || t.block === block) ?? []
  const go = async (): Promise<void> => {
    setBusy(true)
    try {
      const r = await window.api.packs.copy({ from: source, to: target, input: into, ...(block ? { blocks: [block] } : {}), overwrite: over })
      toast(r.written.length ? `Copied ${plural(r.written.length, 'text')} into ${model?.name ?? target}: untested on it until a trial passes.${r.leftOut.length ? ` ${plural(r.leftOut.length, 'block')} had nothing to copy.` : ''}` : 'Nothing was copied: the source has no text of these blocks.', 'info')
      onDone()
    } catch (e) {
      if (!(e instanceof AuthRequired)) toast(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="mr-copy">
      {!from && (
        <label className="field">
          <span>Copy from</span>
          <select className="input" value={source} onChange={(e) => setSource(e.target.value)}>
            {sources.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
      )}
      {!to && (
        <label className="field">
          <span>Into the model</span>
          <select className="input" value={target} onChange={(e) => setTarget(e.target.value)}>
            {targets.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {!input && PACK_INPUTS[kind].length > 1 && (
        <label className="field">
          <span>For</span>
          <select className="input" value={into} onChange={(e) => setInto(e.target.value as PackInput)}>
            {PACK_INPUTS[kind].map((i) => (
              <option key={i} value={i}>
                {inputLabel(kind, i)} ({INPUT_WORDS[kind][i]?.term})
              </option>
            ))}
          </select>
        </label>
      )}
      {has.length > 0 && (
        <label className="check">
          <input type="checkbox" checked={over} onChange={(e) => setOver(e.target.checked)} />
          <span>
            Write over what it has ({has.map((t) => blockLabel(t.block)).join(', ')}): the text it had stays in the change log
          </span>
        </label>
      )}
      <p className="muted small">A copy is the model's own from then on: a change to one never reaches the other. It is marked untested on this model until a trial passes with it.</p>
      <div className="sv-editor-foot">
        <span className="spacer" />
        <button type="button" className="btn small" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="btn small primary" disabled={busy || !target || (has.length > 0 && !over && !!block)} onClick={() => void go()}>
          {busy ? <Loader2 size={14} className="spin" /> : <Copy size={14} />} Copy
        </button>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------- one model

function TextRow({ m, input, block, t, view, onChanged }: { m: ModelRules; input: PackInput; block: string; t?: ModelRulesText; view: ModelRulesView; onChanged: () => void }): React.JSX.Element {
  const { toast } = useStore()
  const [editing, setEditing] = useState(false)
  const complain = (e: unknown): void => {
    if (!(e instanceof AuthRequired)) toast(errorText(e))
  }
  const save = async (text: string): Promise<void> => {
    try {
      const r = await window.api.packs.ownerWrite(m.id, block, input, text)
      toast(r.says, 'info')
      setEditing(false)
      onChanged()
    } catch (e) {
      complain(e)
    }
  }
  const clear = (): void => {
    if (!confirm(`Take "${blockLabel(block)}" away from ${m.name}? It is then told nothing of it for ${inputLabel(m.kind, input).toLowerCase()}. The text stays in the change log.`)) return
    void window.api.packs.ownerClear(m.id, block, input).then(onChanged, complain)
  }
  const words = BLOCK_WORDS[block]
  return (
    <div className={`mr-text ${t ? '' : 'empty'}`} id={`model-${m.id}-${input}-${block}`}>
      <div className="mr-text-head">
        <b>{words?.label ?? block}</b>
        <span className="sv-of">{block}</span>
        {t && <span className="mr-origin">{t.origin === 'copied' || (t.origin === 'owner' && t.copiedFrom) ? `${ORIGIN_WORDS[t.origin]}${t.copiedFrom ? ` of ${copiedFromWords(t.copiedFrom, view)}` : ''}` : ORIGIN_WORDS[t.origin]}</span>}
        {t?.untested && (
          <span className="mr-untested" title="Copied or edited by hand, and not yet compared by a trial on this model">
            untested on this model
          </span>
        )}
      </div>
      {words && <div className="muted small">{words.what}</div>}
      {editing ? (
        <TextEditor initial={t?.text ?? ''} onSave={save} onCancel={() => setEditing(false)} />
      ) : t ? (
        <>
          <ClippedText text={t.text} />
          <div className="mr-text-foot">
            <span className="muted small">
              {t.changedAt ? `${when(t.changedAt)}${t.changedBy ? ` · ${t.changedBy}` : ''}` : ''}
              {t.note ? ` · ${t.note}` : ''}
            </span>
            <span className="spacer" />
            <button type="button" className="btn small" onClick={() => setEditing(true)}>
              <Pencil size={13} /> Edit
            </button>
            <button type="button" className="btn small ghost" title="Take this text away from the model" onClick={clear}>
              <Trash2 size={13} />
            </button>
          </div>
        </>
      ) : (
        <div className="mr-text-foot">
          <span className="muted small">Nothing written: the model is told nothing of this.</span>
          <span className="spacer" />
          <button type="button" className="btn small" onClick={() => setEditing(true)}>
            <Plus size={13} /> Write it
          </button>
        </div>
      )}
    </div>
  )
}

function InputRules({ m, i, view, onChanged }: { m: ModelRules; i: ModelRulesInput; view: ModelRulesView; onChanged: () => void }): React.JSX.Element {
  const [copying, setCopying] = useState(false)
  const words = INPUT_WORDS[m.kind][i.input]
  const blocks = PACK_BLOCKS[m.kind].filter((b) => view.blocks.some((x) => x.id === b))
  const told = i.texts.length
  return (
    <div className="mr-input" id={`model-${m.id}-${i.input}`}>
      <div className="mr-input-head">
        <h5>{words?.label ?? i.input}</h5>
        <span className="muted small">
          {words?.term}
          {i.workflow ? ` · made by ${i.workflow}` : ' · this model has no workflow for it yet'}
        </span>
      </div>
      {i.missing.length > 0 && (i.workflow || told > 0) && (
        <div className="mr-unguided">
          <b>No rules for this model</b>
          {told ? ` in part: nothing written for ${i.missing.map(blockLabel).join(', ').toLowerCase()}.` : '.'} Its {m.kind === 'picture' ? 'pictures' : 'videos'} of this kind are made without guidance written for it, and the chat marks them. Write the rules below, start from a copy, or ask the lab.
        </div>
      )}
      {blocks.map((b) => (
        <TextRow key={b} m={m} input={i.input} block={b} t={i.texts.find((t) => t.block === b)} view={view} onChanged={onChanged} />
      ))}
      <div className="mr-input-foot">
        <span className="muted small">
          {i.regression ? (
            <>
              Test scenes: the saved trial <b>{i.regression}</b>. The lab's every change of these rules has to hold on it.
            </>
          ) : (
            'No test scenes set yet: the lab names a saved trial for it, which every later change has to hold on.'
          )}
        </span>
        {!copying && (
          <button type="button" className="btn small" onClick={() => setCopying(true)}>
            <Copy size={13} /> Start from a copy…
          </button>
        )}
      </div>
      {copying && (
        <CopyForm
          view={view}
          kind={m.kind}
          to={m.id}
          input={i.input}
          onCancel={() => setCopying(false)}
          onDone={() => {
            setCopying(false)
            onChanged()
          }}
        />
      )}
    </div>
  )
}

function ModelCard({ m, view, open, onChanged }: { m: ModelRules; view: ModelRulesView; open?: boolean; onChanged: () => void }): React.JSX.Element {
  const { toast } = useStore()
  // a video model's kinds of input: the ones it has a workflow for, and any it has texts for
  const inputs = m.inputs.filter((i) => i.input === 'main' || i.workflow || i.texts.length)
  const without = m.inputs.filter((i) => !inputs.includes(i))
  const pickOpening = (source: OpeningSource): void => {
    void window.api.packs.opening(m.id, source).then(onChanged, (e: unknown) => {
      if (!(e instanceof AuthRequired)) toast(errorText(e))
    })
  }
  return (
    <Fold
      id={`model-${m.id}`}
      open={open}
      title={m.name}
      summary={`${m.kind === 'picture' ? 'Picture model' : 'Video model'} · ${summaryOf(m)}${m.styles.length ? ` · makes ${m.styles.map((s) => s.name).join(', ')}` : ' · no style uses it now'}`}
    >
      <div className="mr-model">
        {m.about && <p className="muted small">{m.about}</p>}
        {inputs.map((i) => (
          <InputRules key={i.input} m={m} i={i} view={view} onChanged={onChanged} />
        ))}
        {without.length > 0 && (
          <p className="muted small">
            It has no workflow for {without.map((i) => inputLabel(m.kind, i.input).toLowerCase()).join(' or ')} yet, so nothing is written for {without.length === 1 ? 'it' : 'them'}.
          </p>
        )}
        <Fold title="Advanced" summary={m.kind === 'video' ? 'its workflows, where its prompt opens from' : 'its workflow'}>
          <div className="sv-values">
            {m.workflows.map((w) => (
              <Fragment key={w.name}>
                <span>{w.role === 'main' ? (m.kind === 'picture' ? 'Workflow' : 'Starts from a picture') : w.role === 'end' ? 'First-and-last' : w.role === 'extend' ? 'Continues a video' : 'Same model, add-ons'}</span>
                <b>{w.name}</b>
              </Fragment>
            ))}
            {m.family && (
              <>
                <span>Family label</span>
                <b>{m.family}</b>
              </>
            )}
          </div>
          {m.kind === 'video' && (
            <label className="field">
              <span>Where the first frame in its prompt comes from</span>
              <select className="input" value={m.opening ?? 'caption'} onChange={(e) => pickOpening(e.target.value as OpeningSource)}>
                {OPENING_SOURCES_BUILT.map((s) => (
                  <option key={s} value={s}>
                    {OPENING_WORDS[s].label}
                  </option>
                ))}
              </select>
              <em className="hint">{OPENING_WORDS[m.opening ?? 'caption'].what}</em>
            </label>
          )}
        </Fold>
      </div>
    </Fold>
  )
}

/** Every model with its rules. at: a model's id to open (a link from a chat's mark or a style's page). */
export function ModelRulesSection({ view, at, onChanged }: { view: ModelRulesView; at?: string; onChanged: () => void }): React.JSX.Element {
  const pictures = view.models.filter((m) => m.kind === 'picture')
  const videos = view.models.filter((m) => m.kind === 'video')
  const none = view.models.filter((m) => !m.inputs.some((i) => i.texts.length)).length
  return (
    <section className="rules-section" id="rules-models">
      <h3>Rules for each model</h3>
      <p className="muted small">
        Each picture model and each video model is told its own rules and nothing else: a rule written for one never reaches another. A video model has rules for each kind of video it makes (from a picture, from a first to a last
        picture, made longer). A model with no rules still works: what it makes is made without guidance written for it, and the chat marks it. The lab writes these rules and proves each change on test scenes; you can edit them
        here too.
      </p>
      {none > 0 && <p className="muted small">{plural(none, 'model has', 'models have')} no rules yet.</p>}
      {!view.models.length && <p className="muted small">There are no models yet: a model is made for each workflow that makes pictures or videos.</p>}
      {pictures.length > 0 && <div className="rules-tags-title">Picture models</div>}
      {pictures.map((m) => (
        <ModelCard key={m.id} m={m} view={view} open={at === m.id ? true : undefined} onChanged={onChanged} />
      ))}
      {videos.length > 0 && <div className="rules-tags-title">Video models</div>}
      {videos.map((m) => (
        <ModelCard key={m.id} m={m} view={view} open={at === m.id ? true : undefined} onChanged={onChanged} />
      ))}
    </section>
  )
}

// ---------------------------------------------------------------- the archive

function ArchiveEntry({ a, view, onChanged }: { a: ArchiveText; view: ModelRulesView; onChanged: () => void }): React.JSX.Element {
  const [copying, setCopying] = useState(false)
  const id = `archive-${a.block}-${a.family ? `family-${a.family}` : 'shared'}`
  return (
    <div className="mr-text" id={id}>
      <div className="mr-text-head">
        <b>{a.family ? `The family ${a.familyName ?? a.family}` : 'The text every model shared'}</b>
        <span className="mr-origin">{a.family ? 'family text' : a.rewritten ? 'rewritten by the lab' : 'as the app ships it'}</span>
        <span className="mr-archived">told to no model</span>
      </div>
      <ClippedText text={a.text} />
      <div className="mr-text-foot">
        <span className="muted small">{a.changedAt ? when(a.changedAt) : ''}</span>
        <span className="spacer" />
        {!copying && view.models.some((m) => m.kind === a.kind) && (
          <button type="button" className="btn small" onClick={() => setCopying(true)}>
            <Copy size={13} /> Copy to a model…
          </button>
        )}
      </div>
      {copying && (
        <CopyForm
          view={view}
          kind={a.kind}
          from={a.from}
          block={a.block}
          onCancel={() => setCopying(false)}
          onDone={() => {
            setCopying(false)
            onChanged()
          }}
        />
      )}
    </div>
  )
}

/** The archive: what every model, or every model of a family, was told before rule isolation. Read-only; copied into a model. */
export function ArchiveSection({ view, at, onChanged }: { view: ModelRulesView; at?: string; onChanged: () => void }): React.JSX.Element {
  const blocks = [...new Set(view.archive.map((a) => a.block))]
  return (
    <section className="rules-section" id="rules-archive">
      <h3>Archive</h3>
      <p className="muted small">
        Before every model had its own rules, the picture and video models shared these texts, and models of one family shared a family's text. They are kept here, unchanged, and no model is told them any more. Copy one into a
        model to start its rules from it: the copy is that model's own, and untested on it until the lab has tried it.
      </p>
      <Fold title={`${plural(view.archive.length, 'text')}`} summary="told to no model" open={at ? true : undefined}>
        {blocks.map((b) => (
          <Fold key={b} id={`archive-${b}`} title={`${blockLabel(b)} (${view.archive.find((a) => a.block === b)?.kind === 'picture' ? 'picture models' : 'video models'})`} summary={b} open={at === b ? true : undefined}>
            <div className="mr-model">
              {view.archive
                .filter((a) => a.block === b)
                .map((a) => (
                  <ArchiveEntry key={a.from} a={a} view={view} onChanged={onChanged} />
                ))}
            </div>
          </Fold>
        ))}
      </Fold>
    </section>
  )
}

/** A rulesAt of the Rules page as the model or the archive block it names (undefined: neither). */
export function modelAt(at: string | undefined, view: ModelRulesView | undefined): { model?: string; archive?: string } | undefined {
  if (!at || !view) return undefined
  if (at.startsWith('model:')) return { model: at.slice('model:'.length) }
  // a chat's mark: the workflow that made a picture or a video ('' none on record: made before picture workflows)
  if (at.startsWith('picture-workflow:')) {
    const name = at.slice('picture-workflow:'.length)
    if (!name) return undefined
    const m = view.models.find((x) => x.kind === 'picture' && x.workflows.some((w) => w.name === name))
    return m ? { model: m.id } : undefined
  }
  if (at.startsWith('video-workflow:')) {
    const name = at.slice('video-workflow:'.length)
    const m = view.models.find((x) => x.kind === 'video' && x.workflows.some((w) => w.name === name))
    return m ? { model: m.id } : undefined
  }
  // a style's page: <block>[#<input>]@<pack>, <block>@family:<id>, or a generator block's shared text
  const [key, where] = at.split('@')
  const block = key.split('#')[0]
  if (!view.blocks.some((b) => b.id === block)) return undefined
  if (!where || where.startsWith('family:')) return { archive: block }
  return { model: where }
}

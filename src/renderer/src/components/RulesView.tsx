import { useCallback, useEffect, useState } from 'react'
import { Loader2, Menu, Pencil, Plus, RefreshCw, ScrollText, Trash2 } from 'lucide-react'
import { hasUses, isBuiltIn, isConditional, isModelPart, isShot, MODEL_PARTS, RULESET_PARTS, tagKey, type RuleBlockView, type Ruleset, type RulesetLibrary, type RulesetLora, type RulesetPart, type RulesetUses, type RuleTag } from '../../../shared/rulesets'
import { modelNeedsOf, type ComfyModelLists, type Settings, type ShotTestView, type VideoProfile, type VideoWorkflowInfo } from '../../../shared/types'
import { AuthRequired, onReconnect } from '../api'
import { errorText, media } from '../lib'
import { SHOT_CAMERA_WORDS, SHOT_TEMPLATE, type ShotCard } from '../../../shared/shots'
import { useStore } from '../store'
import { useLayout } from '../useMobile'
import LoraStack from './LoraStack'
import { ArchiveSection, modelAt, ModelRulesSection } from './ModelRules'
import type { ModelRulesView } from '../../../shared/modelrules'
import { Field, Fold } from './settings/parts'
import AlternateSection from './AlternateSection'
import Hint, { HintButton } from './Hint'

/**
 * The rule library: what the models are told, and what is used to make a turn, from what holds for
 * every story down to what holds for one kind of moment, in one place.
 *
 * - For every story: the owner's own rules (Settings.openrouter.globalInstructions), edited here.
 * - Kinds of story and moment: the tags and the rulesets of them (shared/rulesets.ts). A ruleset holds
 *   wording (the lab writes it; here it is read) and what a turn of its kind is made with: a picture
 *   model, add-ons, a video workflow (RulesetUses), which the owner can set here as well as the lab.
 *   That is where "this add-on for sword fights" is said: it was a setting for all chats before.
 * - The owner's alternate (AlternateSection.tsx): a second way of making pictures and videos, by a
 *   condition the owner writes.
 * - What is still a setting with a condition: the video profile of each alternate, listed from
 *   Settings.
 * - The rules for each model (rule isolation, slice D, ModelRules.tsx): every picture and video model
 *   with its own texts per kind of input, where each came from and whether it is untested, its test
 *   scenes and its opening source; the owner may edit them (saved untested). A ruleset's parts for a
 *   generator are shown per model, its general and family texts as its archive. A ruleset's picture
 *   model is no longer offered (a style has one), and one that is kept is said to be not applied.
 * - The wording the app ships with for each step that is not a model's own (server/rules.ts), which the
 *   lab may rewrite and the owner can put back.
 * - The archive: the shared and family texts of the models' rules, told to no model, copied into one.
 *
 * What a character adds is on their card, and what a chat adds is in that chat (the sliders button in
 * its header): the left pane says where each layer is.
 */

const PART_LABEL: Record<RulesetPart, { label: string; what: string }> = {
  writer: { label: 'For the writer', what: 'What a story of this kind reads like: tone, pacing, what it dwells on.' },
  video: { label: 'For the video prompt', what: 'How a video of this kind is described to the video model.' },
  line: { label: 'For the spoken line', what: 'Which line of the reply is said aloud in a video of this kind.' },
  picture: { label: 'For the director: the picture', what: 'Where the picture of a video starts and what it shows when this is the kind of shot.' },
  account: { label: 'For the director: what happens', what: 'How what happens in the video is told and timed in this kind of shot.' },
  camera: { label: 'For the director: the camera', what: 'How the director says the move of the camera in this kind of shot.' },
  caption: { label: 'For the picture caption', what: 'How a picture of this kind is described to the picture model.' },
  director: { label: 'For the director', what: 'How a turn of this kind is directed: what its pictures stage, frame and leave out.' }
}

const when = (iso: string | undefined): string => (iso ? new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '')
const plain = (file: string): string => (file.replace(/\\/g, '/').split('/').pop() ?? file).replace(/\.(safetensors|sft|gguf|ckpt)$/i, '')

const dayOf = (at: number): string => (at ? new Date(at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '')

/** One saved test video with what it was to show, what the rule checks said and the owner's verdict. */
function ShotTest({ t, onJudge }: { t: ShotTestView; onJudge: (t: ShotTestView, verdict: 'pass' | 'fail' | null) => void }): React.JSX.Element {
  const failed = Object.entries(t.checks).filter(([, v]) => v === 'FAIL').map(([k]) => k)
  return (
    <div className="shot-test">
      {t.video ? (
        <video src={media(t.video)} poster={t.picture && media(t.picture)} controls loop playsInline preload="none" />
      ) : (
        <div className="shot-test-none">no video was made</div>
      )}
      <div className="shot-test-head">
        <span className="shot-test-name">{t.scene}</span>
        <span className="muted small">
          {t.label} · {dayOf(t.at)}
        </span>
      </div>
      {t.text && <div className="shot-test-text">Sent: {t.text}</div>}
      {t.eye && <div className="muted small">Look for: {t.eye}</div>}
      <div className="small">
        Automatic checks: <span className={t.byRule === 'pass' ? 'shot-ok' : 'shot-bad'}>{t.byRule === 'pass' ? 'pass' : `fail (${failed.join(', ')})`}</span>
        {t.sheet && (
          <>
            {' · '}
            <a href={media(t.sheet)} target="_blank" rel="noreferrer">
              frames
            </a>
          </>
        )}
      </div>
      <div className="shot-test-verdict">
        <span className="small">Your verdict:</span>
        <button type="button" className={`btn small ${t.verdict === 'pass' ? 'shot-pass' : 'ghost'}`} onClick={() => onJudge(t, t.verdict === 'pass' ? null : 'pass')}>
          Pass
        </button>
        <button type="button" className={`btn small ${t.verdict === 'fail' ? 'shot-fail' : 'ghost'}`} onClick={() => onJudge(t, t.verdict === 'fail' ? null : 'fail')}>
          Fail
        </button>
      </div>
    </div>
  )
}

/** A card's test videos: the newest run of each of its test scenes, and the runs before it folded away for comparison. */
function ShotTests({ tests, onJudge }: { tests: ShotTestView[]; onJudge: (t: ShotTestView, verdict: 'pass' | 'fail' | null) => void }): React.JSX.Element | null {
  if (!tests.length) return <p className="muted small">No test videos have been saved for this kind of shot yet.</p>
  const scenes = [...new Set(tests.map((t) => t.scene))].sort()
  const latest = scenes.map((s) => tests.find((t) => t.scene === s)!)
  const earlier = tests.filter((t) => !latest.includes(t))
  const judged = latest.filter((t) => t.verdict)
  return (
    <div className="shot-tests">
      <div className="shot-tests-title">
        Test videos <span className="muted small">made-up scenes on a made-up character · {judged.length ? `${judged.filter((t) => t.verdict === 'pass').length} of ${latest.length} passed by you` : 'not judged by you yet'}</span>
      </div>
      <div className="shot-tests-grid">
        {latest.map((t) => (
          <ShotTest key={t.run + t.scene} t={t} onJudge={onJudge} />
        ))}
      </div>
      {!!earlier.length && (
        <Fold title="Earlier runs" summary={`${earlier.length} videos, to compare`}>
          <div className="shot-tests-grid">
            {earlier.map((t) => (
              <ShotTest key={t.run + t.scene} t={t} onJudge={onJudge} />
            ))}
          </div>
        </Fold>
      )}
    </div>
  )
}

function Tag({ tag, on, onClick }: { tag: RuleTag | { name: string }; on?: boolean; onClick?: () => void }): React.JSX.Element {
  const conditional = 'when' in tag && isConditional(tag as RuleTag)
  return (
    <button className={`rule-tag ${conditional ? 'conditional' : ''} ${on ? 'on' : ''}`} onClick={onClick} disabled={!onClick}>
      {tag.name}
    </button>
  )
}

/** A video profile of Settings that still comes in by a condition of its own. */
function profiles(s: Settings): { when: string; brings: string }[] {
  const out: { when: string; brings: string }[] = []
  const add = (p: VideoProfile | undefined, said: string): void => {
    if (p?.workflow) out.push({ when: said, brings: `Video workflow ${p.workflow}` })
  }
  for (const [name, p] of Object.entries(s.video.byAlternate ?? {})) add(p, `The video is of ${name}`)
  return out
}

/** What a ruleset uses, in a line each. */
function UsesLines({ uses, models }: { uses: RulesetUses; models?: ModelRulesView }): React.JSX.Element {
  const v = uses.video
  const own = v ? [v.seconds && `${v.seconds} s`, v.fps && `${v.fps} fps`, v.megapixels && `${v.megapixels} MP`, v.interpolation && `smoothed by ${plain(v.interpolation)}`].filter(Boolean).join(' · ') : ''
  const name = (pack: string): string => models?.models.find((m) => m.id === pack)?.name ?? pack
  return (
    <div className="rules-uses-lines">
      {/* a style has one picture model (rule isolation, slice C): a ruleset's picture model is kept and not applied */}
      {uses.model && (
        <div>
          <span>Picture model</span>
          <b>{plain(uses.model)}</b>
          <em>kept, not applied: a style draws every picture with its one picture model</em>
        </div>
      )}
      {Object.entries(uses.pictureFor ?? {}).flatMap(([pack, p]) => [
        ...(p.model
          ? [
              <div key={`${pack}-model`}>
                <span>Picture model</span>
                <b>{plain(p.model)}</b>
                <em>for {name(pack)} · kept, not applied</em>
              </div>
            ]
          : []),
        ...(p.loras ?? []).map((l) => (
          <div key={`${pack}-${l.name}`}>
            <span>Add-on</span>
            <b>{plain(l.name)}</b>
            <em>
              strength {l.strength} · on pictures of {name(pack)}
            </em>
          </div>
        ))
      ])}
      {(uses.loras ?? []).map((l) => (
        <div key={l.name}>
          <span>Add-on</span>
          <b>{plain(l.name)}</b>
          <em>
            strength {l.strength}
            {l.trigger ? ` · adds "${l.trigger}" to the caption` : ''}
          </em>
        </div>
      ))}
      {v && (
        <div>
          <span>Video workflow</span>
          <b>{v.workflow}</b>
          <em>in place of the profile's own{own ? ` · ${own}` : ''}</em>
        </div>
      )}
    </div>
  )
}

/**
 * Sets what a ruleset uses: the add-ons and the video workflow. No picture model (rule isolation, slice
 * D): a style has one picture model, so a ruleset's is kept and never applied, and the page no longer
 * offers to set one; one that is kept is said, and can be taken away.
 */
function UsesEditor({ ruleset, lists, workflows, settings, onDone, onCancel }: { ruleset: Ruleset; lists?: ComfyModelLists; workflows: VideoWorkflowInfo[]; settings: Settings; onDone: (lib: RulesetLibrary) => void; onCancel: () => void }): React.JSX.Element {
  const { toast } = useStore()
  const kept = ruleset.uses?.model ?? ''
  const [dropModel, setDropModel] = useState(false)
  // the add-ons for the pictures of the picture workflow in force (its picture pack): a ruleset's add-ons are always one pack's
  const [pack, setPack] = useState<string>()
  const [loras, setLoras] = useState<RulesetLora[]>([])
  useEffect(() => {
    void window.api.packs.list().then(
      (list) => {
        const p = settings.comfy.workflow ? list.packs.find((x) => x.pack.kind === 'picture' && x.pack.picture?.workflow === settings.comfy.workflow) : undefined
        setPack(p?.pack.id)
        setLoras((p && ruleset.uses?.pictureFor?.[p.pack.id]?.loras) || [])
      },
      () => undefined
    )
  }, [settings.comfy.workflow, ruleset])
  const [workflow, setWorkflow] = useState(ruleset.uses?.video?.workflow ?? '')
  const [busy, setBusy] = useState(false)
  const needs = settings.comfy.modelNeeds ?? []
  const starts = workflows.filter((w) => !w.continues && !w.end)
  const save = async (): Promise<void> => {
    setBusy(true)
    try {
      // a workflow that stays keeps the values of its own that the lab set with it
      const video = !workflow ? null : workflow === ruleset.uses?.video?.workflow ? ruleset.uses.video : { workflow, ...(workflows.find((w) => w.name === workflow)?.numbers ?? {}) }
      // the model is not sent (kept as it is) unless the kept one is taken away
      onDone(await window.api.rulesets.setUses(ruleset.tags, { ...(dropModel ? { model: '' } : {}), ...(pack ? { loras } : {}), video }))
    } catch (e) {
      if (!(e instanceof AuthRequired)) toast(errorText(e))
      setBusy(false)
    }
  }
  return (
    <div className="rules-uses-edit">
      {kept && (
        <label className="check mr-kept">
          <input type="checkbox" checked={dropModel} onChange={(e) => setDropModel(e.target.checked)} />
          <span>
            It keeps the picture model <b>{plain(kept)}</b>, which is not applied: a style draws every picture with its one picture model. Take it away.
          </span>
        </label>
      )}
      <Field block label="Add-ons (LoRAs)" hint="Laid over the picture model of the picture workflow in force, for a turn of this kind, after the ones every picture has. Another picture workflow keeps its own.">
        {!pack ? (
          <p className="muted small">No picture workflow is set up, so there are no pictures to add these to yet.</p>
        ) : (
        <LoraStack
          value={loras}
          options={lists?.loras ?? []}
          needs={needs}
          // an add-on that stays keeps its trigger words; one that is added takes the ones recorded for its file
          onChange={(next) => setLoras(next.map((l) => ({ name: l.name, strength: l.strength, trigger: loras.find((x) => x.name === l.name)?.trigger ?? modelNeedsOf(needs, l.name)?.trigger })))}
        />
        )}
      </Field>
      <Field label="Video workflow" hint="Makes the videos of a turn of this kind, in place of the workflow of the video profile. Applied only in a style whose video model it is of (the same model, with other add-ons).">
        <select className="input" value={workflow} onChange={(e) => setWorkflow(e.target.value)}>
          <option value="">The profile's own</option>
          {workflow && !starts.some((w) => w.name === workflow) && <option value={workflow}>{workflow} (not found)</option>}
          {starts.map((w) => (
            <option key={w.name} value={w.name}>
              {w.name}
            </option>
          ))}
        </select>
      </Field>
      {!lists && <p className="muted small">ComfyUI is not running, so the lists of models are empty: what is set stays as it is.</p>}
      <div className="rules-save">
        <button className="btn small" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
        <button className="btn primary small" disabled={busy} onClick={() => void save()}>
          Save
        </button>
      </div>
    </div>
  )
}

export default function RulesView(): React.JSX.Element {
  const { settings, set, saveSettings, toast, rulesAt } = useStore()
  const layout = useLayout()
  const [lib, setLib] = useState<RulesetLibrary>()
  const [blocks, setBlocks] = useState<RuleBlockView[]>()
  const [shots, setShots] = useState<ShotCard[]>()
  const [tests, setTests] = useState<ShotTestView[]>([])
  const [lists, setLists] = useState<ComfyModelLists>()
  const [workflows, setWorkflows] = useState<VideoWorkflowInfo[]>([])
  const [models, setModels] = useState<ModelRulesView>()
  const [loading, setLoading] = useState(true)
  // opened at a tag's rulesets (from a style's page): those rulesets alone
  const [filter, setFilter] = useState<string | undefined>(rulesAt?.startsWith('tag:') ? rulesAt.slice(4) : undefined)
  const [editing, setEditing] = useState<string>()
  const [adding, setAdding] = useState<string[]>()
  const [mine, setMine] = useState(settings?.openrouter.globalInstructions ?? '')
  const [saving, setSaving] = useState(false)

  const complain = useCallback(
    (e: unknown): void => {
      if (!(e instanceof AuthRequired)) toast(errorText(e))
    },
    [toast]
  )
  const load = useCallback(() => {
    setLoading(true)
    void Promise.all([window.api.rulesets.get().then(setLib), window.api.rulesets.blocks().then(setBlocks), window.api.packs.rules().then(setModels)])
      .catch(complain)
      .finally(() => setLoading(false))
    // what there is to pick from when a ruleset's uses are set
    void window.api.comfy.models().then(setLists, () => setLists(undefined))
    void window.api.video.workflows().then(setWorkflows, () => undefined)
    // a server from before the shot library has no such call: the section is then left out
    void window.api.rulesets.shots().then(setShots, () => setShots(undefined))
    void window.api.rulesets.shotTests().then(setTests, () => setTests([]))
  }, [complain])
  useEffect(() => {
    load()
    return onReconnect(load)
  }, [load])

  // the rules of the models, read again after an edit of the owner's
  const readModels = useCallback(() => {
    void window.api.packs.rules().then(setModels, complain)
  }, [complain])

  // opened at a rule block, a tag's rulesets, a model's rules or the archive (a link from a style's page or a chat's mark):
  // scrolled to once what it names is on the page
  const at = modelAt(rulesAt, models)
  const atBlock = rulesAt && !rulesAt.startsWith('tag:') && rulesAt !== 'archive' && rulesAt !== 'alternates' && !at ? rulesAt : undefined
  useEffect(() => {
    if (!rulesAt) return
    if (rulesAt.startsWith('tag:')) setFilter(rulesAt.slice(4))
    const id = rulesAt.startsWith('tag:') ? 'rules-rulesets' : rulesAt === 'archive' ? 'rules-archive' : rulesAt === 'alternates' ? 'rules-alternates' : at?.model ? `model-${at.model}` : at?.archive ? `archive-${at.archive}` : `rule-block-${rulesAt}`
    // a fold opened by the link lays out first
    const t = setTimeout(() => document.getElementById(id)?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 60)
    return () => clearTimeout(t)
  }, [rulesAt, blocks, lib, models, at?.model, at?.archive])

  const judge = (t: ShotTestView, verdict: 'pass' | 'fail' | null): void => {
    void window.api.rulesets.judgeShot(t.run, t.scene, verdict).then(setTests, complain)
  }

  const saved = settings?.openrouter.globalInstructions ?? ''
  const saveMine = async (): Promise<void> => {
    if (!settings) return
    setSaving(true)
    try {
      await saveSettings({ openrouter: { ...settings.openrouter, globalInstructions: mine.trim() } })
      toast('Saved. It applies from the next reply on.', 'info')
    } catch (e) {
      complain(e)
    }
    setSaving(false)
  }
  const reset = (id: string): void => {
    if (!confirm(`Put ${id} back to the wording the app shipped with?`)) return
    void window.api.rulesets.resetBlock(id).then(setBlocks).catch(complain)
  }
  const create = (tags: string[]): void => {
    void window.api.rulesets
      .create(tags)
      .then((next) => {
        setLib(next)
        setAdding(undefined)
        setEditing(tagKey(tags))
      })
      .catch(complain)
  }
  const remove = (r: Ruleset): void => {
    const words = RULESET_PARTS.some((p) => r.parts[p]) ? ' Its wording goes with it (it stays in the change log).' : ''
    if (!confirm(`Remove the ruleset of ${r.tags.join(' + ')}?${words}`)) return
    void window.api.rulesets.remove(r.tags).then(setLib).catch(complain)
  }

  const tags = lib?.tags ?? []
  const always = tags.filter((t) => !isConditional(t))
  // an alternate has a section of its own (AlternateSection)
  const conditional = tags.filter((t) => isConditional(t) && !isShot(t) && !isBuiltIn(t.name) && !t.alternate)
  // a kind of shot that the director is not offered yet: no ruleset says where its picture starts
  const shotsWaiting = tags.filter((t) => isShot(t) && !(shots ?? []).some((c) => c.id === t.name))
  const builtIn = tags.filter((t) => isBuiltIn(t.name))
  const used = (name: string): number => (lib?.rulesets ?? []).filter((r) => r.tags.includes(name)).length
  const rulesets = (lib?.rulesets ?? []).filter((r) => !filter || r.tags.includes(filter)).sort((a, b) => a.tags.length - b.tags.length || a.tags.join().localeCompare(b.tags.join()))
  const stillSettings = settings ? profiles(settings) : []
  // the wording the app ships with: the blocks of the steps that are not a model's own rules (those are per model, above, and
  // their shared texts the archive), and none of the per-model or family entries the list carries beside them
  const generator = new Set((models?.blocks ?? []).map((b) => b.id))
  const storyBlocks = (blocks ?? []).filter((b) => !b.id.includes('@') && !generator.has(b.id))
  const rewritten = storyBlocks.filter((b) => b.rewritten).length
  const modelName = (key: string): string => models?.models.find((m) => m.id === key)?.name ?? key
  const tagRow = (t: RuleTag, extra?: React.ReactNode): React.JSX.Element => (
    <div key={t.name} className="rules-tag-row">
      <Tag tag={t} on={filter === t.name} onClick={() => setFilter(filter === t.name ? undefined : t.name)} />
      <span className="rules-tag-about">
        {t.about}
        {extra}
        {!used(t.name) && <span className="muted"> · no ruleset uses it yet</span>}
        {t.when && (
          <span className="rules-tag-when">
            <b>When:</b> {t.when}
          </span>
        )}
      </span>
    </div>
  )

  return (
    <div className="chat rules">
      <header className="chat-head">
        {layout !== 'desktop' && (
          <button className="icon-btn menu-btn" title="Menu" aria-label="Open menu" onClick={() => set({ navOpen: true })}>
            <Menu size={18} />
          </button>
        )}
        <div className="lab-badge rules-head-badge">
          <ScrollText size={18} />
        </div>
        <div className="chat-head-text">
          <div className="chat-title">Rules</div>
          <div className="chat-sub muted">{lib ? `What the models are told, and what makes a turn · ${lib.rulesets.length} ruleset${lib.rulesets.length === 1 ? '' : 's'}` : 'Reading the library…'}</div>
        </div>
        <div className="row gap-sm head-actions">
          <HintButton id="rules" />
          <button className="icon-btn" title="Read again" disabled={loading} onClick={load}>
            {loading ? <Loader2 size={16} className="spin" /> : <RefreshCw size={16} />}
          </button>
        </div>
      </header>
      <Hint id="rules" className="hint-in-view" />

      <div className="messages">
        <div className="rules-inner">
          <p className="rules-lead">
            Every reply, picture and video is made by a model that was told what to do. This is where that telling is kept, from the most general to the most specific, together with which models make a turn of one kind. A more specific
            rule is said after a more general one, so it wins where the two disagree.
          </p>

          <section className="rules-section">
            <h3>For every story</h3>
            <p className="muted small">
              Your own rules, given to the writer and the director in every chat. Keep this for what is about you as a reader whatever the story is ("write in second person", "never speak for me"). What belongs to one character goes
              on their card, and what belongs to one chat goes into that chat's own direction.
            </p>
            <textarea className="input" rows={4} value={mine} placeholder="Nothing yet. e.g. Write in second person. Never decide what I say or do." onChange={(e) => setMine(e.target.value)} />
            <div className="rules-save">
              {mine.trim() !== saved.trim() && <span className="set-unsaved">Not saved yet</span>}
              <button className="btn primary small" disabled={saving || mine.trim() === saved.trim()} onClick={() => void saveMine()}>
                Save
              </button>
            </div>
          </section>

          <AlternateSection lib={lib} used={used} onLib={setLib} complain={complain} />

          <section className="rules-section">
            <h3>Kinds of story, moment and shot</h3>
            <p className="muted small">
              A <b>tag</b> is a word for a kind of story, a kind of moment, or a kind of shot a video is filmed as. A <b>ruleset</b> belongs to one tag or to several, and applies to a turn that has all of them. It can hold wording for the models, and it can say what a
              turn of its kind is made with: another picture model, add-ons, another video workflow. The lab writes the wording and makes new tags, since it sees what they produce: ask it in plain words ("fights should read and
              look like a martial arts film"). What a ruleset uses, you can also set here.
            </p>
            {always.length > 0 && (
              <div className="rules-tags">
                <div className="rules-tags-title">
                  You put these on a chat <span className="muted">· they hold for every turn of it</span>
                </div>
                {always.map((t) => tagRow(t, (settings?.chatTags ?? []).includes(t.name) && <span className="muted"> · on new chats by default</span>))}
              </div>
            )}
            {conditional.length > 0 && (
              <div className="rules-tags">
                <div className="rules-tags-title">
                  The director decides these <span className="muted">· turn by turn, in any chat</span>
                </div>
                {conditional.map((t) => tagRow(t))}
              </div>
            )}
            {shots && (
              <div className="rules-tags">
                <div className="rules-tags-title">
                  The director picks one of these for a video <span className="muted">· the kind of shot, chosen before the picture is staged</span>
                </div>
                <p className="muted small">
                  Where the picture starts, how the action is told and what the camera does all follow from the kind of shot, and a reply shows which one was chosen under its direction. A kind of shot is a tag like the others, and
                  its wording is in the ruleset of that tag below. The lab writes both: ask it to change one, add one or take one away. The app itself only has the blank card.
                </p>
                {!shots.length && <p className="muted small">There are none. A video is then directed without a kind of shot, and the director decides the camera by itself.</p>}
                {shots.map((c) => (
                  <Fold key={c.id} title={c.name} summary={`${SHOT_CAMERA_WORDS[c.camera]}${c.offered === 'directed' ? ' · only when you directed the video' : ''}${c.alternate ? ` · ${c.alternate} only` : ''}`}>
                    <div className="rules-shot">
                      <div className="rules-shot-row">
                        <span className="rules-context-when">Chosen when</span>
                        <span>{c.when}</span>
                      </div>
                      <div className="rules-shot-row">
                        <span className="rules-context-when">The picture</span>
                        <span>{c.picture}</span>
                      </div>
                      {c.account && (
                        <div className="rules-shot-row">
                          <span className="rules-context-when">What happens</span>
                          <span>{c.account}</span>
                        </div>
                      )}
                      <div className="rules-shot-row">
                        <span className="rules-context-when">The camera</span>
                        <span>
                          {SHOT_CAMERA_WORDS[c.camera]}
                          {c.cameraHow ? `. How the director says it: ${c.cameraHow}` : ''}
                          {c.move ? ` If it says no move: "${c.move}".` : ''}
                        </span>
                      </div>
                      <div className="rules-shot-row">
                        <span className="rules-context-when">A good result</span>
                        <span>{c.pass}</span>
                      </div>
                      <div className="muted small">
                        The director answers "{c.id}" · {c.changedBy === 'starter' ? 'from the set the library began with' : 'written by the lab'}
                        {c.changedAt ? ` · ${when(c.changedAt)}` : ''} ·{' '}
                        <button className="link" onClick={() => setFilter(c.id)}>
                          its rulesets
                        </button>
                      </div>
                    </div>
                    <ShotTests tests={tests.filter((t) => t.card === c.id)} onJudge={judge} />
                  </Fold>
                ))}
                {shotsWaiting.map((t) => tagRow(t, <span className="muted"> · not offered to the director yet: its ruleset does not say where the picture starts</span>))}
                <Fold title="The blank card" summary="what the lab fills in">
                  <div className="rules-shot">
                    {SHOT_TEMPLATE.map((f) => (
                      <div key={f.field} className="rules-shot-row">
                        <span className="rules-context-when">
                          {f.field}
                          {f.needed ? '' : ' (optional)'}
                        </span>
                        <span>
                          <span className="muted">{f.kept === 'tag' ? 'On the tag. ' : 'In its ruleset. '}</span>
                          {f.about}
                        </span>
                      </div>
                    ))}
                  </div>
                </Fold>
                {tests.some((t) => !shots.some((c) => c.id === t.card)) && (
                  <Fold title="Test videos of shots that are gone" summary="kept to compare">
                    <ShotTests tests={tests.filter((t) => !shots.some((c) => c.id === t.card))} onJudge={judge} />
                  </Fold>
                )}
              </div>
            )}
            <div className="rules-tags">
              <div className="rules-tags-title">
                The app knows these by itself <span className="muted">· nobody is asked, and they cannot be changed</span>
              </div>
              {builtIn.map((t) => tagRow(t))}
            </div>

            <div className="rules-filter" id="rules-rulesets">
              {filter ? (
                <>
                  Rulesets with <Tag tag={{ name: filter }} on />
                  <button className="link" onClick={() => setFilter(undefined)}>
                    show all
                  </button>
                </>
              ) : (
                <span className="muted">
                  {lib?.rulesets.length ?? 0} ruleset{lib?.rulesets.length === 1 ? '' : 's'}
                </span>
              )}
              <span className="spacer" />
              {!adding && (
                <button className="btn small" onClick={() => setAdding(filter ? [filter] : [])}>
                  <Plus size={14} /> New ruleset
                </button>
              )}
            </div>
            {adding && (
              <div className="rules-set adding">
                <div className="rules-set-about">A new ruleset, for turns that have all of these tags:</div>
                <div className="rules-set-tags">
                  {tags.map((t) => (
                    <Tag key={t.name} tag={t} on={adding.includes(t.name)} onClick={() => setAdding(adding.includes(t.name) ? adding.filter((n) => n !== t.name) : [...adding, t.name].sort())} />
                  ))}
                </div>
                {adding.length > 0 && lib?.rulesets.some((r) => tagKey(r.tags) === tagKey(adding)) && <div className="muted small">There is a ruleset of exactly these tags already: it is below.</div>}
                <div className="rules-save">
                  <button className="btn small" onClick={() => setAdding(undefined)}>
                    Cancel
                  </button>
                  <button className="btn primary small" disabled={!adding.length || !!lib?.rulesets.some((r) => tagKey(r.tags) === tagKey(adding))} onClick={() => create(adding)}>
                    Make it
                  </button>
                </div>
              </div>
            )}
            {rulesets.map((r) => {
              const key = tagKey(r.tags)
              // the parts for a generator (video, caption) are worded per model (rule isolation): the text for each model is told to that
              // model alone; the general text and a family's are the archive, told to no model
              const worded = RULESET_PARTS.filter((p) => r.parts[p] && !isModelPart(p))
              const perModel = MODEL_PARTS.flatMap((p) => Object.entries((p === 'video' ? r.videoFor : r.captionFor) ?? {}).filter(([k, t]) => !k.startsWith('family:') && t.text.trim()).map(([k, t]) => ({ part: p, key: k, t })))
              const archived = MODEL_PARTS.flatMap((p) => [
                ...(r.parts[p]?.text.trim() ? [{ part: p, label: 'for every model', t: r.parts[p]! }] : []),
                ...Object.entries((p === 'video' ? r.videoFor : r.captionFor) ?? {})
                  .filter(([k, t]) => k.startsWith('family:') && t.text.trim())
                  .map(([k, t]) => ({ part: p, label: `for the family ${models?.archive.find((a) => a.family === k.slice('family:'.length))?.familyName ?? k.slice('family:'.length)}`, t }))
              ])
              return (
                <div key={key} className="rules-set">
                  <div className="rules-set-head">
                    <span className="rules-set-tags">
                      {r.tags.map((n) => (
                        <Tag key={n} tag={tags.find((t) => t.name === n) ?? { name: n }} on={filter === n} onClick={() => setFilter(filter === n ? undefined : n)} />
                      ))}
                    </span>
                    <span className="muted small">
                      {r.changedAt ? `changed ${when(r.changedAt)}` : `made ${when(r.createdAt)}`}
                      {r.changedBy ? ` by ${r.changedBy}` : ''}
                    </span>
                  </div>
                  {r.about && <div className="rules-set-about">{r.about}</div>}
                  <div className="muted small">
                    Applies to a turn that {r.tags.length === 1 ? 'has this tag' : `has all ${r.tags.length} of these tags`}.
                  </div>

                  <div className={`rules-uses ${!hasUses(r) && editing !== key ? 'bare' : ''}`}>
                    <div className="rules-uses-head">
                      <span>{!hasUses(r) && editing !== key ? 'Made with the same models as any other turn.' : 'What it uses'}</span>
                      {editing !== key && settings && (
                        <span className="row gap-sm">
                          <button className="rules-uses-btn" onClick={() => setEditing(key)}>
                            <Pencil size={12} /> {hasUses(r) ? 'Change' : 'Set'}
                          </button>
                          <button className="rules-uses-btn" title="Remove this ruleset" onClick={() => remove(r)}>
                            <Trash2 size={12} />
                          </button>
                        </span>
                      )}
                    </div>
                    {editing === key && settings ? (
                      <UsesEditor
                        ruleset={r}
                        lists={lists}
                        workflows={workflows}
                        settings={settings}
                        onCancel={() => setEditing(undefined)}
                        onDone={(next) => {
                          setLib(next)
                          setEditing(undefined)
                        }}
                      />
                    ) : r.uses && hasUses(r) ? (
                      <UsesLines uses={r.uses} models={models} />
                    ) : null}
                  </div>

                  {worded.map((p) => (
                    <Fold key={p} title={PART_LABEL[p].label} summary={`${r.parts[p]!.replace ? 'replaces the more general wording · ' : ''}${r.parts[p]!.text.length.toLocaleString()} characters`}>
                      <p className="muted small">
                        {PART_LABEL[p].what} {r.parts[p]!.replace ? 'It stands in place of the more general wording, not after it.' : 'It is added after the more general wording.'}
                      </p>
                      <div className="rules-text">{r.parts[p]!.text}</div>
                    </Fold>
                  ))}
                  {perModel.map(({ part, key: k, t }) => (
                    <Fold key={`${part}@${k}`} title={`${PART_LABEL[part].label} · ${modelName(k)}`} summary={`told to this model only · ${t.text.length.toLocaleString()} characters`}>
                      <p className="muted small">
                        {PART_LABEL[part].what} Worded for the model {modelName(k)}: no other model is told it. {t.replace ? 'It stands in place of the model’s own rules, not after them.' : 'It is added after the model’s own rules.'}
                      </p>
                      <div className="rules-text">{t.text}</div>
                    </Fold>
                  ))}
                  {archived.length > 0 && (
                    <Fold title="Archive" summary={`${archived.length} text${archived.length === 1 ? '' : 's'} told to no model`}>
                      <p className="muted small">Written before each model had its own rules: for every model, or for a family of models. Kept to read and copy from; no model is told them. The lab copies one into a model with a trial.</p>
                      {archived.map((x, i) => (
                        <div key={i} className="mr-text">
                          <div className="mr-text-head">
                            <b>{PART_LABEL[x.part].label}</b>
                            <span className="mr-origin">{x.label}</span>
                            <span className="mr-archived">told to no model</span>
                          </div>
                          <div className="rules-text">{x.t.text}</div>
                        </div>
                      ))}
                    </Fold>
                  )}
                  {!worded.length && !perModel.length && <div className="muted small rules-nowords">{archived.length ? 'No wording told to any model.' : 'No wording of its own.'}</div>}
                </div>
              )
            })}
            {lib && !rulesets.length && <p className="muted small rules-none">{filter ? 'No ruleset has this tag.' : 'No ruleset yet, so every turn is told the same and made with the same models.'}</p>}
          </section>

          {models && <ModelRulesSection view={models} at={at?.model} onChanged={readModels} />}

          {stillSettings.length > 0 && (
            <section className="rules-section">
              <h3>Still a setting</h3>
              <p className="muted small">
                The video profile of an alternate is a whole profile (a workflow with its own way to end on a picture and to continue), and it is still set in Settings → Video. A ruleset's video workflow stands in for the
                workflow of whichever profile makes the video. High quality is no profile: it makes a video longer, whichever workflow makes it.
              </p>
              <div className="rules-context">
                {stillSettings.map((x, i) => (
                  <div key={i} className="rules-context-row">
                    <span className="rules-context-when">{x.when}</span>
                    <span className="rules-context-brings">{x.brings}</span>
                    <span className="muted small">Settings → Video</span>
                  </div>
                ))}
              </div>
            </section>
          )}


          <section className="rules-section">
            <h3>The wording the app ships with</h3>
            <p className="muted small">
              Under all of the above are the standing instructions for each step that is not a picture or video model's own: how a reply is written, how a scene is directed, how a spoken line is picked. The lab may rewrite one; Reset
              puts the original back. How a picture or a video is described to its model is in each model's rules above.
            </p>
            <Fold title={`${storyBlocks.length} blocks`} summary={rewritten ? `${rewritten} rewritten by the lab` : 'all as shipped'} open={atBlock ? true : undefined}>
              {storyBlocks.map((b) => (
                <Fold key={b.id} id={`rule-block-${b.id}`} title={b.id} open={atBlock === b.id ? true : undefined} summary={`${b.rewritten ? `rewritten${b.changedAt ? ` ${when(b.changedAt)}` : ''}` : 'as shipped'} · ${b.text.length.toLocaleString()} characters`}>
                  <p className="muted small">{b.about}</p>
                  {b.rewritten && (
                    <button type="button" className="btn small ghost" onClick={() => reset(b.id)}>
                      Reset to the original
                    </button>
                  )}
                  <div className="rules-text">{b.text}</div>
                </Fold>
              ))}
            </Fold>
          </section>

          {models && models.archive.length > 0 && <ArchiveSection view={models} at={at?.archive ?? (rulesAt === 'archive' ? 'archive' : undefined)} onChanged={readModels} />}
        </div>
      </div>
    </div>
  )
}

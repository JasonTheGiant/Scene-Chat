import { useEffect, useState } from 'react'
import { modelNeedsOf, PICTURE_NUMBER_KEYS, type PictureWorkflowInfo, type Settings } from '../../../../shared/types'
import type { PackList } from '../../../../shared/packs'
import type { PictureOptions } from '../../../../shared/stylepage'
import { useStore } from '../../store'
import { useAlternates } from '../../alternates'
import LoraStack from '../LoraStack'
import ModelNeedsEditor, { needsLine } from '../ModelNeedsEditor'
import SizeSlider from '../SizeSlider'
import { Check, Combo, Field, Fold, Num, Sub, type SettingsForm } from './parts'

const plain = (file: string): string => file.replace(/\.(safetensors|sft|gguf|ckpt)$/i, '')

/** A picture workflow in words: its model pack's name where it has one. Short, for a drop-down. */
function workflowName(packs: PackList | undefined, name: string): string {
  const p = packs?.packs.find((x) => x.pack.kind === 'picture' && x.pack.picture?.workflow === name)
  return p ? p.pack.name : name
}

/** The line under the picker: the workflow's model family and its file name in the library. */
function workflowDetail(packs: PackList | undefined, name: string): string | undefined {
  if (!name) return undefined
  const p = packs?.packs.find((x) => x.pack.kind === 'picture' && x.pack.picture?.workflow === name)
  const fam = p?.family ? packs?.families?.find((f) => f.id === p.family)?.name ?? p.family : undefined
  return `${fam ? `Model family: ${fam} · ` : ''}workflow ${name}`
}

/**
 * A pick of a file for an adopted workflow's loader: what its own node offers. An empty value stays
 * empty until one is picked: no file is put there by itself.
 */
function LoaderPick({ list, value, onChange }: { list: string[] | undefined; value: string; onChange: (v: string) => void }): React.JSX.Element {
  if (!list?.length) return <input className="input mono" value={value} placeholder="ComfyUI did not answer: type the file name" onChange={(e) => onChange(e.target.value)} />
  return (
    <select className="input" value={value} onChange={(e) => onChange(e.target.value)}>
      {!value && <option value="">Pick a file…</option>}
      {value && !list.includes(value) && <option value={value}>{value} (not offered by this workflow's loader)</option>}
      {list.map((x) => (
        <option key={x} value={x}>
          {x}
        </option>
      ))}
    </select>
  )
}

/** The pictures of a chat: when one is made and how it looks first, then the models, then what most people leave alone. */
export default function ImagesSection({ f }: { f: SettingsForm }): React.JSX.Element {
  const { s, up, setS, comfyLists } = f
  const { comfy, closeSettings, openRules, openLab, settings } = useStore()
  const c = s.comfy
  const alternates = useAlternates()
  // the picture workflow in force ('' = none set up: the app has no graph of its own), whose loaders say what can be picked
  const workflow = c.workflow ?? ''
  const referenceWorkflow = c.referenceWorkflow ?? ''
  const [workflows, setWorkflows] = useState<PictureWorkflowInfo[]>([])
  const [packs, setPacks] = useState<PackList>()
  const [opts, setOpts] = useState<PictureOptions>()
  const [switching, setSwitching] = useState(false)
  useEffect(() => {
    void window.api.picture.workflows().then(setWorkflows, () => undefined)
    void window.api.packs.list().then(setPacks, () => undefined)
  }, [])
  useEffect(() => {
    if (!workflow) return setOpts(undefined)
    let alive = true
    void window.api.picture.options(workflow).then(
      (o) => alive && setOpts(o),
      () => alive && setOpts(undefined)
    )
    return () => {
      alive = false
    }
  }, [workflow, comfy.online])
  /**
   * Another workflow picked: the values kept with it come into the form in place of the ones of the
   * workflow it leaves (the server keeps those with that one when it saves). Back to the workflow that is
   * saved, the saved values come back. So Save never sends one workflow's values over another's.
   */
  const pickWorkflow = async (name: string): Promise<void> => {
    const saved = settings?.comfy
    if (saved && name === (saved.workflow ?? '')) {
      const back = Object.fromEntries(PICTURE_NUMBER_KEYS.map((k) => [k, structuredClone(saved[k])]))
      return setS((p) => ({ ...p, comfy: { ...p.comfy, ...back, workflow: name } }))
    }
    setSwitching(true)
    try {
      const o = await window.api.picture.options(name)
      setS((p) => ({ ...p, comfy: { ...p.comfy, ...structuredClone(o.kept), workflow: name } }))
    } finally {
      setSwitching(false)
    }
  }
  const adopted = !!workflow
  const takes = (v: string): boolean => !!opts?.takes.includes(v)
  const plainWorkflows = workflows.filter((w) => !w.reference)
  const referenceWorkflows = workflows.filter((w) => w.reference)
  const toLab = (
    <button
      className="link"
      onClick={() => {
        closeSettings()
        openLab()
      }}
    >
      the lab
    </button>
  )
  /** What an adopted workflow has no place for, among the values under Advanced: said once, in one line. */
  const notTaken = adopted
    ? ([['clip', 'the text encoder'], ['vae', 'the decoder (VAE)'], ['steps', 'steps'], ['cfg', 'CFG'], ['sampler', 'the sampler'], ['scheduler', 'the scheduler'], ['negative', 'the negative prompts']] as const).filter(([v]) => !takes(v)).map(([, w]) => w)
    : []
  /** One line in place of a picker that the workflow has no place for. */
  const fixed = (what: string, why?: string): React.JSX.Element => (
    <p className="muted small set-fixed">
      {what[0].toUpperCase() + what.slice(1)}: {why ?? 'this workflow has no place for it (its graph sets it itself), so there is nothing to pick.'}
    </p>
  )
  const needs = c.modelNeeds ?? []
  const lorasInUse = [...new Set((c.loras ?? []).map((l) => l.name).filter(Boolean))]
  const loraCount = (c.loras ?? []).length
  const toRules = (
    <button
      className="link"
      onClick={() => {
        closeSettings()
        openRules()
      }}
    >
      Rules
    </button>
  )

  /** A picture model's own sampler settings, under its picker: closed while nothing is recorded. */
  const modelNeeds = (name: string): React.JSX.Element | null => {
    if (!name) return null
    const line = needsLine(modelNeedsOf(needs, name))
    return (
      <Fold title="What this model needs" summary={line || 'nothing recorded: the general settings under Advanced apply'}>
        <p className="muted small">
          Some models only work well with their own settings (a fast, "distilled" model wants few steps and a CFG of 1). What is filled in here is used for every picture made with {plain(name)}; an empty box leaves the general
          setting in charge. The lab fills these in when it sets a model up.
        </p>
        <ModelNeedsEditor
          name={name}
          kind="model"
          list={needs}
          onChange={(v) => up('comfy', { modelNeeds: v })}
          general={{ steps: c.steps, cfg: c.cfg, sampler: c.sampler, scheduler: c.scheduler }}
          samplers={opts?.options.sampler ?? comfyLists?.samplers}
          schedulers={opts?.options.scheduler ?? comfyLists?.schedulers}
        />
      </Fold>
    )
  }

  return (
    <>
      {!comfy.online && (
        <div className="set-note warn">
          ComfyUI is not running, so the lists of installed models are empty and nothing can be drawn.{' '}
          <button className="link" onClick={() => f.go('connections')}>
            Accounts &amp; connections
          </button>
        </div>
      )}

      <Sub title="In a chat" hint="Whether a reply has a picture is not a setting: the send buttons say it turn by turn (text only, with a picture, with a video)." />
      <div className="grid-2">
        <Field label="Camera" hint="Where the picture is seen from in a new chat. A chat can switch it in its header.">
          <select className="input" value={c.defaultPov} onChange={(e) => up('comfy', { defaultPov: e.target.value as Settings['comfy']['defaultPov'] })}>
            <option value="first">1PV: through your eyes</option>
            <option value="second">2PV: beside you, the character in profile</option>
            <option value="third">3PV: an onlooker, both of you in the picture</option>
          </select>
        </Field>
        <Field label="Shape" hint="What a picture is when the director has no reason for another.">
          <select className="input" value={c.defaultAspect} onChange={(e) => up('comfy', { defaultAspect: e.target.value as Settings['comfy']['defaultAspect'] })}>
            <option value="portrait">Portrait</option>
            <option value="landscape">Landscape</option>
            <option value="square">Square</option>
          </select>
        </Field>
      </div>
      <Field block label="Size" hint="Larger pictures are sharper and take longer. The shape stays the same.">
        <SizeSlider value={c.megapixels ?? 1} onChange={(v) => up('comfy', { megapixels: v })} />
      </Field>
      <Check checked={c.livePreview} onChange={(livePreview) => up('comfy', { livePreview })} label="Show a picture while it is being drawn" />

      <Sub title="Picture model" />
      <Field
        label="Picture workflow"
        hint="The ComfyUI graph every picture is made with, from its description. The app has none of its own: the lab writes one for the model you pick, tries it and adopts it. Each keeps its own values below; picking one brings its values back."
      >
        <select className="input" value={workflow} disabled={switching} onChange={(e) => void pickWorkflow(e.target.value)}>
          {!adopted && <option value="">None set up yet</option>}
          {plainWorkflows.map((w) => (
            <option key={w.name} value={w.name}>
              {workflowName(packs, w.name)}
            </option>
          ))}
          {adopted && !plainWorkflows.some((w) => w.name === workflow) && <option value={workflow}>{workflow} (not in the library)</option>}
        </select>
        {workflowDetail(packs, workflow) && <p className="muted small set-fixed">{workflowDetail(packs, workflow)}</p>}
      </Field>
      {!adopted && <div className="set-note warn">No picture can be made until a picture workflow is set up. Ask {toLab} to set one up for a model that fits this computer.</div>}
      {adopted && opts && !opts.comfy && <div className="set-note warn">ComfyUI did not answer, so the lists of what this workflow's loaders offer are empty. What is set stays as it is.</div>}
      {adopted &&
        (takes('model') ? (
          <>
            <Field label="Model" hint="The model file this workflow's loader loads: what that loader offers.">
              <LoaderPick list={opts?.options.model} value={c.unet} onChange={(unet) => up('comfy', { unet })} />
            </Field>
            {modelNeeds(c.unet)}
          </>
        ) : (
          fixed('Model', `this workflow loads its own${opts?.model ? ` (${plain(opts.model)})` : ''}; it takes none from here.`)
        ))}
      {adopted && (
        <div className="set-note">
          A model or an add-on that only some pictures are made with (the pictures of an alternate, one subject, one style) is not a setting any more. It belongs to the ruleset of that kind of turn: {toRules}
        </div>
      )}

      {adopted &&
        (!takes('lora') ? (
          fixed('Add-ons (LoRAs)', 'this workflow has no slot for add-ons, so its pictures are made without them.')
        ) : (
          <Fold title="Add-ons for every picture (LoRAs)" summary={loraCount ? `${loraCount} in use` : 'none'} open={loraCount > 0}>
            <p className="muted small">
              A LoRA is a small file laid over the picture model that teaches it one thing: a style, a subject, a kind of detail. It changes every picture it is loaded for, and only works with the model family it was made for. The
              lab finds and tries them for you.
            </p>
            <Field block label="For every picture" hint="Applied in this order. One made for a single subject does not belong here: it goes with the ruleset of that kind of turn.">
              <LoraStack value={c.loras ?? []} options={opts?.options.lora ?? comfyLists?.loras ?? []} needs={needs} onChange={(v) => up('comfy', { loras: v })} />
            </Field>
            {lorasInUse.length > 0 && (
              <Fold title="What these LoRAs need" summary={`${lorasInUse.filter((n) => needsLine(modelNeedsOf(needs, n))).length} of ${lorasInUse.length} recorded`}>
                <p className="muted small">The strength a LoRA is meant to be used at and the words it was trained on, kept for each file and filled in wherever it is added above. The lab records them from a LoRA's page.</p>
                {lorasInUse.map((n) => (
                  <ModelNeedsEditor key={n} name={n} kind="lora" list={needs} onChange={(v) => up('comfy', { modelNeeds: v })} />
                ))}
              </Fold>
            )}
          </Fold>
        ))}

      {adopted && (
        <Fold summary={[takes('steps') && `${c.steps} steps`, takes('cfg') && `CFG ${c.cfg}`, takes('sampler') && c.sampler].filter(Boolean).join(' · ') || 'set by the workflow'} title="Advanced: how the model is run">
          <p className="muted small">These belong to the picture model, as this workflow's own loaders and nodes offer them. The lab sets the model's own when it sets one up: change them only if you know the model wants something else.</p>
          {(takes('clip') || takes('vae')) && (
            <div className="grid-2">
              {takes('clip') && (
                <Field label="Prompt reader (text encoder)" hint="The file this workflow's text encoder loader loads. A model needs the one it was trained with.">
                  <LoaderPick list={opts?.options.clip} value={c.clip} onChange={(clip) => up('comfy', { clip })} />
                </Field>
              )}
              {takes('vae') && (
                <Field label="Decoder (VAE)" hint="The file this workflow's decoder loader loads: it turns the model's work into the finished picture.">
                  <LoaderPick list={opts?.options.vae} value={c.vae} onChange={(vae) => up('comfy', { vae })} />
                </Field>
              )}
            </div>
          )}
          {(takes('steps') || takes('cfg') || takes('sampler') || takes('scheduler')) && (
            <div className="grid-2">
              {takes('steps') && (
                <Field label="Steps" hint="How many passes the model makes. More is slower; past what a model needs, nothing improves.">
                  <Num value={c.steps} min={1} max={100} onChange={(steps) => up('comfy', { steps })} />
                </Field>
              )}
              {takes('cfg') && (
                <Field label="CFG" hint="How strictly the picture follows the description. Too high looks harsh and burnt.">
                  <Num value={c.cfg} step={0.1} min={1} max={15} onChange={(cfg) => up('comfy', { cfg })} />
                </Field>
              )}
              {takes('sampler') && (
                <Field label="Sampler">
                  <Combo list={opts?.options.sampler} value={c.sampler} onChange={(sampler) => up('comfy', { sampler })} />
                </Field>
              )}
              {takes('scheduler') && (
                <Field label="Scheduler">
                  <Combo list={opts?.options.scheduler} value={c.scheduler} onChange={(scheduler) => up('comfy', { scheduler })} />
                </Field>
              )}
            </div>
          )}
          {takes('negative') && (
            <>
              <Field label="Never draw" hint="A negative prompt: what every picture is steered away from.">
                <input className="input" value={c.negative} onChange={(e) => up('comfy', { negative: e.target.value })} />
              </Field>
              <Field label="Never draw in a standard picture" hint={alternates.length ? 'Added for every picture that is not made as an alternate, and for all portraits.' : 'Added for every picture, and for all portraits.'}>
                <textarea className="input" rows={2} value={c.standardNegative} onChange={(e) => up('comfy', { standardNegative: e.target.value })} />
              </Field>
              {alternates.map((a) => (
                <Field key={a.name} label={`Never draw in a picture of ${a.name}`} hint={`Added for every picture made as ${a.name}, in place of the line above.`}>
                  <textarea className="input" rows={2} value={c.alternateNegatives?.[a.name] ?? ''} onChange={(e) => up('comfy', { alternateNegatives: { ...c.alternateNegatives, [a.name]: e.target.value } })} />
                </Field>
              ))}
            </>
          )}
          {notTaken.length > 0 && fixed(notTaken.join(', '), `${notTaken.length === 1 ? 'this workflow sets it' : 'this workflow sets these'} in its own graph, so there is nothing to pick here.`)}
        </Fold>
      )}

      <Sub title="Built on a reference picture" hint="A character's back and side views are drawn from their portrait. That takes a second workflow, one that loads a picture as well as a description." />
      <Field label="Reference workflow" hint="A ComfyUI graph that builds a picture on a reference picture (image-to-image), for the same picture model: it runs with the model, add-ons and settings above. Optional: without one, back and side views cannot be made, and every picture is made from its description alone.">
        <select className="input" value={referenceWorkflow} onChange={(e) => up('comfy', { referenceWorkflow: e.target.value })}>
          <option value="">None</option>
          {referenceWorkflows.map((w) => (
            <option key={w.name} value={w.name}>
              {workflowName(packs, w.name)}
            </option>
          ))}
          {referenceWorkflow && !referenceWorkflows.some((w) => w.name === referenceWorkflow) && <option value={referenceWorkflow}>{referenceWorkflow} (not in the library)</option>}
        </select>
        {!referenceWorkflows.length && <p className="muted small set-fixed">None is set up. Ask {toLab} for one when you want back and side views.</p>}
      </Field>
      <Check
        checked={!!referenceWorkflow && c.useReference}
        disabled={!referenceWorkflow}
        onChange={(useReference) => up('comfy', { useReference })}
        label="Also draw chat pictures from the character's reference picture"
        hint="Off by default: a character stays alike because every picture repeats the exact words of their description. On, the reference picture itself is fed to the reference workflow too. That can hold a face harder, but it tends to copy the reference's pose and style."
      />
    </>
  )
}

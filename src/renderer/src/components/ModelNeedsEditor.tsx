import type { ModelNeeds } from '../../../shared/types'

/** The recorded needs of every file except this one, plus this one's when anything is left in it. */
function withNeeds(list: ModelNeeds[], next: ModelNeeds): ModelNeeds[] {
  const rest = list.filter((n) => n.name !== next.name)
  const has = Object.entries(next).some(([k, v]) => k !== 'name' && v !== undefined && v !== '')
  return has ? [...rest, next] : rest
}

/** A number field that can be empty: empty = nothing recorded, the general setting applies. */
function Num({ value, placeholder, step, min, max, onChange, label }: { value?: number; placeholder: string; step: number; min: number; max: number; onChange: (v?: number) => void; label: string }): React.JSX.Element {
  return (
    <label className="needs-cell">
      <small>{label}</small>
      <input
        className="input"
        type="number"
        step={step}
        min={min}
        max={max}
        aria-label={label}
        placeholder={placeholder}
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value === '' || !Number.isFinite(Number(e.target.value)) ? undefined : Number(e.target.value))}
      />
    </label>
  )
}

/**
 * What one model file needs to work as it was trained (shared/types ModelNeeds). For a diffusion
 * model: the sampler settings it was made for, which then replace the general ones for pictures
 * rendered with it. For a LoRA: the strength and trigger words it is meant to be used with, which are
 * filled in where the LoRA is added. An empty field records nothing.
 */
export default function ModelNeedsEditor({
  name,
  kind,
  list,
  onChange,
  general,
  samplers,
  schedulers
}: {
  name: string
  kind: 'model' | 'lora'
  list: ModelNeeds[]
  onChange: (next: ModelNeeds[]) => void
  /** The general sampler settings: what applies where nothing is recorded (shown in the empty fields). */
  general?: { steps: number; cfg: number; sampler: string; scheduler: string }
  samplers?: string[]
  schedulers?: string[]
}): React.JSX.Element {
  const needs: ModelNeeds = list.find((n) => n.name === name) ?? { name }
  const set = (patch: Partial<ModelNeeds>): void => onChange(withNeeds(list, { ...needs, ...patch }))
  const choice = (key: 'sampler' | 'scheduler', options: string[] | undefined, fallback: string | undefined): React.JSX.Element => (
    <label className="needs-cell">
      <small>{key === 'sampler' ? 'Sampler' : 'Scheduler'}</small>
      {choiceInput(key, options, fallback)}
    </label>
  )
  const choiceInput = (key: 'sampler' | 'scheduler', options: string[] | undefined, fallback: string | undefined): React.JSX.Element =>
    options?.length ? (
      <select className="input" aria-label={key} title={key === 'sampler' ? 'Sampler' : 'Scheduler'} value={needs[key] ?? ''} onChange={(e) => set({ [key]: e.target.value || undefined })}>
        <option value="">{fallback ? `General (${fallback})` : 'General'}</option>
        {needs[key] && !options.includes(needs[key]!) && <option value={needs[key]}>{needs[key]} (not found)</option>}
        {options.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
    ) : (
      <input className="input mono" aria-label={key} placeholder={fallback ? `General (${fallback})` : key} value={needs[key] ?? ''} onChange={(e) => set({ [key]: e.target.value.trim() || undefined })} />
    )
  return (
    <div className="needs-row">
      {kind === 'model' ? (
        <>
          <Num label="Steps" value={needs.steps} placeholder={general ? `Steps (${general.steps})` : 'Steps'} step={1} min={1} max={150} onChange={(v) => set({ steps: v })} />
          <Num label="CFG" value={needs.cfg} placeholder={general ? `CFG (${general.cfg})` : 'CFG'} step={0.1} min={0} max={30} onChange={(v) => set({ cfg: v })} />
          {choice('sampler', samplers, general?.sampler)}
          {choice('scheduler', schedulers, general?.scheduler)}
        </>
      ) : (
        <>
          <span className="needs-name mono" title={name}>
            {name.replace(/\.safetensors$/, '')}
          </span>
          <Num label="Strength" value={needs.strength} placeholder="Strength" step={0.05} min={-4} max={4} onChange={(v) => set({ strength: v })} />
          <label className="needs-cell">
            <small>Trigger words</small>
            <input className="input" aria-label="Trigger words" placeholder="none recorded" value={needs.trigger ?? ''} onChange={(e) => set({ trigger: e.target.value || undefined })} />
          </label>
        </>
      )}
      <input className="input needs-note" aria-label="Note" placeholder="Note (anything else it needs)" value={needs.note ?? ''} onChange={(e) => set({ note: e.target.value || undefined })} />
    </div>
  )
}

/** What is recorded for a file, in a line: "8 steps · CFG 1 · euler" / "strength 0.8 · trigger: xyz". Empty when nothing is. */
export function needsLine(n: ModelNeeds | undefined): string {
  if (!n) return ''
  return [
    n.steps !== undefined ? `${n.steps} steps` : '',
    n.cfg !== undefined ? `CFG ${n.cfg}` : '',
    n.sampler ?? '',
    n.scheduler ?? '',
    n.strength !== undefined ? `strength ${n.strength}` : '',
    n.trigger ? `trigger: ${n.trigger}` : '',
    n.note ?? ''
  ]
    .filter(Boolean)
    .join(' · ')
}

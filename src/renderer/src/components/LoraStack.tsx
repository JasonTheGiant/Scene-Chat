import { Plus, X } from 'lucide-react'
import { modelNeedsOf, type LoraUse, type ModelNeeds } from '../../../shared/types'

/**
 * An ordered list of LoRAs with strengths. options: what ComfyUI has; exclude: a LoRA that is not a
 * choice here. needs: what is recorded for single LoRAs: one that is added or picked
 * comes in at the strength it is meant for.
 */
export default function LoraStack({
  value,
  options,
  exclude,
  needs,
  onChange
}: {
  value: LoraUse[]
  options: string[]
  exclude?: string
  needs?: ModelNeeds[]
  onChange: (next: LoraUse[]) => void
}): React.JSX.Element {
  const free = options.filter((o) => o !== exclude)
  const set = (i: number, patch: Partial<LoraUse>): void => onChange(value.map((l, j) => (j === i ? { ...l, ...patch } : l)))
  const strengthOf = (name: string): number => modelNeedsOf(needs, name)?.strength ?? 1
  return (
    <div className="lora-stack">
      {value.map((l, i) => (
        <div key={i} className="lora-row">
          <select className="input" value={l.name} onChange={(e) => set(i, { name: e.target.value, strength: modelNeedsOf(needs, e.target.value)?.strength ?? l.strength })}>
            {!free.includes(l.name) && <option value={l.name}>{l.name} (not found)</option>}
            {free.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </select>
          <input
            className="input lora-strength"
            type="number"
            step={0.05}
            min={-4}
            max={4}
            title="Strength"
            aria-label="Strength"
            value={l.strength}
            onChange={(e) => set(i, { strength: Number(e.target.value) })}
          />
          <button type="button" className="icon-btn ghost" title="Remove" aria-label="Remove" onClick={() => onChange(value.filter((_, j) => j !== i))}>
            <X size={14} />
          </button>
        </div>
      ))}
      <button
        type="button"
        className="btn small"
        disabled={!free.length}
        onClick={() => {
          const name = free.find((o) => !value.some((l) => l.name === o)) ?? free[0]
          onChange([...value, { name, strength: strengthOf(name) }])
        }}
      >
        <Plus size={13} /> Add a LoRA
      </button>
      {!free.length && <em className="hint">ComfyUI lists no LoRAs to choose from.</em>}
    </div>
  )
}

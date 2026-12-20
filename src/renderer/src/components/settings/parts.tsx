import { useState } from 'react'
import { Check as CheckIcon, ChevronRight, KeyRound } from 'lucide-react'
import type { ComfyModelLists, ElevenModel, LocalServerInfo, ORModel, Settings, SoundWorkflowInfo, VideoWorkflowInfo } from '../../../../shared/types'
import type { LabConfig, LabSetup } from '../../../../shared/lab'
import { useStore } from '../../store'

/**
 * Settings is one form over several sections (SettingsDialog.tsx holds it and saves it; the sections
 * are in this folder). What the sections share is here: the form they are handed, and the few
 * building blocks every section is made of, so that a setting looks and reads the same everywhere:
 * its name, one line under it on what it does, and the control.
 */

export const SECTIONS = ['persona', 'writing', 'models', 'private', 'images', 'video', 'voice', 'presets', 'lab', 'connections', 'devices', 'notify', 'help'] as const
export type SectionId = (typeof SECTIONS)[number]
export const isSection = (v: string | undefined): v is SectionId => !!v && (SECTIONS as readonly string[]).includes(v)

/** How the lab's part of the form says who looks at its pictures. */
export type VisionMode = 'same' | 'local' | 'other'

/** The lab's own settings (they are kept by the lab, not in Settings): loaded when the dialog opens, saved with it. */
export interface LabForm {
  /** As the server has it; undefined until it has answered. */
  setup?: LabSetup
  config?: LabConfig
  brief: string
  /** undefined = leave the stored token alone; '' = remove it. */
  token?: string
  vision: VisionMode
  /** Something here was changed, so Save has to save it. */
  dirty: boolean
  up: (patch: Partial<LabConfig>) => void
  setBrief: (text: string) => void
  setToken: (token: string | undefined) => void
  setVision: (mode: VisionMode) => void
  setSetup: (setup: LabSetup) => void
}

export interface SettingsForm {
  s: Settings
  setS: React.Dispatch<React.SetStateAction<Settings>>
  /** Changes some fields of one group of the settings. */
  up: <K extends keyof Settings>(k: K, patch: Partial<Settings[K]>) => void
  /** Every text model there is to pick: the local server's (as the address in the form has them) and OpenRouter's. */
  pickable: ORModel[]
  /** What ComfyUI has installed; undefined while it is not running. */
  comfyLists?: ComfyModelLists
  loadComfy: () => void
  videoWorkflows: VideoWorkflowInfo[]
  soundWorkflows: SoundWorkflowInfo[]
  elModels: ElevenModel[]
  /** The local model server at the address in the form: what answered there (null: nothing did), and how to ask. */
  local: { info: LocalServerInfo | null | undefined; busy: boolean; ask: (url: string) => void; find: () => Promise<void>; forget: () => void }
  lab: LabForm
  /** Shows another section. */
  go: (section: SectionId) => void
}

// ---------------------------------------------------------------- building blocks

/** One setting: its name, a line on what it does, and its control. `block` for a control that is more than one input. */
export function Field({ label, hint, block, children }: { label: React.ReactNode; hint?: React.ReactNode; block?: boolean; children: React.ReactNode }): React.JSX.Element {
  const Tag = block ? 'div' : 'label'
  return (
    <Tag className="field">
      <span>{label}</span>
      {hint && <em className="hint">{hint}</em>}
      {children}
    </Tag>
  )
}

/** A switch: what it turns on, and a line on what that means. */
export function Check({ checked, onChange, label, hint, disabled }: { checked: boolean; onChange: (on: boolean) => void; label: React.ReactNode; hint?: React.ReactNode; disabled?: boolean }): React.JSX.Element {
  return (
    <label className="check top">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>
        <b>{label}</b>
        {hint && <em className="hint">{hint}</em>}
      </span>
    </label>
  )
}

/** A heading inside a section. */
export function Sub({ title, hint }: { title: string; hint?: React.ReactNode }): React.JSX.Element {
  return (
    <div className="set-sub">
      <h4>{title}</h4>
      {hint && <p className="muted small">{hint}</p>}
    </div>
  )
}

/**
 * Settings most people never touch: folded away under a line that says what is inside. `summary`
 * says where it stands while it is closed.
 */
export function Fold({ title = 'Advanced', summary, open, id, children }: { title?: string; summary?: React.ReactNode; open?: boolean; id?: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <details className="fold" open={open} id={id}>
      <summary>
        <ChevronRight size={15} className="fold-arrow" />
        <span className="fold-title">{title}</span>
        {summary && <span className="fold-summary">{summary}</span>}
      </summary>
      <div className="fold-body">{children}</div>
    </details>
  )
}

/** A pick from what is installed; a plain text box while the list is not known (ComfyUI is not running). */
export function Combo({ list, value, onChange }: { list: string[] | undefined; value: string; onChange: (v: string) => void }): React.JSX.Element {
  return list && list.length ? (
    <select className="input" value={value} onChange={(e) => onChange(e.target.value)}>
      {!list.includes(value) && <option value={value}>{value} (not found)</option>}
      {list.map((x) => (
        <option key={x} value={x}>
          {x}
        </option>
      ))}
    </select>
  ) : (
    <input className="input mono" value={value} onChange={(e) => onChange(e.target.value)} />
  )
}

/** A number box. */
export function Num({ value, onChange, min, max, step }: { value: number; onChange: (v: number) => void; min?: number; max?: number; step?: number }): React.JSX.Element {
  return <input className="input" type="number" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
}

/** An API key: saved by itself, at once (it is kept encrypted on the desktop and never sent back to a page). */
export function KeyInput({ name, label, help }: { name: 'openrouter' | 'eleven' | 'local'; label: string; help: string }): React.JSX.Element {
  const { keys, set, run, toast } = useStore()
  const [value, setValue] = useState('')
  const has = keys?.[name]
  return (
    <div className="field">
      <span>
        {label}{' '}
        {has && (
          <em className="ok">
            <CheckIcon size={12} /> saved{keys?.encrypted ? ' (encrypted)' : ''}
          </em>
        )}
      </span>
      <div className="row gap-sm">
        <input className="input" type="password" placeholder={has ? '•••••••• (enter a new key to replace it)' : help} value={value} onChange={(e) => setValue(e.target.value)} />
        <button
          className="btn"
          disabled={!value.trim()}
          onClick={async () => {
            const k = await run(window.api.keys.set(name, value))
            if (k) {
              set({ keys: k })
              setValue('')
              toast(`${label} saved`, 'info')
            }
          }}
        >
          <KeyRound size={15} /> Save
        </button>
        {has && (
          <button
            className="btn ghost"
            onClick={async () => {
              const k = await run(window.api.keys.set(name, ''))
              if (k) set({ keys: k })
            }}
          >
            Clear
          </button>
        )}
      </div>
    </div>
  )
}

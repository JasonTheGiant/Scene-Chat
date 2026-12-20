import type { Alternate } from '../../../shared/alternates'

/**
 * Which way a picture is made: the standard path, or one of the owner's alternates. Nothing while
 * there are none; a check box for one (what the pages offer); a list for more.
 */
export default function AlternatePick({ alternates, value, onChange }: { alternates: Alternate[]; value: string; onChange: (name: string) => void }): React.JSX.Element | null {
  if (!alternates.length) return null
  const title = 'How this picture is made: as the alternate, with its own negative, caption wording and video profile, or the standard way (Rules → Alternate).'
  if (alternates.length === 1) {
    const only = alternates[0]
    return (
      <label className="check small" title={title}>
        <input type="checkbox" checked={value === only.name} onChange={(e) => onChange(e.target.checked ? only.name : '')} />
        Make as {only.name}
      </label>
    )
  }
  return (
    <select className="input small" title={title} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">Standard</option>
      {alternates.map((a) => (
        <option key={a.name} value={a.name}>
          {a.name}
        </option>
      ))}
    </select>
  )
}

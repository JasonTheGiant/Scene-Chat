import type { Character } from '../../../shared/types'
import { avatarUrl } from '../lib'

export default function Avatar({ char, size = 40, name, src }: { char?: Character; size?: number; name?: string; src?: string }): React.JSX.Element {
  const url = src ?? (char ? avatarUrl(char.id, char.avatar) : undefined)
  const label = (char?.name ?? name ?? '?').trim()
  const style = { width: size, height: size, fontSize: size * 0.42 }
  if (url) return <img className="avatar" src={url} style={style} alt="" draggable={false} />
  return (
    <div className="avatar avatar-fallback" style={style}>
      {label.slice(0, 1).toUpperCase() || '?'}
    </div>
  )
}

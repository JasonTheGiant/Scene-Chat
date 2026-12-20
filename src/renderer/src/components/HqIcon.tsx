import { Video } from 'lucide-react'

/**
 * The camera with "HQ" on it: a video in high quality, which is so many times as long as a standard
 * one (Settings → Video, "High quality"). Shown wherever a video can be asked for, beside the plain
 * camera, unless high quality is off.
 */
export default function HqIcon({ size = 15 }: { size?: number }): React.JSX.Element {
  return (
    <span className="hq-icon">
      <Video size={size} />
      <b>HQ</b>
    </span>
  )
}

import { Eye, EyeOff } from 'lucide-react'
import type { Rating } from '../../../shared/screen'
import { useStore } from '../store'

/**
 * The private switch, one for the whole device: in the lab's header and in a chat's, the same switch.
 * Off (hidePrivate) blanks out every picture and video that is not tagged public: in the lab what the
 * orchestrator or the owner tagged, in a chat what the screen rated (shared/screen.ts). Nothing with no
 * tag yet is shown either, so switching it off never leaves one on screen. Nothing else changes: no
 * model is told, nothing is rendered differently.
 */
export const useHidePrivate = (): boolean => useStore((s) => s.ui.hidePrivate)

/** Whether a chat's picture or video is blanked out on this device: not tagged public while private content is hidden. */
export const veiled = (media: { rating?: Rating } | undefined, hidePrivate: boolean): boolean => hidePrivate && !!media && media.rating !== 'public'

export default function PrivateSwitch(): React.JSX.Element {
  const hidePrivate = useHidePrivate()
  const setUi = useStore((s) => s.setUi)
  const set = useStore((s) => s.set)
  return (
    <button
      className={`lab-private-switch ${hidePrivate ? 'off' : 'on'}`}
      role="switch"
      aria-checked={!hidePrivate}
      aria-label="Private"
      title={
        hidePrivate
          ? 'Private content is hidden on this device, in the lab and in chats: every picture and video that is not tagged public is blanked out, also the ones with no tag yet. Click to show them.'
          : 'Private content is shown. Click to blank out every picture and video that is not tagged public, in the lab and in chats, on this device. Nothing else changes: no model is told.'
      }
      onClick={() => {
        // a picture open full size goes with the rest
        if (!hidePrivate) set({ lightbox: undefined, lightboxSet: undefined })
        setUi({ hidePrivate: !hidePrivate })
      }}
    >
      {hidePrivate ? <EyeOff size={14} /> : <Eye size={14} />}
      <span>Private</span>
    </button>
  )
}

/**
 * What stands in a chat for a picture or a video that is blanked out: grey stripes at its shape, and
 * no word on it (the owner's choice: the screen should not say what it is; why it is blanked is in the tooltip). small: a thumbnail.
 */
export function MediaBlank({ rating, width, height, small, className = '' }: { rating?: Rating; width?: number; height?: number; small?: boolean; className?: string }): React.JSX.Element {
  const what = rating ? 'Rated private' : 'Not rated yet'
  return (
    <span
      className={`media-blank ${small ? 'small' : ''} ${className}`}
      style={width && height ? { aspectRatio: `${width} / ${height}` } : undefined}
      title={`${what}: blanked out while private content is hidden on this device`}
    >
      <EyeOff size={small ? 13 : 20} />
    </span>
  )
}

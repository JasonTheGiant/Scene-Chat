import { useCallback, useEffect, useState } from 'react'
import { Eye, EyeOff } from 'lucide-react'
import type { LabImage, LabItem, LabTrialCard, LabTrialTile, LabVerdict } from '../../../shared/lab'
import { AuthRequired, onReconnect } from '../api'
import { errorText } from '../lib'
import { useStore } from '../store'
import { Tile } from './LabTile'

type ToolItem = Extract<LabItem, { kind: 'tool' }>

/**
 * The row of a single shot that made one thing (chat_replay, render, chat_video, chat_recaption, ...):
 * a trial of one (docs/trial-tool.md, slice 5), shown with the trial's own tile and details pane
 * (LabTile.tsx): the picture, video, sound or text, the verdicts, and under Details the time in
 * sections, the memory and the text models' jobs. One tile, not a grid. A row whose card cannot be
 * read shows what it showed before (children).
 */
export default function LabShot({
  sessionId,
  item,
  images,
  onPick,
  onHide,
  children
}: {
  sessionId: string
  item: ToolItem
  images: Record<string, LabImage>
  onPick: (id: string) => void
  onHide: (id: string, hidden: boolean) => void
  children: React.ReactNode
}): React.JSX.Element {
  const { toast } = useStore()
  const [card, setCard] = useState<LabTrialCard | null>()
  // what the tile shows of its media (verdict, tag, blanking, finished) is the session's: the card is asked for again when it changes
  const media = (item.images ?? []).map((id) => images[id]).filter(Boolean)
  const mediaKey = JSON.stringify(media.map((m) => [m.id, m.review?.verdict, m.review?.note, m.rating, m.hidden, m.state]))

  useEffect(() => {
    let gone = false
    const read = (first: boolean): void =>
      void window.api.lab
        .shotCard(sessionId, item.id)
        .then((c) => !gone && (first || c) && setCard(c))
        .catch(() => !gone && first && setCard(null))
    read(true)
    // events were missed (the phone put the page to sleep): the card as it is now
    const offMissed = onReconnect(() => read(false))
    return () => {
      gone = true
      offMissed()
    }
  }, [sessionId, item.id, mediaKey])

  const tile: LabTrialTile | undefined = card?.variants[0]?.tiles[0]
  const judge = useCallback(
    async (t: LabTrialTile, verdict: LabVerdict | undefined): Promise<void> => {
      if (!t.image) return
      try {
        await window.api.lab.review(sessionId, t.image, { verdict, note: t.media?.review?.note ?? '' })
      } catch (e) {
        if (!(e instanceof AuthRequired)) toast(errorText(e))
      }
    },
    [sessionId, toast]
  )

  if (card === null || (card && !tile)) return <>{children}</>
  if (!card || !tile) return <div className="shot-card loading">{children}</div>
  const changes = card.variants[0].changes.map((c) => c.said).join(' · ')
  const image = tile.image ? images[tile.image] : undefined
  return (
    <div className={`shot-card ${card.shows}`}>
      <Tile card={card} tile={tile} place={1} veiled={false} onJudge={(t, v) => void judge(t, v)} onPick={onPick} onOpen={tile.image ? () => onPick(tile.image!) : undefined} name={changes || card.base || item.name} />
      {image && (
        <button
          className={`lab-eye shot-eye ${image.hidden ? 'on' : ''}`}
          title={image.hidden ? 'Show this image again' : 'Hide this image, whatever its tag: blanked out on your screen only. The lab still sees it.'}
          aria-label={image.hidden ? 'Show this image' : 'Hide this image'}
          onClick={() => onHide(image.id, !image.hidden)}
        >
          {image.hidden ? <EyeOff size={15} /> : <Eye size={15} />}
        </button>
      )}
    </div>
  )
}

import { Fragment, memo, useEffect, useRef } from 'react'
import { Check, EyeOff, ImageOff, Loader2, PenLine, Shuffle, Star, ThumbsUp, Volume2, X } from 'lucide-react'
import VideoPlayer from './VideoPlayer'
import { MEDIA_ID, type LabImage, type LabVerdict } from '../../../shared/lab'
import { media } from '../lib'
import { useHidePrivate } from './PrivateSwitch'
import { parseInline, parseMarkdown, type Block, type Inline } from '../markdown'

export const labImageUrl = (sessionId: string, image: LabImage): string => media('lab', sessionId, image.file)

/** A session entry made by a video graph: kept, numbered and reviewed like an image, and shown as a player. */
export const isLabVideo = (image: LabImage | undefined): boolean => !!image && /\.(mp4|m4v|mov|webm)$/i.test(image.file)

/** A session entry that is a sound (a voice workflow's speech, what a sound graph saved): kept, numbered and reviewed like an image, and shown as a player. */
export const isLabAudio = (image: LabImage | undefined): boolean => !!image && /[.](mp3|flac|opus|ogg|wav)$/i.test(image.file)

/**
 * The picture of a session entry, or its video, or its sound. As a tile a video stands still on its
 * first frame and a sound is a speaker; with player a video plays (in a loop, without sound until
 * the owner turns it on) and a sound has its controls.
 */
export function LabMedia({ sessionId, image, player, onOpen }: { sessionId: string; image: LabImage; player?: boolean; onOpen?: () => void }): React.JSX.Element {
  const url = labImageUrl(sessionId, image)
  if (isLabAudio(image))
    return player ? (
      <div className="lab-sound player">
        <Volume2 size={30} />
        <audio key={url} src={url} controls preload="metadata" />
      </div>
    ) : (
      <span className="lab-sound" title="A sound: open it to listen">
        <Volume2 size={15} />
      </span>
    )
  if (!isLabVideo(image)) return <img src={url} alt="" loading="lazy" title={onOpen ? 'Full size' : undefined} onClick={onOpen} />
  return player ? <LabPlayer key={url} url={url} /> : <video src={`${url}#t=0.1`} muted playsInline preload="metadata" />
}

/**
 * A session video in the review pane. It starts by itself, and with its sound when the browser
 * allows that (the owner opened it with a click): a video with a spoken line that starts muted
 * looks like the silent one beside it. Refused, it starts muted, as before.
 */
function LabPlayer({ url }: { url: string }): React.JSX.Element {
  const ref = useRef<HTMLVideoElement | null>(null)
  useEffect(() => {
    const v = ref.current
    if (!v) return
    v.muted = false
    void v.play().catch(() => {
      v.muted = true
      void v.play().catch(() => undefined)
    })
  }, [url])
  return <VideoPlayer videoRef={ref} src={url} />
}

/** The owner's scale, best first. What each step means is in LAB_VERDICT_MEANING, which the orchestrator reads too. */
export const VERDICTS: { id: LabVerdict; label: string; Icon: typeof Star }[] = [
  { id: 'success', label: 'Success', Icon: Star },
  { id: 'good', label: 'Good', Icon: ThumbsUp },
  { id: 'acceptable', label: 'Acceptable', Icon: Check },
  { id: 'off-target', label: 'Off target', Icon: Shuffle },
  { id: 'failure', label: 'Failure', Icon: X }
]

/** The mark a reviewed image carries wherever it is shown. */
export function VerdictMark({ image, size = 12 }: { image?: LabImage; size?: number }): React.JSX.Element | null {
  const review = image?.review
  if (!review) return null
  const v = VERDICTS.find((x) => x.id === review.verdict)
  const Icon = v?.Icon ?? PenLine
  return (
    <i className={`lab-mark ${review.verdict ?? 'noted'}`} title={`Your review: ${v?.label ?? 'note only'}${review.note ? ` · ${review.note}` : ''}`}>
      <Icon size={size} />
    </i>
  )
}

/** The private switch as it stands on this device (PrivateSwitch.tsx): on means pictures and videos that are not tagged public are blanked out. */
export { useHidePrivate }

/**
 * Why a picture is not shown on this screen.
 * hidden: the owner put this one away, whatever it shows. Blanked out in dark red, switch or no switch.
 * private: it is not tagged public and private content is hidden on this device. Blanked out in grey. A picture
 * nobody has tagged goes with these, so that hiding private content never leaves one on screen.
 * A sound has no tag and nothing to see, and a render that ended without a picture has nothing to blank.
 */
export type Veil = 'hidden' | 'private'
export const veilOf = (image: LabImage | undefined, hidePrivate: boolean): Veil | undefined =>
  !image ? undefined : image.hidden ? 'hidden' : hidePrivate && image.rating !== 'public' && image.state !== 'unfinished' && !isLabAudio(image) ? 'private' : undefined

/** Whether there is a picture to show for this image on this screen: finished, and not blanked out. */
export const showable = (image: LabImage | undefined, hidePrivate: boolean): boolean => !!image && !image.state && !veilOf(image, hidePrivate)

/**
 * What stands in for a picture that is not shown: put away by the owner (dark red), not tagged public
 * while private content is hidden (grey), still rendering, or never finished. square: a fixed tile, not
 * the picture's shape. labelled: it says in a word which of these it is, except for what the private switch blanks out, which has no word on it (the owner's choice: the screen should not say what it is).
 */
export function Blank({ image, size = 18, square, labelled }: { image: LabImage; size?: number; square?: boolean; labelled?: boolean }): React.JSX.Element {
  const veil = veilOf(image, useHidePrivate())
  const [Icon, what, word] =
    veil === 'hidden'
      ? [EyeOff, 'hidden on your screen', 'Hidden']
      : veil === 'private'
        ? [EyeOff, image.rating ? 'tagged private, and private content is hidden on this device' : 'not tagged yet, so it is blanked out with the private ones while private content is hidden', undefined]
        : image.state === 'rendering'
          ? [Loader2, 'still rendering', undefined]
          : [ImageOff, 'its render ended without a picture', 'Not finished']
  return (
    <span className={`lab-blank ${veil ?? image.state ?? ''}`} style={square ? undefined : { aspectRatio: `${image.width ?? 3} / ${image.height ?? 4}` }} title={`${image.id}: ${what}`}>
      <Icon size={size} className={!veil && image.state === 'rendering' ? 'spin' : undefined} />
      {labelled && word && <small>{word}</small>}
    </span>
  )
}

/** The tag a picture or a video carries, on its tile: public, private, or that it has none yet. A sound has no tag. */
export function RatingTag({ image }: { image: LabImage }): React.JSX.Element | null {
  if (isLabAudio(image) || image.state === 'unfinished') return null
  const r = image.rating
  const title = r
    ? `Tagged ${r}${image.ratedBy === 'owner' ? ' by you' : ''}. The review pane changes it.`
    : 'No tag yet: blanked out with the private ones while private content is hidden. The review pane sets one.'
  return (
    <span className={`lab-rating ${r ?? 'none'}`} title={title}>
      {/* short enough to stand beside the image number on a narrow tile */}
      {r ? r[0].toUpperCase() + r.slice(1) : 'tag?'}
    </span>
  )
}

interface Ctx {
  sessionId: string
  images: Record<string, LabImage>
  /** Opens the image in the review pane. */
  onPick: (id: string) => void
}

/** An image id in running text: the picture itself, small, opening full size. */
export function ImageChip({ id, ctx }: { id: string; ctx: Ctx }): React.JSX.Element {
  const hidePrivate = useHidePrivate()
  const image = ctx.images[id]
  if (!image) return <code>{id}</code>
  return (
    <button className="lab-chip" title={`${id}${image.label ? ` · ${image.label}` : ''}`} onClick={() => ctx.onPick(id)}>
      {showable(image, hidePrivate) ? <LabMedia sessionId={ctx.sessionId} image={image} /> : <Blank image={image} size={11} square />}
      <span>{id}</span>
      <VerdictMark image={image} size={11} />
    </button>
  )
}

/** A picture's id, a video's or a sound's, or a line end. */
const IMAGE_ID = /(\b(?:img|vid|aud)-\d{3}\b|\n)/

/** Running text: emphasis, code and links as parsed, image ids as the pictures they name, line ends kept. */
function inline(nodes: Inline[], key: string, ctx: Ctx): React.ReactNode[] {
  return nodes.flatMap((node, i): React.ReactNode[] => {
    const k = `${key}.${i}`
    switch (node.kind) {
      case 'text':
        return node.text.split(IMAGE_ID).map((part, j) => {
          if (!part) return null
          if (part === '\n') return <br key={`${k}.${j}`} />
          return MEDIA_ID.test(part) ? <ImageChip key={`${k}.${j}`} id={part} ctx={ctx} /> : <Fragment key={`${k}.${j}`}>{part}</Fragment>
        })
      case 'code':
        return [MEDIA_ID.test(node.text) ? <ImageChip key={k} id={node.text} ctx={ctx} /> : <code key={k}>{node.text}</code>]
      case 'strong':
        return [<strong key={k}>{inline(node.children, k, ctx)}</strong>]
      case 'em':
        return [<em key={k}>{inline(node.children, k, ctx)}</em>]
      case 'del':
        return [<del key={k}>{inline(node.children, k, ctx)}</del>]
      case 'link':
        return [
          <a key={k} href={node.href} target="_blank" rel="noopener noreferrer">
            {inline(node.children, k, ctx)}
          </a>
        ]
    }
  })
}

const text = (source: string, key: string, ctx: Ctx): React.ReactNode[] => inline(parseInline(source), key, ctx)

function blocks(list: Block[], key: string, ctx: Ctx): React.ReactNode[] {
  return list.map((b, i) => {
    const k = `${key}-${i}`
    switch (b.kind) {
      case 'p':
        return <p key={k}>{text(b.text, k, ctx)}</p>
      case 'h': {
        // a reply is not a document: its biggest heading is a modest one
        const Tag = b.level <= 2 ? 'h3' : b.level === 3 ? 'h4' : 'h5'
        return <Tag key={k}>{text(b.text, k, ctx)}</Tag>
      }
      case 'code':
        return (
          <pre key={k} data-lang={b.lang || undefined}>
            {b.text}
          </pre>
        )
      case 'hr':
        return <hr key={k} />
      case 'quote':
        return <blockquote key={k}>{blocks(b.blocks, k, ctx)}</blockquote>
      case 'list': {
        const items = b.items.map((item, j) => {
          // an item that opens with a paragraph shows it as its own line, not as a paragraph inside it
          const [first, ...rest] = item.blocks
          const lead = first?.kind === 'p' ? text(first.text, `${k}-${j}`, ctx) : null
          return (
            <li key={j} className={item.task === undefined ? undefined : 'task'}>
              {item.task !== undefined && <input type="checkbox" checked={item.task} readOnly tabIndex={-1} />}
              {lead}
              {blocks(lead ? rest : item.blocks, `${k}-${j}`, ctx)}
            </li>
          )
        })
        return b.ordered ? (
          <ol key={k} start={b.start}>
            {items}
          </ol>
        ) : (
          <ul key={k}>{items}</ul>
        )
      }
      case 'table':
        return (
          // wider than the column on a phone: the table scrolls sideways, the page does not
          <div key={k} className="lab-table">
            <table>
              <thead>
                <tr>
                  {b.head.map((cell, c) => (
                    <th key={c} style={{ textAlign: b.align[c] }}>
                      {text(cell, `${k}-h${c}`, ctx)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {b.rows.map((row, r) => (
                  <tr key={r}>
                    {row.map((cell, c) => (
                      <td key={c} style={{ textAlign: b.align[c] }}>
                        {text(cell, `${k}-${r}-${c}`, ctx)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
    }
  })
}

/**
 * What the orchestrator writes, as markdown: headings, paragraphs, nested and numbered lists,
 * checkboxes, tables, quotes, code blocks, rules, bold, italic, struck-through text, code and links
 * (see ../markdown.ts). Image ids are shown as the pictures they name, wherever they stand: in a
 * sentence, a list or a table cell.
 */
export default memo(function LabText({ text: source, sessionId, images, onPick }: { text: string } & Ctx): React.JSX.Element {
  const ctx: Ctx = { sessionId, images, onPick }
  return <div className="lab-text">{blocks(parseMarkdown(source), 'b', ctx)}</div>
})

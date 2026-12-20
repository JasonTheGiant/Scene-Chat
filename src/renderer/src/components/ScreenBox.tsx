import { useEffect, useState } from 'react'
import { ShieldCheck } from 'lucide-react'
import { type HideFrom, type RatedBy, type Rating, type ScreenSaid } from '../../../shared/screen'
import { useStore } from '../store'

/**
 * The owner's side of the screen (shared/screen.ts): the tag a picture or a video carries, with the
 * owner's own tag over it, and the two switches that hide a character or a chat from moderated
 * readers. Used by the scene panel and the character editor. Nothing of this is shown in the
 * conversation itself.
 */

const BY: Record<RatedBy, string> = {
  words: 'it holds one of your terms',
  model: 'rated by the checking model',
  direction: 'it was made as an alternate you marked private',
  picture: 'its picture is tagged private',
  frames: 'rated by six of its frames',
  owner: 'your own tag',
  everything: 'you count nothing as private',
  style: 'it was made in a style you marked private'
}

/**
 * One line: what a picture or a video is tagged, why, and the owner's own tag for it.
 * chance: the checking model's highest yes to your questions (0 to 1), when it is known.
 */
export function RatingRow({ label, rating, ratedBy, chance, onTag }: { label: string; rating?: Rating; ratedBy?: RatedBy; chance?: number; onTag: (rating: Rating | null) => void }): React.JSX.Element {
  const sure = ratedBy === 'model' && typeof chance === 'number' ? ', whose highest yes to your questions was ' + (chance < 0.01 ? 'under 1' : Math.round(chance * 100)) + '%' : ''
  const why = rating ? BY[ratedBy ?? 'model'] + sure : 'withheld until it is rated'
  return (
    <div className="screen-row">
      <span className="screen-what">
        {label}
        <span className="muted small screen-by">{why}</span>
      </span>
      <span className={`screen-tag ${rating ?? 'unrated'}`} title={rating ? why : 'Nothing has rated it yet. Until then moderated readers are not handed it.'}>
        {rating === 'public' ? 'Public' : rating === 'private' ? 'Private' : 'not rated'}
      </span>
      <select
        className="input small screen-pick"
        aria-label={`Your own tag for the ${label.toLowerCase()}`}
        title="Your own tag stands over the automatic one"
        value={ratedBy === 'owner' ? rating : ''}
        onChange={(e) => onTag(e.target.value === 'public' || e.target.value === 'private' ? e.target.value : null)}
      >
        <option value="">Automatic</option>
        <option value="public">Set by you: Public</option>
        <option value="private">Set by you: Private</option>
      </select>
    </div>
  )
}

const percent = (p: number | null | undefined): string => (p === null ? 'declined to answer' : p === undefined ? '' : p < 0.01 ? 'under 1%' : Math.round(p * 100) + '%')

/**
 * What the checking model answered about the turn in view or about a character, opened by the owner:
 * each picture and video with the answer to every question about it, and the texts that are over the
 * limit (the five surest). It quotes the owner's own texts, and is shown to nobody else.
 * watch: changes when a tag in view does, so that an open box is read again.
 */
export function ScreenSaidBox({ of, watch }: { of: { chatId: string; swipeId: string } | { characterId: string }; watch: string }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [said, setSaid] = useState<ScreenSaid | undefined>()
  const [failed, setFailed] = useState('')
  useEffect(() => {
    if (!open) return
    let current = true
    let tries = 0
    let timer: number | undefined
    setFailed('')
    const load = (): void => {
      window.api.screen
        .said(of)
        .then((s) => {
          if (!current) return
          setSaid(s)
          // what was not rated has been asked for: look again in a moment
          if ((s.textsUnrated || s.files.some((f) => !f.rating)) && tries++ < 3) timer = window.setTimeout(load, 4000)
        })
        .catch((e) => current && setFailed(e instanceof Error ? e.message : String(e)))
    }
    load()
    return () => {
      current = false
      window.clearTimeout(timer)
    }
    // what it is about is named by watch
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, watch])
  const over = (p: number | null | undefined): boolean => p === null || (typeof p === 'number' && !!said && p >= said.limit)
  return (
    <details className="screen-said" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>What the checking model said</summary>
      {failed && <p className="muted small">{failed}</p>}
      {open && said && (
        <>
          <p className="muted small">Anything at {Math.round(said.limit * 100)}% or more is tagged private.</p>
          {said.files.map((f) => (
            <div className="said-part" key={f.label}>
              <b>{f.label}</b>
              {!f.rating ? (
                <span className="muted small">not rated yet</span>
              ) : f.ratedBy !== 'model' && f.ratedBy !== 'frames' ? (
                <span className="muted small">{BY[f.ratedBy ?? 'model']}: the checking model's answers do not count here</span>
              ) : f.answers ? (
                <ul>
                  {f.answers.slice(0, 5).map((a) => (
                    <li key={a.key} className={over(a.p) ? 'over' : ''}>
                      <span>{a.ask ?? a.key}</span>
                      <span>{percent(a.p)}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <span className="muted small">{f.p !== undefined ? 'Highest answer ' + percent(f.p) + '. ' : ''}The single answers were not kept when this was rated. To have it asked anew, give it your own tag and then set it back to Automatic.</span>
              )}
            </div>
          ))}
          <div className="said-part">
            <b>Texts</b>
            <span className="muted small">
              {said.textsOver} over the limit, {said.textsSafe} safe
              {said.textsUnrated ? ', ' + said.textsUnrated + ' being rated now' : ''}
              {said.textsOver > said.texts.length ? '. The ' + said.texts.length + ' surest:' : ''}
            </span>
            {said.texts.length > 0 && (
              <ul className="said-texts">
                {said.texts.map((t, i) => (
                  <li key={i} className="over" title={t.characters + ' characters'}>
                    <span className="said-where">{t.where}</span>
                    <span className="said-excerpt">{t.excerpt}</span>
                    <span>{t.ratedBy === 'words' ? 'one of your terms' : t.ratedBy === 'owner' ? 'your tag' : percent(t.p)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </details>
  )
}

/**
 * The two switches. what: "this chat" or "this character". inherited: the chat's character is
 * hidden already, which hides the chat whatever its own switches say.
 */
export function HideSwitches({ value, onChange, what, inherited }: { value: HideFrom | undefined; onChange: (hide: HideFrom) => void; what: string; inherited?: HideFrom }): React.JSX.Element {
  const dev = useStore((s) => s.dev)
  const moderated = !!value?.moderated
  const engineer = !!value?.engineer
  return (
    <div className="screen-hide">
      <label className="check small" title="A lab model whose provider moderates it is handed nothing of it: no text, no picture, no video. Ids, counts and costs are still shown.">
        <input type="checkbox" checked={moderated || !!inherited?.moderated} disabled={!!inherited?.moderated} onChange={(e) => onChange({ engineer, moderated: e.target.checked })} />
        Hide {what} from moderated models
      </label>
      {dev && (
        <label className="check small" title="The engineer is the coding assistant that works on the app in live mode. Hidden from moderated models already hides it from the engineer too.">
          <input
            type="checkbox"
            checked={engineer || moderated || !!inherited?.engineer || !!inherited?.moderated}
            disabled={moderated || !!inherited?.engineer || !!inherited?.moderated}
            onChange={(e) => onChange({ moderated, engineer: e.target.checked })}
          />
          Hide {what} from the engineer
        </label>
      )}
      {(inherited?.moderated || inherited?.engineer) && <p className="muted small">The character is hidden, so every chat with them is too.</p>}
    </div>
  )
}

export function ScreenHeading(): React.JSX.Element {
  return (
    <h4 className="screen-head">
      <ShieldCheck size={14} /> Screen
    </h4>
  )
}

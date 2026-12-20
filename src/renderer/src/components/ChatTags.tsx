import { useEffect, useRef, useState } from 'react'
import { SlidersHorizontal } from 'lucide-react'
import { MAX_CHAT_DIRECTION, type Chat, type Settings } from '../../../shared/types'
import { knownTags } from '../../../shared/rulesets'
import { useStore } from '../store'
import TagPicker, { useRulesets } from './TagPicker'

/**
 * What holds for this chat and no other, in its header: its own standing direction in the owner's
 * words (Chat.direction), and its tags, which say what kind of story it is and with that which
 * rulesets apply to it (shared/rulesets.ts). A chat with no tags of its own follows the default in
 * Settings; the tags are shown once the library has some.
 */
export default function ChatTags({ chat, settings }: { chat: Chat; settings: Settings }): React.JSX.Element {
  const { run, toast } = useStore()
  const [open, setOpen] = useState(false)
  const [direction, setDirection] = useState(chat.direction ?? '')
  const wrap = useRef<HTMLSpanElement>(null)
  // read when the chat is opened, and again whenever the menu is
  const first = useRulesets()
  const fresh = useRulesets(open)
  const lib = (open && fresh) || first

  // the menu opens on what the chat has now
  useEffect(() => {
    if (open) setDirection(chat.direction ?? '')
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps

  // a click anywhere else, or Escape, closes the menu (the header is its own layer, so a backdrop inside it would not cover the page)
  useEffect(() => {
    if (!open) return
    const away = (e: PointerEvent): void => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false)
    }
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', away)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('pointerdown', away)
      document.removeEventListener('keydown', key)
    }
  }, [open])

  const own = !!chat.tags
  const tags = lib ? knownTags(lib, chat.tags ?? settings.chatTags ?? []) : []
  const set = (next: string[] | null): void => void run(window.api.chats.setTags(chat.id, next))
  const changed = direction.trim() !== (chat.direction ?? '').trim()
  const saveDirection = async (): Promise<void> => {
    await run(window.api.chats.setDirection(chat.id, direction))
    toast(direction.trim() ? 'Saved. It applies from the next reply on.' : 'Taken away.', 'info')
  }
  const has = !!chat.direction?.trim()
  return (
    <span className="tags-wrap" ref={wrap}>
      <button
        className={`icon-btn tags-btn ${open || has ? 'on' : ''}`}
        title={`What holds for this chat only. ${has ? 'It has a direction of its own.' : 'No direction of its own.'}${lib?.tags.length ? ` Tags: ${tags.length ? tags.join(', ') : 'none'}${own ? '' : ' (the default from Settings)'}.` : ''}`}
        aria-label="Direction and tags of this chat"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <SlidersHorizontal size={16} />
        {tags.length > 0 && <span className="tags-count">{tags.length}</span>}
      </button>
      {open && (
        <div className="tags-menu" role="dialog" aria-label="Direction and tags of this chat">
          <b>Direction for this chat</b>
          <textarea
            className="input tags-direction"
            rows={3}
            maxLength={MAX_CHAT_DIRECTION}
            value={direction}
            placeholder="What should hold for every reply of this chat and no other. e.g. A slow burn: nobody says what they feel until the storm has passed."
            onChange={(e) => setDirection(e.target.value)}
          />
          <div className="tags-direction-foot muted small">
            <span>Given to the director and the writer with every turn, after your rules for every story and the card's own.</span>
            <button className="btn small primary" disabled={!changed} onClick={() => void saveDirection()}>
              Save
            </button>
          </div>
          {!!lib?.tags.length && (
            <>
              <b className="tags-kind">What kind of story this chat is</b>
              <TagPicker lib={lib} value={tags} onChange={set} />
              <div className="tags-foot muted small">
                {own ? (
                  <span>
                    Set for this chat.{' '}
                    <button className="link-btn" onClick={() => set(null)}>
                      Follow the default from Settings again
                    </button>
                  </span>
                ) : (
                  <span>Following the default from Settings. Picking here sets them for this chat only.</span>
                )}
                <span>A change applies from the next reply on. The turns already there keep the tags they were made with.</span>
              </div>
            </>
          )}
        </div>
      )}
    </span>
  )
}

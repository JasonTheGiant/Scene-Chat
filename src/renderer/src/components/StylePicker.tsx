import { useEffect, useState } from 'react'
import { styleIdFor, type Style } from '../../../shared/styles'
import type { Character, Chat, Settings } from '../../../shared/types'
import { useStore } from '../store'

/**
 * Styles (shared/styles.ts): which one a chat is in, and which one a new chat starts in. A style is
 * picked here and made on the Styles page (StylesView.tsx), so these are drop-downs and nothing
 * else. They show with the default style alone too, so that the owner sees which style a chat is in
 * before there is a second one.
 */

/** The styles there are, read when asked for (again whenever open turns true). */
export function useStyles(open = true): Style[] | undefined {
  const [list, setList] = useState<Style[]>()
  useEffect(() => {
    if (!open) return
    let alive = true
    window.api.styles
      .list()
      .then((l) => alive && setList(l))
      .catch(() => alive && setList((was) => was ?? []))
    return () => {
      alive = false
    }
  }, [open])
  return list
}

const nameOf = (list: Style[], id: string): string => list.find((s) => s.id === id)?.name ?? id
/** The style a chat with no style of its own follows: the card's default, else the app's, else the default one. */
const followed = (list: Style[], char: Pick<Character, 'style'> | undefined, settings: Pick<Settings, 'style'>): string => styleIdFor(list, [char?.style, settings.style])
const titleOf = (s: Style): string => (s.about ? `${s.name}: ${s.about}` : s.name)

/**
 * Where the style a chat follows comes from, in a few words: its character's default, or the app's
 * (Settings). Beside the style's name, the entry says why the chat is in it, and not "(default)" after a
 * style that is itself called Default.
 */
const fromWhere = (list: Style[], char: Pick<Character, 'style'> | undefined): string => (char?.style && list.some((s) => s.id === char.style) ? "character's default" : 'from Settings')

/**
 * In a chat's header: the style its new turns are made in, and the switch. One entry per style. The
 * style the chat follows (its character's default, else the app's) is the entry that follows: picking it
 * makes the chat follow again rather than pin that style, so a later change of the character's or the
 * app's default reaches the chat. In the open list it says where it comes from beside its name.
 */
export function ChatStyle({ chat, char, settings }: { chat: Chat; char?: Character; settings: Settings }): React.JSX.Element | null {
  const { run } = useStore()
  const [focus, setFocus] = useState(false)
  // read when the chat is opened, and again whenever the list is
  const first = useStyles()
  const fresh = useStyles(focus)
  const list = (focus && fresh) || first
  if (!list?.length) return null
  const follows = followed(list, char, settings)
  // a chat that names the very style it would follow shows on that one entry
  const own = chat.style && chat.style !== follows && list.some((s) => s.id === chat.style) ? chat.style : ''
  const now = own || follows
  const where = fromWhere(list, char)
  return (
    <select
      className="input style-pick"
      value={own}
      aria-label="Style of this chat"
      title={`Style of this chat: ${nameOf(list, now)}${own ? ', picked for this chat' : ` (${where === 'from Settings' ? 'the default from Settings' : "the character's default"})`}. A change applies from the next reply on; the turns already there keep the style they were made in.`}
      onFocus={() => setFocus(true)}
      onBlur={() => setFocus(false)}
      onChange={(e) => void run(window.api.chats.setStyle(chat.id, e.target.value || null))}
    >
      {list.map((s) =>
        s.id === follows ? (
          <option key={s.id} value="" title={`${titleOf(s)}. The ${where === 'from Settings' ? "app's default style" : "character's default style"}: the chat follows it.`}>
            {/* closed, the box shows the name alone (it is narrow in a phone's header); open, the list says where it comes from */}
            {focus ? `${s.name} (${where})` : s.name}
          </option>
        ) : (
          <option key={s.id} value={s.id} title={titleOf(s)}>
            {s.name}
          </option>
        )
      )}
    </select>
  )
}

/**
 * A picker of a style by id: '' is "none of its own" (follow what is above it, named in emptyLabel).
 * For the default style of a card and of the app. emptyIs: the style '' comes to by itself (the app's
 * default style, for the app's own setting): that style is then the empty entry, by its own name, and
 * not listed twice. follows: the style the empty entry follows now, said beside emptyLabel.
 */
export function StyleSelect({ value, onChange, emptyLabel, label, emptyIs, follows }: { value: string | undefined; onChange: (id: string | undefined) => void; emptyLabel: string; label: string; emptyIs?: string; follows?: string }): React.JSX.Element | null {
  const list = useStyles()
  if (!list?.length) return null
  const v = value && value !== emptyIs && list.some((s) => s.id === value) ? value : ''
  const empty = emptyIs && list.some((s) => s.id === emptyIs) ? nameOf(list, emptyIs) : follows && list.some((s) => s.id === follows) ? `${emptyLabel} (now ${nameOf(list, follows)})` : emptyLabel
  return (
    <select className="input style-pick" value={v} aria-label={label} onChange={(e) => onChange(e.target.value || undefined)}>
      <option value="">{empty}</option>
      {list
        .filter((s) => s.id !== emptyIs)
        .map((s) => (
          <option key={s.id} value={s.id} title={titleOf(s)}>
            {s.name}
          </option>
        ))}
    </select>
  )
}

/** On a character's page, beside New chat: the style the new chat starts in, set to the card's default (or the app's). */
export function NewChatStyle({ char, settings, value, onChange }: { char: Character; settings?: Settings; value: string | undefined; onChange: (id: string) => void }): React.JSX.Element | null {
  const list = useStyles()
  if (!list?.length) return null
  const start = value && list.some((s) => s.id === value) ? value : followed(list, char, settings ?? {})
  return (
    <select className="input style-pick" value={start} aria-label="Style of the new chat" title="The style the new chat is made in. It starts on this character's default style." onChange={(e) => onChange(e.target.value)}>
      {list.map((s) => (
        <option key={s.id} value={s.id} title={titleOf(s)}>
          {s.name}
          {s.id === followed(list, char, settings ?? {}) ? ` (${fromWhere(list, char)})` : ''}
        </option>
      ))}
    </select>
  )
}

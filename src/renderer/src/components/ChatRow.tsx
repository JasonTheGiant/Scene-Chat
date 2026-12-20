import { Trash2 } from 'lucide-react'
import type { Character, ChatSummary } from '../../../shared/types'
import { avatarUrl, chatTitle } from '../lib'
import { chatRoute } from '../router'
import { useStore } from '../store'
import NavLink from './NavLink'

function when(t: number): string {
  const s = (Date.now() - t) / 1000
  if (s < 90) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  if (s < 86400 * 7) return `${Math.floor(s / 86400)} d ago`
  return new Date(t).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
}

/**
 * A chat as a row of a list: its title, when it was last written in, how its last message begins and
 * how many messages it has. The whole row opens the chat. On a character's page every row is theirs;
 * in the list of all chats (`whose`) a row also says whose it is: their picture, small, on the left,
 * and their name before the title.
 */
export default function ChatRow({ chat, whose }: { chat: ChatSummary; whose?: { char?: Character } }): React.JSX.Element {
  const { openChat, run, refresh } = useStore()
  const char = whose?.char
  const name = whose ? char?.name || 'Unknown' : undefined
  const picture = char ? avatarUrl(char.id, char.avatar) : undefined
  const title = name ? `${name} · ${chatTitle(chat.title)}` : chatTitle(chat.title)
  // the list carries the first 120 characters of the last message (server/store.ts summarize): one that long was cut, and says so
  const preview = chat.preview.length >= 120 ? `${chat.preview.trimEnd()}…` : chat.preview

  const remove = async (): Promise<void> => {
    if (!confirm('Delete this chat, its images and audio?')) return
    await run(window.api.chats.remove(chat.id))
    await refresh()
  }

  return (
    <div className="cp-chat">
      <NavLink stretched to={chatRoute(chat.id)} aria-label={`Open ${title}`} onGo={() => void openChat(chat.id)} />
      {whose && (picture ? <img className="cp-chat-thumb" src={picture} alt="" draggable={false} loading="lazy" /> : <div className="cp-chat-thumb">{(name ?? '?').slice(0, 1).toUpperCase()}</div>)}
      <div className="cp-chat-body">
        <div className="cp-chat-top">
          <span className="cp-chat-title">{title}</span>
          <span className="cp-chat-time">{when(chat.updatedAt)}</span>
        </div>
        <div className="cp-chat-preview">{preview || '…'}</div>
        <div className="cp-chat-count">
          {chat.messageCount} message{chat.messageCount === 1 ? '' : 's'}
        </div>
      </div>
      <button className="icon-btn ghost cp-chat-del" title="Delete chat" onClick={() => void remove()}>
        <Trash2 size={14} />
      </button>
    </div>
  )
}

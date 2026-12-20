import { Menu, Users } from 'lucide-react'
import { HOME_ROUTE } from '../router'
import { useStore } from '../store'
import { useLayout } from '../useMobile'
import ChatRow from './ChatRow'
import NavLink from './NavLink'
import Hint, { HintButton } from './Hint'

/**
 * Every chat there is, with whoever it is with, the most recent first: the rows of a character's
 * page (ChatRow), as wide as the page, each with its character's picture in front.
 */
export default function ChatsView(): React.JSX.Element {
  const { chats, characters, set, openChat } = useStore()
  const layout = useLayout()
  const byId = new Map(characters.map((c) => [c.id, c]))
  const people = new Set(chats.map((c) => c.characterId)).size

  return (
    <div className="home chatspage hue-chats">
      <header className="home-head">
        {layout !== 'desktop' && (
          <button className="icon-btn menu-btn" aria-label="Open chat list" onClick={() => set({ navOpen: true })}>
            <Menu size={18} />
          </button>
        )}
        <div className="home-title">
          <h1>
            Chats <HintButton id="chats" />
          </h1>
          <p className="muted">
            {chats.length === 0
              ? 'Every chat you have, with whoever it is with.'
              : `${chats.length} chat${chats.length === 1 ? '' : 's'} with ${people} character${people === 1 ? '' : 's'}, the most recent first.`}
          </p>
        </div>
      </header>
      <Hint id="chats" className="hint-in-view" />

      {chats.length === 0 ? (
        <div className="empty-state">
          <h2>No chats yet</h2>
          <p className="muted">A chat begins on a character's page, or with the button on their card.</p>
          <NavLink to={HOME_ROUTE} className="btn primary" onGo={() => void openChat(undefined)}>
            <Users size={16} /> Pick a character
          </NavLink>
        </div>
      ) : (
        <section className="cp-section">
          <div className="cp-chat-list">
            {chats.map((c) => (
              <ChatRow key={c.id} chat={c} whose={{ char: byId.get(c.characterId) }} />
            ))}
          </div>
        </section>
      )}
    </div>
  )
}

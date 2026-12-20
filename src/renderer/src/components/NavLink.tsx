/**
 * Something that takes you to another view of the app, as a real link to that view's address.
 *
 * A plain click goes there inside the app, as a button would. Everything else is left to the browser,
 * which knows what to do with a link: a middle click or Ctrl/⌘-click opens the view in a new tab,
 * Shift-click in a new window, a right click (or a long press on a phone) gives the link menu with
 * "Open in new tab" and "Copy link address", and the link can be dragged to the tab bar. A new tab
 * lands on the same view, because every view has its address (see ../router.ts).
 *
 * stretched: the link has no content of its own and covers the row or card it is in, so the whole
 * of it is the link while the buttons on it (delete, edit) stay buttons.
 */
export default function NavLink({
  to,
  onGo,
  stretched,
  className = '',
  children,
  ...rest
}: {
  /** The view's address, e.g. "#/chat/abc". */
  to: string
  /** What a plain click does. */
  onGo: () => void
  stretched?: boolean
} & Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, 'href' | 'onClick'>): React.JSX.Element {
  return (
    <a
      {...rest}
      href={to}
      className={`${stretched ? 'row-link' : ''} ${className}`.trim()}
      onClick={(e) => {
        // any button but the main one, or a modifier key: the browser's own handling of a link
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
        e.preventDefault()
        onGo()
      }}
    >
      {children}
    </a>
  )
}

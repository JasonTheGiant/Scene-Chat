import { AuthRequired } from './api'
import { errorText } from './lib'
import { useStore } from './store'
import { layoutNow } from './useMobile'

/**
 * Hash routes, so browser Back (button, Android back gesture, mouse back) walks the app in context:
 * overlays close first, then you return to the previous chat or the gallery. Links and reloads land
 * on the same view.
 *
 *   #/                         gallery
 *   #/start                    the left pane alone: what the installed app opens on, on a phone or a tablet (launch.ts)
 *   #/chat/<id>                a chat
 *   #/chat/<id>/scene          the scene panel as a full-screen overlay (phones)
 *   #/chats                    every chat, with whoever it is with
 *   #/character/<id>           a character's page: what is on the card, and the chats with them
 *   #/lab[/<session>]          the lab: a conversation with the orchestrator (no session = a new one)
 *   #/models                   everything installed, with where each model stands and your marks
 *   #/rules[/<at>]             what the models are told: your rules, the tags and rulesets, the wording the app ships with
 *                              (at: a rule block, or tag:<name>, opened and scrolled to; model:<pack>, picture-workflow:<name>,
 *                              video-workflow:<name> a model's rules; archive the archive)
 *   #/styles[/<id>]            the styles a chat is made in; one style's page
 *   ...?menu                   slide-out chat list
 *   ...?edit=<id>|new          character editor
 *   ...?settings[=<section>]   settings, on one of its sections (on a phone, none = the list of sections)
 *   ...?view=<image url>       full-size image
 *
 * Components keep opening and closing things through the store as before. This watches the store:
 * going deeper pushes a history entry; closing something that was pushed steps back instead, so the
 * history never fills with duplicates. Back/forward (popstate) applies the route to the store.
 *
 * Browsers skip history entries on Back when they judge that a page added one without the user's
 * doing (Chrome's history manipulation intervention, WebKit's "created by JS without user
 * interaction"), and what they skip is the entry underneath: Back from an overlay then leaves the
 * chat instead of closing the overlay. Three things here are about that:
 * - an entry is written in the same turn as the tap that asked for it (a chat's address is there
 *   while the chat is still being fetched, see `opening` in the store), never after a step back;
 * - every entry is numbered, and a Back that leaves an overlay and lands further back than what the
 *   overlay covered is taken forward again to that;
 * - a page opened straight on an overlay's address gets the entries that belong under it.
 */

type State = ReturnType<typeof useStore.getState>

/** The addresses of the views, for links to them (see components/NavLink.tsx). */
export const HOME_ROUTE = '#/'
export const START_ROUTE = '#/start'
export const CHATS_ROUTE = '#/chats'
export const chatRoute = (id: string): string => `#/chat/${id}`
export const characterRoute = (id: string): string => `#/character/${id}`
export const labRoute = (session?: string): string => `#/lab${session ? `/${session}` : ''}`
export const MODELS_ROUTE = '#/models'
export const RULES_ROUTE = '#/rules'
export const STYLES_ROUTE = '#/styles'
export const styleRoute = (id: string): string => `#/styles/${encodeURIComponent(id)}`
/** An overlay (settings, the character editor) opened over the view the address bar shows now. */
export const overlayRoute = (query: string): string => `${location.hash.split('?')[0] || HOME_ROUTE}?${query}`

function routeOf(s: State): string {
  let path = '#/'
  const chatId = s.opening ?? s.chat?.id
  if (s.modelsOpen) path = MODELS_ROUTE
  else if (s.rulesOpen) path = s.rulesAt ? `${RULES_ROUTE}/${encodeURIComponent(s.rulesAt)}` : RULES_ROUTE
  else if (s.stylesOpen) path = s.stylePage ? styleRoute(s.stylePage) : STYLES_ROUTE
  else if (s.labOpen) path = `#/lab${s.labSession ? `/${s.labSession}` : ''}`
  else if (chatId) path = `#/chat/${chatId}${s.sceneOpen ? '/scene' : ''}`
  else if (s.characterPage) path = characterRoute(s.characterPage)
  else if (s.chatsOpen) path = CHATS_ROUTE
  else if (s.startOpen) path = START_ROUTE
  const q = new URLSearchParams()
  // the pane alone is not a pane slid out over a page
  if (s.navOpen && path !== START_ROUTE) q.set('menu', '')
  if (s.editing) q.set('edit', s.characters.some((c) => c.id === s.editing!.id) ? s.editing.id : 'new')
  if (s.settingsOpen) q.set('settings', s.settingsSection ?? '')
  if (s.lightbox) q.set('view', s.lightbox)
  const qs = q.toString().replace(/=(&|$)/g, '$1') // bare flags: ?menu rather than ?menu=
  return qs ? `${path}?${qs}` : path
}

const current = (): string => location.hash || '#/'
const keysOf = (h: string): string => [...new URLSearchParams(h.split('?')[1] ?? '').keys()].sort().join(',')
const pathOf = (h: string): string => h.split('?')[0]
const hasMenu = (h: string): boolean => /[?&]menu(&|$)/.test(h)
/** The section of Settings an address names ('' = none named), or undefined when settings is not open in it. */
const settingsOf = (h: string): string | undefined => new URLSearchParams(h.split('?')[1] ?? '').get('settings') ?? undefined
/** Something that lies over a view: the scene panel on a phone, the menu, a dialog, a full-size image. */
const isOverlay = (h: string): boolean => h.includes('?') || pathOf(h).endsWith('/scene')

interface Entry {
  sc: true
  parent?: string // the route this entry was pushed from
  i?: number // its place in the app's history: one more than the entry it was pushed from
}

/** The entry the tab is on, as written here: at popstate it is still the entry that was left. */
let here: { route: string; parent?: string; i?: number } = { route: '#/' }

function write(how: 'push' | 'replace', route: string, parent: string | undefined, i: number | undefined): void {
  const entry: Entry = { sc: true, ...(parent !== undefined ? { parent } : {}), ...(i !== undefined ? { i } : {}) }
  if (how === 'push') history.pushState(entry, '', route)
  else history.replaceState(entry, '', route)
  here = { route, parent, i }
}

/** Routes being applied to the store (several can overlap while a chat loads): its changes are not navigation. */
let applying = 0

async function applyRoute(hash: string): Promise<void> {
  applying++
  try {
    const [path, query = ''] = hash.replace(/^#/, '').split('?')
    const parts = path.split('/').filter(Boolean)
    const q = new URLSearchParams(query)
    const st = useStore.getState()

    const chatId = parts[0] === 'chat' ? parts[1] : undefined
    const inLab = parts[0] === 'lab'
    // a character's page, if that character is still there
    const characterPage = parts[0] === 'character' && st.characters.some((c) => c.id === parts[1]) ? parts[1] : undefined
    const start = parts[0] === 'start'
    // in one step, so that the gallery is not shown on the way from a chat to the pane alone
    if (start && (!st.startOpen || st.chat || st.opening)) st.openStart()
    else if (!start && (chatId !== st.chat?.id || st.opening)) await st.openChat(chatId) // openChat(undefined) = gallery

    const edit = q.get('edit')
    let editing = useStore.getState().editing
    if (!edit) editing = undefined
    else if (edit === 'new') editing = editing && !useStore.getState().characters.some((c) => c.id === editing!.id) ? editing : await window.api.chars.blank()
    else editing = useStore.getState().characters.find((c) => c.id === edit)

    useStore.getState().set({
      sceneOpen: !!chatId && parts[2] === 'scene',
      labOpen: inLab,
      modelsOpen: parts[0] === 'models',
      rulesOpen: parts[0] === 'rules',
      rulesAt: parts[0] === 'rules' && parts[1] ? decodeURIComponent(parts[1]) : undefined,
      stylesOpen: parts[0] === 'styles',
      stylePage: parts[0] === 'styles' && parts[1] ? decodeURIComponent(parts[1]) : undefined,
      ...(inLab ? { labSession: parts[1] } : {}),
      navOpen: q.has('menu'),
      settingsOpen: q.has('settings'),
      settingsSection: q.get('settings') || undefined,
      characterPage,
      chatsOpen: parts[0] === 'chats',
      startOpen: start,
      lightbox: q.get('view') ?? undefined,
      editing
    })
  } finally {
    applying--
    // normalise (e.g. a link to a chat that no longer exists lands on the gallery)
    const route = routeOf(useStore.getState())
    if (!applying && route !== current()) write('replace', route, here.parent, here.i)
  }
}

/** Steps through the history that this module asked for and that have not arrived yet. Their popstate is not the user's. */
let stepping = 0
let stepTimer: ReturnType<typeof setTimeout> | undefined
/**
 * Who is right when the steps have arrived. A step that closes something follows the store, which is
 * already there (false). A step that corrects where the browser's Back landed goes to an address the
 * store has not seen yet (true).
 */
let addressLeads = false

function step(delta: number, toAddress = false): void {
  stepping++
  addressLeads ||= toAddress
  clearTimeout(stepTimer)
  // a step that never arrives (nothing there to go to) must not leave the router waiting
  stepTimer = setTimeout(arrived, 1500)
  history.go(delta)
}

function arrived(): void {
  clearTimeout(stepTimer)
  stepping = 0
  if (addressLeads) {
    addressLeads = false
    void applyRoute(current()).catch(complain)
  } else onStateChange(useStore.getState())
}

function onStateChange(s: State): void {
  // while a step of ours is on its way the address is about to change: the store is compared with it on arrival
  if (applying || stepping || !s.ready || s.needsAuth) return
  const next = routeOf(s)
  const now = current()
  if (next === now) return
  if (here.parent === next) {
    // closing what this entry opened: step back instead of stacking another entry
    step(-1)
  } else if (layoutNow() === 'phone' && settingsOf(now) === '' && !!settingsOf(next) && pathOf(next) === pathOf(now) && keysOf(next) === keysOf(now)) {
    // a phone shows the list of settings sections as a screen of its own: a section opened from it is one step deeper, and Back returns to the list
    write('push', next, now, (here.i ?? 0) + 1)
  } else if (pathOf(next) === pathOf(now) && keysOf(next) === keysOf(now)) {
    // same view, different detail (e.g. a new character just got its id): no new entry
    write('replace', next, here.parent, here.i)
  } else if (hasMenu(now)) {
    // from the slide-out menu to another page, or to the other section with the menu still open:
    // the menu is not a place to come back to, so Back goes to the page it was opened on
    write('replace', next, here.parent, here.i)
  } else {
    write('push', next, now, (here.i ?? 0) + 1)
  }
}

function onPopState(): void {
  const left = here
  const entry = history.state as Entry | null
  here = { route: current(), parent: entry?.parent, i: entry?.i }

  if (stepping) {
    // a step this module took: the store is already where it should be, the address has caught up
    if (--stepping === 0) arrived()
    return
  }

  // The browser's Back out of an overlay, landing further back than the view the overlay was on:
  // the browser skipped that entry (see the top of the file). Go forward to it.
  if (isOverlay(left.route) && left.parent !== undefined && left.i !== undefined && here.i !== undefined && here.i < left.i - 1) {
    step(left.i - 1 - here.i, true)
    return
  }

  void applyRoute(current()).catch(complain)
}

/** An address that could not be opened: the chat did not load, the server did not answer. */
function complain(e: unknown): void {
  if (!(e instanceof AuthRequired)) useStore.getState().toast(errorText(e))
}

/**
 * A page opened straight on an overlay's address (a link, a new tab) has nothing under it, so Back
 * would leave the app. Give it the entries it would have had: the view, then what lies over it.
 */
function seedUnder(route: string): void {
  const path = pathOf(route)
  const chain = [...new Set([path.replace(/\/scene$/, ''), path, route])]
  write('replace', chain[0], undefined, 0)
  for (let k = 1; k < chain.length; k++) write('push', chain[k], chain[k - 1], k)
}

let started = false

/** Call once the app has loaded: applies the address it was opened with, then keeps them in sync. */
export async function startRouter(): Promise<void> {
  if (started) return
  started = true
  const entry = history.state as Entry | null
  const known = !!entry?.sc // a reload, or Back into the app: the entries around this one are the app's own
  here = { route: current(), parent: entry?.parent, i: entry?.i }
  window.addEventListener('popstate', onPopState)
  try {
    if (current() !== '#/' && current() !== '#') await applyRoute(current())
  } catch (e) {
    complain(e) // the app stays on what the store holds
  } finally {
    // whatever happened above, navigation has to be recorded from here on
    if (!known) seedUnder(routeOf(useStore.getState()))
    useStore.subscribe(onStateChange)
  }
}

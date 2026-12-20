import { create } from 'zustand'
import type { Balance, Character, Chat, ChatSummary, ComfyStatus, KeyStatus, Settings } from '../../shared/types'
import type { LabSessionSummary } from '../../shared/lab'
import { asksExperience, type OnboardingState } from '../../shared/onboarding'
import { AuthRequired, deletedOnThisPage, ensureEvents, onReconnect, setAuthHandler } from './api'
import { chatMedia, errorText } from './lib'
import { launchedOnPane } from './launch'
import type { Layout } from './useMobile'

interface Toast {
  id: number
  text: string
  kind: 'error' | 'info'
}

interface State {
  ready: boolean
  settings?: Settings
  keys?: KeyStatus
  characters: Character[]
  chats: ChatSummary[]
  chat?: Chat
  /** The chat being fetched to be opened: its address is in the address bar from the tap on (see router.ts). */
  opening?: string
  streaming: Record<string, string>
  /** swipeId -> the director's answer as it is written, and what it reasoned first: only while that reply is being directed. */
  directing: Record<string, { text: string; thinking: string }>
  previews: Record<string, string> // swipeId -> live preview frame of an image still rendering
  videoPreviews: Record<string, string> // swipeId -> live preview frame of a video being made
  comfy: ComfyStatus
  /** Live mode (the server was started by scripts/dev.mjs): the switches that concern the engineer are shown. */
  dev: boolean
  /** What the accounts the app pays from have left, one per service that has a key (the sidebar's footer). */
  balances: Balance[]
  editing?: Character
  /** The character whose editor is to open on the update of its card to the form as it stands (the Update button of its page): the editor takes it and clears it. */
  formUpdateFor?: string
  settingsOpen: boolean
  /** The section of Settings that is shown (components/SettingsDialog.tsx). None: the first one, or on a phone the list of sections. */
  settingsSection?: string
  /** The character whose page takes the main column: what is on the card, and the chats with them. */
  characterPage?: string
  /** The list of every chat takes the main column (components/ChatsView.tsx). Like a character's page it is left by opening a chat, a character or the gallery, and stays under the lab, Models and Rules. */
  chatsOpen: boolean
  /**
   * The left pane alone, with no page beside it or under it: what the installed app opens on, on a phone or a tablet (launch.ts,
   * `paneAlone` below). Opening a chat, a character, the list of chats or the gallery leaves it; Back comes back to it.
   */
  startOpen: boolean
  /** The owner's first times (shared/onboarding.ts): what has been seen, and first-time questions that wait for an answer. */
  onboarding?: OnboardingState
  /** A line at the top of Settings saying why it opened by itself (cleared when it closes). */
  settingsReason?: string
  /** Text for the lab's message box, put there by a button elsewhere ("Have the lab set up pictures"): the lab view takes it and clears it. The owner sends it. */
  labDraft?: string
  /** A hint card opened by its "?" (components/Hint.tsx), whether or not it was seen. */
  hintOpen?: string
  /** The setup guide open in the guide viewer (docs/guides/<slug>.md). */
  guideOpen?: string
  /** The landing page of the first start, opened again from Settings → Help & guides. */
  welcomeOpen?: boolean
  lightbox?: string
  /** The sequence the full-size image belongs to, when its opener has one (a lab session's images). The pictures of the open chat need none: the view finds them itself. */
  lightboxSet?: string[]
  toasts: Toast[]
  playing?: { swipeId: string; loading: boolean }
  needsAuth: boolean
  /** Panel toggles are per device (a phone shouldn't inherit the desktop's layout), kept in this browser. */
  ui: DeviceUi
  setUi: (patch: Partial<DeviceUi>) => void
  navOpen: boolean // phone: slide-out chat list
  sceneOpen: boolean // phone: full-screen scene overlay
  labOpen: boolean // the lab (orchestrator chat) takes the main column
  modelsOpen: boolean // the Models view (everything installed, with your marks) takes the main column
  rulesOpen: boolean // the Rules view (what the models are told, from every story down to one kind of moment) takes the main column
  /** Where the Rules view was opened at: a rule block ("caption.rules", "caption.rules@family:<id>") or a tag's rulesets ("tag:<name>"). */
  rulesAt?: string
  stylesOpen: boolean // the Styles view (the styles a chat is made in) takes the main column
  /** The style whose page the Styles view shows; undefined = the list of styles. */
  stylePage?: string
  /** The styles by name, for the left pane while the Styles view is open (read when it opens, and again by the view after a change). */
  styleList?: { id: string; name: string }[]
  labSession?: string // the lab session shown; undefined = a new one
  /** The lab's sessions, most recent first: the list in the sidebar while the lab is open. */
  labSessions: LabSessionSummary[]

  init: () => Promise<void>
  load: () => Promise<void>
  refresh: () => Promise<void>
  openChat: (id?: string) => Promise<void>
  /** Shows the left pane alone (see `startOpen`). */
  openStart: () => void
  /** Shows a character's page. */
  openCharacter: (id: string) => void
  /** Shows the list of every chat. */
  openChats: () => void
  /** Opens Settings, on a section when one is named. */
  openSettings: (section?: string) => void
  /** Opens Settings on Accounts & connections, saying why, when there is nothing to write with yet (no OpenRouter key and no local model server). */
  openKeysIfMissing: () => void
  closeSettings: () => void
  /** Shows the lab: the session named, or (none named) the place for a new one. */
  openLab: (session?: string) => void
  /** Shows the place for a new lab session with this text in its message box, for the owner to send. */
  askLab: (text: string) => void
  /** Shows the Models view. */
  openModels: () => void
  /** Shows the Rules view, at a rule block or a tag's rulesets when one is named. */
  openRules: (at?: string) => void
  /** Shows the Styles view: one style's page when one is named, else the list. */
  openStyles: (style?: string) => void
  /** A new chat with a character: in the style given (by id), else in the character's default style, else the app's. */
  newChat: (characterId: string, style?: string) => Promise<void>
  /** Branch the open chat at a message into a new chat and open it. */
  forkChat: (messageId: string, content?: string, generate?: boolean) => Promise<void>
  saveSettings: (patch: Partial<Settings>) => Promise<void>
  /** ms: how long it stays (default 7 s for an error, 3.5 s otherwise). */
  toast: (text: string, kind?: Toast['kind'], ms?: number) => void
  run: <T>(p: Promise<T>) => Promise<T | undefined>
  play: (chatId: string, swipeId: string, file?: string) => Promise<void>
  stopAudio: () => void
  set: (patch: Partial<State>) => void
}

interface DeviceUi {
  showScene: boolean
  showDirector: boolean
  /** The director's reasoning and answer are shown while a reply is being directed (opened from the "directing" label). */
  showDirecting: boolean
  /** Pictures and videos that are not tagged public are blanked out on this device, in the lab and in chats (PrivateSwitch, in both headers). */
  hidePrivate: boolean
  /** Direct, the switch under the send buttons: a send first asks for your direction of the turn. */
  direct: boolean
}
const UI_KEY = 'scenechat.ui'
const UI_DEFAULT: DeviceUi = { showScene: true, showDirector: false, showDirecting: false, hidePrivate: false, direct: false }
function loadUi(): DeviceUi {
  try {
    const { hideNsfw, ...saved } = JSON.parse(localStorage.getItem(UI_KEY) ?? '{}') as Partial<DeviceUi> & { hideNsfw?: unknown }
    // the switch was saved as hideNsfw before 2026-12-17: a device keeps its choice
    if (saved.hidePrivate === undefined && typeof hideNsfw === 'boolean') saved.hidePrivate = hideNsfw
    return { ...UI_DEFAULT, ...saved }
  } catch {
    return { ...UI_DEFAULT }
  }
}

/**
 * A chat update carries the whole chat. Messages that did not change keep their previous objects, so
 * only the messages that did change re-render (see the memo on MessageItem).
 */
function shareMessages(prev: Chat | undefined, next: Chat): Chat {
  if (!prev || prev.id !== next.id) return next
  const old = new Map(prev.messages.map((m) => [m.id, m]))
  const messages = next.messages.map((m) => {
    const before = old.get(m.id)
    return before && JSON.stringify(before) === JSON.stringify(m) ? before : m
  })
  return { ...next, messages }
}

/**
 * The left pane is all there is on the screen: the app was opened on it (or Back came to it), nothing is open, and the layout is one
 * where the pane slides out. A desktop window has the pane beside the page anyway, so there the page is the gallery.
 * A chat that is still being fetched does not end it: the pane stays until the chat is there.
 */
export const paneAlone = (s: Pick<State, 'startOpen' | 'chat' | 'characterPage' | 'chatsOpen' | 'labOpen' | 'modelsOpen' | 'rulesOpen' | 'stylesOpen'>, layout: Layout): boolean =>
  layout !== 'desktop' && s.startOpen && !s.chat && !s.characterPage && !s.chatsOpen && !s.labOpen && !s.modelsOpen && !s.rulesOpen && !s.stylesOpen

const audio = new Audio()
let initStarted = false

/**
 * The lists of characters, chats and lab sessions are read when the app starts and kept up by events, but nothing tells this page
 * that one was deleted elsewhere (on another device, by the lab, through the audit API), and an update of a chat puts it back in
 * the list. So they are read again whenever a view or the menu is opened and when the page comes back into sight: what was
 * deleted drops out without a reload. `refresh` reads one at a time; `freshen` is the quiet kind, skipped right after a reading.
 */
/** Chats the server said were deleted: an update of one that comes after (a turn stopped by the deletion) does not put it back in the list. */
const gone = new Set<string>()
let refreshing: Promise<void> | undefined
let refreshAgain = false
let lastRefresh = 0
function freshen(): void {
  const st = useStore.getState()
  if (!st.ready) return
  if (!refreshing && Date.now() - lastRefresh < 1000) return
  void st.refresh().catch(() => undefined)
}

/**
 * Phones only let a page start audio after the user has touched it. Play a moment of silence on
 * the first tap so later auto-play of voiced replies is allowed on this same audio element.
 */
const SILENCE = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA='
let audioUnlocked = false
function unlockAudio(): void {
  if (audioUnlocked) return
  audioUnlocked = true
  if (audio.src) return
  audio.src = SILENCE
  audio.play().then(() => audio.pause()).catch(() => (audioUnlocked = false))
}
for (const ev of ['pointerdown', 'keydown', 'touchend']) window.addEventListener(ev, unlockAudio, { passive: true })

export const useStore = create<State>((set, get) => ({
  ready: false,
  characters: [],
  chats: [],
  streaming: {},
  directing: {},
  previews: {},
  videoPreviews: {},
  comfy: { online: false },
  dev: false,
  balances: [],
  settingsOpen: false,
  toasts: [],
  needsAuth: false,
  ui: loadUi(),
  setUi: (patch) => {
    const ui = { ...get().ui, ...patch }
    set({ ui })
    try {
      localStorage.setItem(UI_KEY, JSON.stringify(ui))
    } catch {
      /* private mode: keep it for this session only */
    }
  },
  navOpen: false,
  sceneOpen: false,
  labOpen: false,
  modelsOpen: false, rulesOpen: false, stylesOpen: false,
  chatsOpen: false,
  startOpen: launchedOnPane(),
  labSessions: [],

  set: (patch) => set(patch),

  toast: (text, kind = 'error', ms) => {
    const id = Date.now() + Math.random()
    set((s) => ({ toasts: [...s.toasts, { id, text, kind }] }))
    setTimeout(() => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), ms ?? (kind === 'error' ? 7000 : 3500))
  },

  run: async (p) => {
    try {
      return await p
    } catch (e) {
      if (e instanceof AuthRequired) return undefined
      get().toast(errorText(e))
      return undefined
    }
  },

  init: async () => {
    // React StrictMode (dev) runs effects twice; listeners must only ever be registered once.
    if (initStarted) return
    initStarted = true
    const api = window.api
    setAuthHandler(() => set({ needsAuth: true }))
    // events were missed (the phone put the page to sleep, the desktop slept, a Wi-Fi blip, the server restarted): what was missed is read again
    onReconnect(() => {
      if (!get().ready) return
      void get().refresh().catch(() => undefined)
      // the server may have come back as a newer one, with settings this page has never seen
      void window.api.settings.get().then((settings) => set({ settings })).catch(() => undefined)
      void window.api.comfy.status().then((comfy) => set({ comfy })).catch(() => undefined)
      void window.api.balances.list().then((balances) => set({ balances })).catch(() => undefined)
      void window.api.onboarding.get().then((onboarding) => set({ onboarding })).catch(() => undefined)
      const open = get().chat?.id
      // as a chat update: the streamed text, previews and directions of what is over are dropped with it
      if (open) void window.api.chats.get(open).then((chat) => chat && get().chat?.id === chat.id && takeChat(chat, false)).catch(() => undefined)
    })
    /** A chat as it is now: the one open takes it, and (from an event) the list puts it first. */
    const takeChat = (c: Chat, list = true): void => {
      if (get().chat?.id === c.id) {
        // drop streaming buffers for variants that are no longer streaming
        const streaming = { ...get().streaming }
        let directing = get().directing
        const previews = { ...get().previews }
        const videoPreviews = { ...get().videoPreviews }
        for (const m of c.messages)
          for (const s of m.swipes) {
            if (s.status !== 'writing') delete streaming[s.id]
            // the direction is on the reply now (or the turn was stopped): the live copy has done its work
            if (s.status !== 'directing' && directing[s.id]) {
              directing = { ...directing }
              delete directing[s.id]
            }
            if (s.image && (s.image.status === 'done' || s.image.status === 'error')) delete previews[s.id]
            const v = s.image?.video
            if (!v || (v.status !== 'queued' && v.status !== 'running')) delete videoPreviews[s.id]
          }
        set({ chat: shareMessages(get().chat, c), streaming, directing, previews, videoPreviews })
      }
      if (!list || gone.has(c.id)) return
      const others = get().chats.filter((x) => x.id !== c.id)
      const last = c.messages[c.messages.length - 1]
      const text = last ? (last.swipes[last.sel]?.content ?? '') : ''
      set({
        chats: [
          { id: c.id, characterId: c.characterId, title: c.title, preview: text.replace(/\s+/g, ' ').slice(0, 120), messageCount: c.messages.length, updatedAt: c.updatedAt },
          ...others
        ]
      })
    }
    api.events.onChat((c) => takeChat(c))
    api.events.onStream((e) => {
      if (get().chat?.id === e.chatId) set((s) => ({ streaming: { ...s.streaming, [e.swipeId]: e.text } }))
    })
    api.events.onDirector((e) => {
      if (get().chat?.id === e.chatId) set((s) => ({ directing: { ...s.directing, [e.swipeId]: { text: e.text, thinking: e.thinking } } }))
    })
    api.events.onImagePreview((e) => {
      if (get().chat?.id === e.chatId) set((s) => ({ previews: { ...s.previews, [e.swipeId]: e.dataUrl } }))
    })
    api.events.onImageProgress((e) => {
      const chat = get().chat
      if (chat?.id !== e.chatId) return
      // patch just the one image; every other message keeps its identity
      const messages = chat.messages.map((m) => {
        // its picture, or the last picture of its first-and-last video
        const i = m.swipes.findIndex((s) => s.id === e.swipeId && ((s.image?.id === e.imageId && !s.image.file) || (s.endImage?.id === e.imageId && !s.endImage.file)))
        if (i < 0) return m
        const swipes = [...m.swipes]
        const slot = swipes[i].image?.id === e.imageId ? 'image' : 'endImage'
        swipes[i] = { ...swipes[i], [slot]: { ...swipes[i][slot]!, status: 'running', progress: e.progress } }
        return { ...m, swipes }
      })
      set({ chat: { ...chat, messages } })
    })
    api.events.onVideoProgress((e) => {
      const chat = get().chat
      if (chat?.id !== e.chatId) return
      // patch just the one video; every other message keeps its identity
      const messages = chat.messages.map((m) => {
        const i = m.swipes.findIndex((s) => s.id === e.swipeId && s.image?.video?.id === e.videoId && (s.image.video.status === 'queued' || s.image.video.status === 'running'))
        if (i < 0) return m
        const swipes = [...m.swipes]
        const image = swipes[i].image!
        // the bar moves while the prompt is still being written, so the state stays what the server said it is
        swipes[i] = { ...swipes[i], image: { ...image, video: { ...image.video!, progress: e.progress } } }
        return { ...m, swipes }
      })
      set({ chat: { ...chat, messages } })
    })
    api.events.onVideoPreview((e) => {
      if (get().chat?.id === e.chatId) set((s) => ({ videoPreviews: { ...s.videoPreviews, [e.swipeId]: e.dataUrl } }))
    })
    // a lab session started, renamed, or changed between working, waiting and idle
    api.events.onLabStatus((e) => {
      const old = get().labSessions.find((x) => x.id === e.sessionId)
      const next: LabSessionSummary = { id: e.sessionId, title: e.title, status: e.status, model: e.model, createdAt: old?.createdAt ?? e.updatedAt, updatedAt: e.updatedAt }
      set({ labSessions: [next, ...get().labSessions.filter((x) => x.id !== e.sessionId)].sort((x, y) => y.updatedAt - x.updatedAt) })
    })
    // the lab changed a card: the list is read again, and an editor open on that card is told that its copy is the older one
    api.events.onCharsChanged((e) => {
      void get().refresh().catch(() => undefined)
      if (get().editing?.id === e.id) get().toast(`The lab changed ${e.name}'s card while it is open here. Close the editor without saving and open it again to see the change: saving this copy puts the old text back.`, 'error')
      else get().toast(`The lab changed ${e.name}'s card.`, 'info')
    })
    // a chat or a character was deleted: it leaves the lists at once, and if it was deleted elsewhere (another device, the lab, the
    // audit API) while it is open here, the page goes to the gallery and says why; the page that deleted it leaves on its own
    api.events.onChatDeleted(({ id }) => {
      gone.add(id)
      set({ chats: get().chats.filter((c) => c.id !== id) })
      if (deletedOnThisPage(id) || get().chat?.id !== id) return
      void get().openChat(undefined)
      get().toast('This chat was just deleted elsewhere.', 'info')
    })
    api.events.onCharDeleted(({ id, chats }) => {
      for (const c of chats) gone.add(c)
      const name = get().characters.find((c) => c.id === id)?.name || 'That character'
      set({ characters: get().characters.filter((c) => c.id !== id), chats: get().chats.filter((c) => c.characterId !== id && !chats.includes(c.id)) })
      if (deletedOnThisPage(id)) return
      const st = get()
      if (st.characterPage === id || (st.chat && (st.chat.characterId === id || chats.includes(st.chat.id)))) {
        void st.openChat(undefined)
        st.toast(`${name} was just deleted elsewhere, with their chats.`, 'info')
      }
      if (st.editing?.id === id) st.toast(`${name} was deleted elsewhere while their card is open here: saving it would bring them back.`, 'error')
    })
    api.events.onComfy((comfy) => set({ comfy }))
    api.events.onBalances((balances) => set({ balances }))
    api.events.onSettings((settings) => set({ settings }))
    api.events.onOnboarding((onboarding) => set({ onboarding }))
    api.events.onAutoplay((e) => {
      if (get().chat?.id === e.chatId) void get().play(e.chatId, e.swipeId, e.file)
    })
    // the menu slid out, or the page came back into sight (another tab, the phone unlocked): what was deleted meanwhile drops out
    useStore.subscribe((s, prev) => {
      if (s.navOpen && !prev.navOpen) freshen()
    })
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') freshen()
    })
    audio.onended = () => set({ playing: undefined })
    audio.onerror = () => {
      if (audio.src !== SILENCE) set({ playing: undefined })
    }
    await get().load()
  },

  load: async () => {
    try {
      const api = window.api
      const [settings, keys] = await Promise.all([api.settings.get(), api.keys.status()])
      set({ settings, keys, needsAuth: false })
      void api.screen.status().then((s) => set({ dev: s.dev })).catch(() => undefined)
      ensureEvents() // refused until this device had access; see api.ts
      await get().refresh()
      set({ ready: true })
      void api.comfy.status().then((comfy) => set({ comfy })).catch(() => undefined)
      void api.balances.list().then((balances) => set({ balances })).catch(() => undefined)
      // a server from before first times were kept has no such call: the app does without
      const onboarding = await api.onboarding.get().catch(() => undefined)
      set({ onboarding })
      // nothing to write with yet: neither an OpenRouter key nor a local model server. A new owner is asked the questions of the first start first (ExperienceDialog opens it then).
      if (!asksExperience(onboarding)) get().openKeysIfMissing()
    } catch (e) {
      if (!(e instanceof AuthRequired)) get().toast(errorText(e))
    }
  },

  refresh: () => {
    // one reading at a time; a call during one reads again once it is done, and its caller waits for that
    if (refreshing) {
      refreshAgain = true
      return refreshing
    }
    refreshing = (async () => {
      try {
        do {
          refreshAgain = false
          // the lab's list is not worth failing the app's for
          const [characters, chats, labSessions] = await Promise.all([window.api.chars.list(), window.api.chats.list(), window.api.lab.sessions().catch(() => get().labSessions)])
          const before = get().characters
          set({ characters, chats, labSessions })
          lastRefresh = Date.now()
          // the character whose page is open was deleted (on another device, by the lab): the page goes, and says why
          const page = get().characterPage
          if (!refreshAgain && page && !characters.some((c) => c.id === page)) {
            set({ characterPage: undefined })
            get().toast(`${before.find((c) => c.id === page)?.name || 'That character'} no longer exists: they were deleted.`, 'info')
          }
        } while (refreshAgain)
      } finally {
        refreshing = undefined
      }
    })()
    return refreshing
  },

  openChat: async (id) => {
    get().stopAudio()
    freshen()
    if (!id) return set({ chat: undefined, opening: undefined, characterPage: undefined, chatsOpen: false, startOpen: false, navOpen: false, sceneOpen: false, labOpen: false, modelsOpen: false, rulesOpen: false, stylesOpen: false })
    // the address changes now, with the tap; the chat follows when it has arrived
    set({ opening: id, navOpen: false, sceneOpen: false, labOpen: false, modelsOpen: false, rulesOpen: false, stylesOpen: false })
    try {
      const chat = await window.api.chats.get(id)
      if (get().opening !== id) return // another one was asked for in the meantime
      // deleted since the list was read: it leaves the list, and the page it was tapped on stays
      if (!chat) {
        set({ opening: undefined, chats: get().chats.filter((c) => c.id !== id) })
        get().toast('That chat no longer exists: it was deleted.', 'info')
        return
      }
      // only now is the page the chat was opened from left (the left pane alone, a character's page, the list of chats):
      // until the chat is there that page stays, and the gallery is not shown in between
      set({ chat, opening: undefined, startOpen: false, characterPage: undefined, chatsOpen: false, streaming: {}, directing: {}, previews: {}, videoPreviews: {} })
    } catch (e) {
      if (get().opening === id) set({ opening: undefined })
      throw e
    }
  },

  openCharacter: (id) => {
    get().stopAudio()
    freshen()
    set({ characterPage: id, chatsOpen: false, startOpen: false, chat: undefined, opening: undefined, navOpen: false, sceneOpen: false, labOpen: false, modelsOpen: false, rulesOpen: false, stylesOpen: false })
  },

  openChats: () => {
    get().stopAudio()
    freshen()
    set({ chatsOpen: true, startOpen: false, characterPage: undefined, chat: undefined, opening: undefined, navOpen: false, sceneOpen: false, labOpen: false, modelsOpen: false, rulesOpen: false, stylesOpen: false })
  },

  openStart: () => {
    get().stopAudio()
    freshen()
    set({ startOpen: true, chat: undefined, opening: undefined, characterPage: undefined, chatsOpen: false, navOpen: false, sceneOpen: false, labOpen: false, modelsOpen: false, rulesOpen: false, stylesOpen: false })
  },

  openSettings: (section) => set({ settingsOpen: true, settingsSection: section, navOpen: false, settingsReason: undefined }),

  openKeysIfMissing: () => {
    const { keys, settings } = get()
    if (!keys || !settings || keys.openrouter || settings.local?.url?.trim()) return
    set({
      settingsOpen: true,
      settingsSection: 'connections',
      navOpen: false,
      settingsReason: 'Scene Chat needs somewhere to send its writing: an OpenRouter key, or a model server on this PC. Add one of them here to start.'
    })
  },

  closeSettings: () => {
    // on a phone a section lies one step deeper than the list of sections: closed in the same two steps, so that Back is left where it was (router.ts)
    if (get().settingsSection) set({ settingsSection: undefined })
    set({ settingsOpen: false, settingsReason: undefined })
  },

  openLab: (session) => {
    get().stopAudio()
    set({ labOpen: true, modelsOpen: false, rulesOpen: false, stylesOpen: false, labSession: session, opening: undefined, navOpen: false, sceneOpen: false })
  },

  askLab: (text) => {
    if (get().settingsOpen) get().closeSettings()
    get().openLab(undefined)
    set({ labDraft: text })
  },

  openModels: () => {
    get().stopAudio()
    set({ modelsOpen: true, rulesOpen: false, stylesOpen: false, opening: undefined, navOpen: false, sceneOpen: false })
  },

  openRules: (at) => {
    get().stopAudio()
    set({ rulesOpen: true, rulesAt: at, modelsOpen: false, stylesOpen: false, opening: undefined, navOpen: false, sceneOpen: false })
  },

  openStyles: (style) => {
    get().stopAudio()
    set({ stylesOpen: true, stylePage: style, modelsOpen: false, rulesOpen: false, opening: undefined, navOpen: false, sceneOpen: false })
  },

  newChat: async (characterId, style) => {
    const chat = await get().run(window.api.chats.create(characterId, style))
    if (!chat) return
    get().stopAudio()
    set({ chat, opening: undefined, characterPage: undefined, chatsOpen: false, startOpen: false, streaming: {}, navOpen: false, sceneOpen: false, labOpen: false, modelsOpen: false, rulesOpen: false, stylesOpen: false })
    await get().refresh()
  },

  forkChat: async (messageId, content, generate) => {
    const from = get().chat
    if (!from) return
    const chat = await get().run(window.api.chats.fork(from.id, messageId, content, generate))
    if (!chat) return
    get().stopAudio()
    set({ chat, opening: undefined, characterPage: undefined, chatsOpen: false, startOpen: false, streaming: {}, previews: {}, navOpen: false, sceneOpen: false, labOpen: false, modelsOpen: false, rulesOpen: false, stylesOpen: false })
    get().toast('Branched into a new chat. The original is unchanged.', 'info')
    await get().refresh()
  },

  saveSettings: async (patch) => {
    const settings = await window.api.settings.save(patch)
    set({ settings })
  },

  play: async (chatId, swipeId, file) => {
    const { playing } = get()
    if (playing?.swipeId === swipeId) return get().stopAudio()
    get().stopAudio()
    set({ playing: { swipeId, loading: !file } })
    try {
      const rel = file ?? (await window.api.audio.ensure(chatId, swipeId))
      if (get().playing?.swipeId !== swipeId) return
      audio.src = chatMedia(chatId, rel)
      set({ playing: { swipeId, loading: false } })
      await audio.play()
    } catch (e) {
      // AbortError = playback was deliberately stopped or replaced before it began; not a failure
      if (e instanceof DOMException && e.name === 'AbortError') return
      set({ playing: undefined })
      // the browser blocked auto-play (no tap yet on this device): the reply is still cached
      if (e instanceof DOMException && e.name === 'NotAllowedError') return get().toast('Tap ▶ to hear the reply', 'info')
      get().toast(errorText(e))
    }
  },

  stopAudio: () => {
    audio.pause()
    audio.removeAttribute('src')
    set({ playing: undefined })
  }
}))

import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, Bell, Bookmark, Brain, ChevronRight, EyeOff, FlaskConical, FolderOpen, Image as ImageIcon, LifeBuoy, PenLine, Plug, Smartphone, User, Video, Volume2, X, type LucideIcon } from 'lucide-react'
import { PRESET_IMAGE_KEYS, PRESET_TEXT_KEYS, type PresetSection } from '../../../shared/presets'
import type { ComfyModelLists, ElevenModel, LocalServerInfo, ORModel, Settings, SoundWorkflowInfo, VideoWorkflowInfo } from '../../../shared/types'
import { errorText } from '../lib'
import { useStore } from '../store'
import { useLayout } from '../useMobile'
import NotificationsTab from './NotificationsTab'
import PresetsTab from './PresetsTab'
import ConnectionsSection from './settings/ConnectionsSection'
import DevicesSection from './settings/DevicesSection'
import ImagesSection from './settings/ImagesSection'
import LabSection, { saveLab, useLabForm } from './settings/LabSection'
import { isSection, type SectionId, type SettingsForm } from './settings/parts'
import { ModelsSection, PersonaSection, WritingSection } from './settings/StorySections'
import { PrivateSection } from './settings/PrivateSection'
import VideoSection from './settings/VideoSection'
import VoiceSection from './settings/VoiceSection'
import HelpSection from './settings/HelpSection'
import Hint, { HintButton } from './Hint'

/**
 * Settings: one form in sections, listed on the left in groups by what they are about (the story,
 * what is seen and heard, the lab, the app itself). Nothing is saved until Save, except API keys,
 * which are saved where they are typed. The lab's own settings are a section here like any other.
 *
 * The section shown is in the address (?settings=<section>), so a link or a reload lands on it. On
 * a phone the list of sections is a screen of its own, and a section is one step deeper (router.ts).
 *
 * The sections are written for someone who knows what they want from a story and its pictures, and
 * not how the models behind them work: each setting says what it does in a line, and what belongs
 * to a model rather than to taste is folded away under "Advanced".
 */

interface SectionInfo {
  id: SectionId
  label: string
  blurb: string
  icon: LucideIcon
}
const GROUPS: { title: string; items: SectionInfo[] }[] = [
  {
    title: 'Your stories',
    items: [
      { id: 'writing', label: 'Writing', blurb: 'How long replies are, your own rules, ground rules', icon: PenLine },
      { id: 'models', label: 'Story models', blurb: 'Which AI writes the replies and which directs the scenes', icon: Brain },
      { id: 'persona', label: 'You', blurb: 'Who you are in the stories, and how you look in them', icon: User },
      { id: 'private', label: 'Public & private', blurb: 'What you keep from moderated models, and what this device hides', icon: EyeOff }
    ]
  },
  {
    title: 'Pictures, video and sound',
    items: [
      { id: 'images', label: 'Pictures', blurb: 'How a picture is framed, how large it is, and what draws it', icon: ImageIcon },
      { id: 'video', label: 'Video', blurb: 'Setting a picture in motion', icon: Video },
      { id: 'voice', label: 'Voice & sound', blurb: 'Replies read aloud, and sound for videos', icon: Volume2 },
      { id: 'presets', label: 'Presets', blurb: 'Save a whole setup of models under a name, and switch between setups', icon: Bookmark }
    ]
  },
  {
    title: 'Help with models',
    items: [{ id: 'lab', label: 'Lab', blurb: 'The assistant that finds, tests and sets up models for you', icon: FlaskConical }]
  },
  {
    title: 'This app',
    items: [
      { id: 'connections', label: 'Accounts & connections', blurb: 'Your keys for online services, ComfyUI, and models on this PC', icon: Plug },
      { id: 'devices', label: 'Phone & other devices', blurb: 'Open Scene Chat from another device on your network', icon: Smartphone },
      { id: 'notify', label: 'Notifications', blurb: 'Be told when a reply is ready', icon: Bell },
      { id: 'help', label: 'Help & guides', blurb: 'Setup guides, how much the app explains, and the hint cards', icon: LifeBuoy }
    ]
  }
]
const ALL = GROUPS.flatMap((g) => g.items)
const FIRST: SectionId = 'writing'

export default function SettingsDialog(): React.JSX.Element {
  const { settings, keys, comfy, settingsSection, settingsReason, set, saveSettings, closeSettings, toast } = useStore()
  const phone = useLayout() === 'phone'
  // a phone with no section named shows the list of them; anything wider always shows a section beside the list
  const section: SectionId | undefined = isSection(settingsSection) ? settingsSection : phone ? undefined : FIRST
  const info = ALL.find((x) => x.id === section)
  const go = (id: SectionId): void => set({ settingsSection: id })

  const [s, setS] = useState<Settings>(settings!)
  /** The form as it was opened (or last told that something outside it was saved): what "unsaved" is measured against. */
  const opened = useRef(JSON.stringify(settings))
  const up = <K extends keyof Settings>(k: K, patch: Partial<Settings[K]>): void => setS((p) => ({ ...p, [k]: { ...(p[k] as object), ...patch } }))
  const lab = useLabForm()

  // replies update the model history on the server while the app is open: start from fresh values
  useEffect(() => {
    window.api.settings
      .get()
      .then((fresh) => {
        const modelHistory = fresh.openrouter.modelHistory ?? []
        setS((p) => ({ ...p, openrouter: { ...p.openrouter, modelHistory } }))
        // not a change of the owner's: the form is still as it was opened
        const was = JSON.parse(opened.current) as Settings
        opened.current = JSON.stringify({ ...was, openrouter: { ...was.openrouter, modelHistory } })
      })
      .catch(() => undefined)
  }, [])

  // ---- what there is to pick from
  const [orModels, setOrModels] = useState<ORModel[]>([])
  const [elModels, setElModels] = useState<ElevenModel[]>([])
  const [comfyLists, setComfyLists] = useState<ComfyModelLists | undefined>()
  const [videoWorkflows, setVideoWorkflows] = useState<VideoWorkflowInfo[]>([])
  const [soundWorkflows, setSoundWorkflows] = useState<SoundWorkflowInfo[]>([])
  useEffect(() => {
    window.api.openrouter.models().then(setOrModels).catch(() => undefined)
    window.api.video.workflows().then(setVideoWorkflows).catch(() => undefined)
    window.api.sound.workflows().then(setSoundWorkflows).catch(() => undefined)
  }, [])
  useEffect(() => {
    if (keys?.eleven) window.api.eleven.models().then(setElModels).catch(() => undefined)
  }, [keys?.eleven])
  const loadComfy = (): void => {
    window.api.comfy.models().then(setComfyLists).catch(() => setComfyLists(undefined))
  }
  useEffect(() => {
    if (comfy.online && !comfyLists) loadComfy()
  }, [comfy.online]) // eslint-disable-line react-hooks/exhaustive-deps

  // ---- the local model server: what answers at the address in the form (saved or not)
  const [localInfo, setLocalInfo] = useState<LocalServerInfo | null | undefined>() // null = asked, and nothing answered
  const [localBusy, setLocalBusy] = useState(false)
  const askLocal = (url: string): void => {
    if (!url.trim()) return setLocalInfo(undefined)
    setLocalBusy(true)
    window.api.local
      .inspect(url)
      .then(setLocalInfo)
      .catch(() => setLocalInfo(null))
      .finally(() => setLocalBusy(false))
  }
  useEffect(() => {
    askLocal(settings?.local?.url ?? '')
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const findLocal = async (): Promise<void> => {
    setLocalBusy(true)
    try {
      const found = await window.api.local.detect()
      if (!found.length) return toast('No model server answers at the usual addresses on this desktop. Start it (in LM Studio: the server under Developer), or type its address.', 'info')
      // the one with models to offer, if there are several
      const best = found.find((x) => x.models.length) ?? found[0]
      up('local', { url: best.url })
      setLocalInfo(best)
    } catch (e) {
      toast(errorText(e))
    } finally {
      setLocalBusy(false)
    }
  }
  // the pickers offer what the address in the form has, before it is saved
  const pickable = localInfo ? [...localInfo.models, ...orModels.filter((m) => !m.local)] : orModels

  /** A preset was applied: what it set replaces those values in the form, so that Save does not put the old models back. */
  const presetApplied = (saved: Settings, sections: PresetSection[]): void => {
    const only = <T extends object>(from: T, pick: readonly (keyof T)[]): Partial<T> => Object.fromEntries(pick.map((k) => [k, from[k]])) as Partial<T>
    setS((p) => ({
      ...p,
      openrouter: sections.includes('text') ? { ...p.openrouter, ...only(saved.openrouter, PRESET_TEXT_KEYS), modelHistory: saved.openrouter.modelHistory } : p.openrouter,
      comfy: sections.includes('image') ? { ...p.comfy, ...only(saved.comfy, PRESET_IMAGE_KEYS) } : p.comfy,
      video: sections.includes('video') ? saved.video : p.video
    }))
    if (sections.includes('video')) window.api.video.workflows().then(setVideoWorkflows).catch(() => undefined)
  }

  const f: SettingsForm = {
    s,
    setS,
    up,
    pickable,
    comfyLists,
    loadComfy,
    videoWorkflows,
    soundWorkflows,
    elModels,
    local: { info: localInfo, busy: localBusy, ask: askLocal, find: findLocal, forget: () => setLocalInfo(undefined) },
    lab,
    go
  }

  const unsaved = lab.dirty || JSON.stringify(s) !== opened.current
  const [saving, setSaving] = useState(false)
  const save = async (): Promise<void> => {
    setSaving(true)
    try {
      await saveSettings(s)
      await saveLab(lab)
      toast('Settings saved', 'info')
      closeSettings()
    } catch (e) {
      // the form stays open with what was typed: what is wrong is said, and can be put right
      toast(errorText(e))
      setSaving(false)
    }
  }

  // what a section needs before it can do its work, as a dot on its name
  const needs: Partial<Record<SectionId, string>> = {}
  if (!keys?.openrouter && !s.local?.url?.trim()) needs.connections = 'Nothing to write with yet: add an OpenRouter key or a model server'
  else if (!comfy.online) needs.connections = 'ComfyUI is not running'
  if (lab.setup && !lab.config?.orchestratorModel) needs.lab = 'No model picked to run the lab yet'

  const nav = (
    <nav className="set-nav" aria-label="Settings sections">
      {GROUPS.map((g) => (
        <div key={g.title} className="set-group">
          <div className="set-group-title">{g.title}</div>
          {g.items.map((x) => (
            <button key={x.id} className={`set-item ${section === x.id ? 'active' : ''}`} aria-current={section === x.id ? 'true' : undefined} onClick={() => go(x.id)}>
              <x.icon size={16} />
              <span className="set-item-text">
                <span className="set-item-label">
                  {x.label}
                  {needs[x.id] && <span className="set-dot" title={needs[x.id]} />}
                </span>
                <span className="set-item-blurb">{x.blurb}</span>
              </span>
              <ChevronRight size={15} className="set-item-go" />
            </button>
          ))}
        </div>
      ))}
    </nav>
  )

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && closeSettings()}>
      <div className={`modal settings ${phone ? (section ? 'in-section' : 'in-list') : ''}`}>
        <header className="modal-head">
          {phone && section && (
            <button className="icon-btn ghost" aria-label="All settings" onClick={() => set({ settingsSection: undefined })}>
              <ArrowLeft size={18} />
            </button>
          )}
          <h2>{phone && info ? info.label : 'Settings'}</h2>
          <button className="icon-btn ghost" aria-label="Close" onClick={closeSettings}>
            <X size={18} />
          </button>
        </header>

        <div className="set-body">
          {(!phone || !section) && nav}
          {section && info && (
            <div className="set-pane" key={section}>
              <div className="set-pane-head">
                <div className="set-pane-title">
                  {!phone && <h3>{info.label}</h3>}
                  <HintButton id={`settings.${section}`} />
                </div>
                <p className="muted">{info.blurb}.</p>
              </div>
              {settingsReason && section === 'connections' && <p className="set-reason">{settingsReason}</p>}
              <Hint id={`settings.${section}`} />
              {section === 'writing' && <WritingSection f={f} />}
              {section === 'models' && <ModelsSection f={f} />}
              {section === 'persona' && <PersonaSection f={f} />}
              {section === 'private' && <PrivateSection f={f} />}
              {section === 'images' && <ImagesSection f={f} />}
              {section === 'video' && <VideoSection f={f} />}
              {section === 'voice' && <VoiceSection f={f} />}
              {section === 'presets' && <PresetsTab form={s} onApplied={presetApplied} />}
              {section === 'lab' && <LabSection f={f} />}
              {section === 'connections' && <ConnectionsSection f={f} />}
              {section === 'devices' && <DevicesSection />}
              {section === 'notify' && <NotificationsTab value={s.notifications} onChange={(patch) => up('notifications', patch)} />}
              {section === 'help' && <HelpSection />}
            </div>
          )}
        </div>

        <footer className="modal-foot">
          <button className="btn ghost set-data" onClick={() => void window.api.app.openData()} title="Opens the folder with your characters, chats and settings, on the desktop">
            <FolderOpen size={15} /> <span>Data folder</span>
          </button>
          <div className="spacer" />
          {unsaved && <span className="set-unsaved">Not saved yet</span>}
          <button className="btn" onClick={closeSettings}>
            {unsaved ? 'Discard' : 'Close'}
          </button>
          <button className="btn primary" disabled={saving || !unsaved} onClick={() => void save()}>
            Save
          </button>
        </footer>
      </div>
    </div>
  )
}

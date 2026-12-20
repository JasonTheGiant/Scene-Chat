import { useEffect, useState } from 'react'
import { BookOpen, Check as CheckIcon, ExternalLink, RefreshCw, Search } from 'lucide-react'
import { comfyNote } from '../../comfyNote'
import { useStore } from '../../store'
import { Check, Field, Fold, KeyInput, type SettingsForm } from './parts'

/** A page of the service's own site, opened in a new tab. */
type Link = { label: string; href: string }

/**
 * A service or a program the app works with: what it is for, whether it is there, and what it needs;
 * under that, its own pages (where to get a key, where to download it) and the setup guide of docs/guides.
 */
function Card({ title, what, state, links = [], guide, children }: { title: string; what: string; state: { text: string; tone: 'ok' | 'off' | 'warn' }; links?: Link[]; guide?: string; children: React.ReactNode }): React.JSX.Element {
  const { set } = useStore()
  return (
    <section className="conn">
      <div className="conn-head">
        <h4>{title}</h4>
        <span className={`conn-state ${state.tone}`}>{state.text}</span>
      </div>
      <p className="muted small">{what}</p>
      {(links.length > 0 || guide) && (
        <div className="conn-links">
          {links.map((l) => (
            <a key={l.href} className="conn-link" href={l.href} target="_blank" rel="noopener noreferrer" title={l.href}>
              {l.label} <ExternalLink size={12} />
            </a>
          ))}
          {guide && (
            <button type="button" className="conn-link" onClick={() => set({ guideOpen: guide })} title="Step by step, in the app">
              <BookOpen size={12} /> Setup guide
            </button>
          )}
        </div>
      )}
      {children}
    </section>
  )
}

/**
 * The Comfy Desktop program in Settings: whether it is there (asked a moment after the path stops
 * changing), and Find, which fills the path with the first place it is found and offers the others.
 */
function useLauncher(path: string, set: (path: string) => void) {
  const [found, setFound] = useState<boolean | undefined>()
  const [others, setOthers] = useState<string[]>([])
  const [none, setNone] = useState(false)
  const [looking, setLooking] = useState(false)
  useEffect(() => {
    setFound(undefined)
    if (!path.trim()) return
    let live = true
    const t = setTimeout(() => void window.api.comfy.launcherExists(path).then((ok) => live && setFound(ok), () => undefined), 300)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [path])
  const find = async (): Promise<void> => {
    setLooking(true)
    setNone(false)
    try {
      const all = await window.api.comfy.findLauncher()
      if (!all.length) return setNone(true)
      const keep = all.includes(path) ? path : all[0]
      set(keep)
      setOthers(all.filter((p) => p !== keep))
    } finally {
      setLooking(false)
    }
  }
  return { found, others: others.filter((p) => p !== path), none, looking, find }
}

/** The background command in Settings, filled in from how Comfy Desktop starts its ComfyUI on this PC. */
function useFromDesktop(set: (command: string, dir: string) => void) {
  const [looking, setLooking] = useState(false)
  const [filled, setFilled] = useState(false)
  const [none, setNone] = useState(false)
  const fill = async (): Promise<void> => {
    setLooking(true)
    setNone(false)
    setFilled(false)
    try {
      const got = await window.api.comfy.fromDesktop()
      if (!got) return setNone(true)
      set(got.command, got.dir)
      setFilled(true)
    } finally {
      setLooking(false)
    }
  }
  return { looking, filled, none, fill }
}

/**
 * Everything the app reaches out to, in one place: the services it has a key for, ComfyUI, and a
 * model server on this PC. Keys are saved by themselves, at once; the addresses are saved with the
 * rest of the form.
 */
export default function ConnectionsSection({ f }: { f: SettingsForm }): React.JSX.Element {
  const { s, up, local, lab } = f
  const { keys, comfy, run } = useStore()
  const launcher = useLauncher(s.comfy.launcherPath, (launcherPath) => up('comfy', { launcherPath }))
  const desktop = useFromDesktop((backgroundCommand, backgroundDir) => up('comfy', { backgroundCommand, backgroundDir }))
  const background = s.comfy.startWith === 'background'
  const canStart = background ? !!s.comfy.backgroundCommand.trim() : !!launcher.found
  // the first switch to the background fills the command in by itself, when there is none yet
  const pickStart = (startWith: 'desktop' | 'background'): void => {
    up('comfy', { startWith })
    if (startWith === 'background' && !s.comfy.backgroundCommand.trim()) void desktop.fill()
  }
  const serverSet = !!s.local?.url?.trim()
  const serverName = local.info?.kind === 'lmstudio' ? 'LM Studio' : local.info?.kind === 'ollama' ? 'Ollama' : 'A model server'
  return (
    <>
      <p className="muted small">Everything runs on this desktop. These are the things it works with: two online services you pay per use, and the programs on this PC that make pictures and can run language models.</p>

      <Card
        title="OpenRouter"
        what="An online service that runs the language models: the writer, the director, and the lab. One key gives you hundreds of models; you pay it for what you use. Not needed if every model you pick runs on this PC."
        state={keys?.openrouter ? { text: 'Key saved', tone: 'ok' } : serverSet ? { text: 'No key (optional)', tone: 'off' } : { text: 'Needs a key', tone: 'warn' }}
        links={[
          { label: 'Get a key', href: 'https://openrouter.ai/settings/keys' },
          { label: 'Add credits', href: 'https://openrouter.ai/settings/credits' }
        ]}
        guide="openrouter"
      >
        <KeyInput name="openrouter" label="API key" help="sk-or-v1-…" />
      </Card>

      <Card
        title="ComfyUI"
        what="The program on this PC that makes the pictures, the videos and the sound. Scene Chat sends it the work and shows you the results."
        state={comfy.online ? { text: `Connected${comfy.device ? ` · ${comfy.device}` : ''}`, tone: 'ok' } : { text: 'Not running', tone: 'warn' }}
        links={[
          { label: 'Download Comfy Desktop', href: 'https://comfy.org/download' },
          { label: 'Install instructions', href: 'https://docs.comfy.org/installation/desktop/install' }
        ]}
        guide="comfyui"
      >
        <div className="row gap-sm conn-actions">
          {!comfy.online && canStart && (
            <button className="btn small" disabled={comfy.starting} onClick={() => void run(window.api.comfy.launch())}>
              {comfy.starting ? (comfy.waiting === 'installing' ? 'Waiting for Comfy Desktop…' : 'Starting…') : background ? 'Start ComfyUI' : comfy.needsInstall ? 'Open Comfy Desktop' : 'Start Comfy Desktop'}
            </button>
          )}
          <button className="btn small ghost" onClick={f.loadComfy} disabled={!comfy.online} title="Read again which models ComfyUI has">
            <RefreshCw size={13} /> Read its models again
          </button>
        </div>
        {(() => {
          const note = comfyNote(comfy)
          return note && <p className={`setup-note ${note.warn ? 'warn' : ''}`}>{note.text}</p>
        })()}
        <Field
          block
          label="How Scene Chat starts it"
          hint={
            background
              ? 'ComfyUI runs with no window, so it also works while the PC waits at the Windows sign-in screen. Comfy Desktop still opens as usual; while it is open, Scene Chat uses its ComfyUI and starts none of its own.'
              : 'Scene Chat opens the Comfy Desktop program. It has a window, so someone has to be signed in to Windows.'
          }
        >
          <div className="segmented" role="group" aria-label="How Scene Chat starts ComfyUI">
            {(['desktop', 'background'] as const).map((c) => (
              <button key={c} type="button" className={s.comfy.startWith === c ? 'active' : ''} aria-pressed={s.comfy.startWith === c} onClick={() => pickStart(c)}>
                {c === 'desktop' ? 'Comfy Desktop' : 'In the background'}
              </button>
            ))}
          </div>
        </Field>
        {background && (
          <Field block label="ComfyUI on this PC" hint="Scene Chat starts the ComfyUI that Comfy Desktop installed, with the same models and folders.">
            <div className="row gap-sm">
              <button className="btn" disabled={desktop.looking} onClick={() => void desktop.fill()} title="Read how Comfy Desktop starts its ComfyUI, from its own records on this PC">
                <Search size={15} /> Fill in from Comfy Desktop
              </button>
            </div>
            {desktop.filled && (
              <em className="ok">
                <CheckIcon size={12} /> Filled in from Comfy Desktop
              </em>
            )}
            {desktop.none && <em className="hint warn">Comfy Desktop's records were not found on this PC. Install and open Comfy Desktop once, or write the command below yourself.</em>}
            {!s.comfy.backgroundCommand.trim() && !desktop.none && <em className="hint warn">Not set yet.</em>}
            <Fold title="The command" summary={s.comfy.backgroundCommand.trim() ? 'set' : 'not set'}>
              <Field block label="Command" hint="The program and what it is given, as you would type it in a terminal. Its output goes to comfyui-background.log in Scene Chat's data folder.">
                <textarea className="input mono" rows={4} spellCheck={false} value={s.comfy.backgroundCommand} onChange={(e) => up('comfy', { backgroundCommand: e.target.value })} />
              </Field>
              <Field label="In the folder">
                <input className="input mono" spellCheck={false} value={s.comfy.backgroundDir} onChange={(e) => up('comfy', { backgroundDir: e.target.value })} />
              </Field>
            </Fold>
          </Field>
        )}
        {!background && (
        <Field block label="Comfy Desktop on this PC" hint="The program Scene Chat starts when ComfyUI is not running.">
          <div className="row gap-sm">
            <input
              className="input mono"
              placeholder="C:\…\ComfyUI.exe"
              spellCheck={false}
              value={s.comfy.launcherPath}
              onChange={(e) => up('comfy', { launcherPath: e.target.value })}
            />
            <button className="btn" disabled={launcher.looking} onClick={() => void launcher.find()} title="Look for Comfy Desktop where it is usually installed, and for a copy that is running">
              <Search size={15} /> Find
            </button>
          </div>
          {launcher.found && (
            <em className="ok">
              <CheckIcon size={12} /> Found
            </em>
          )}
          {s.comfy.launcherPath.trim() && launcher.found === false && <em className="hint warn">There is no program at this path.</em>}
          {launcher.none && <em className="hint warn">Not found in the usual places. Start Comfy Desktop once and press Find again, or paste where it is.</em>}
          {launcher.others.length > 0 && (
            <span className="muted small">
              Also found:{' '}
              {launcher.others.map((p) => (
                <button key={p} className="link-btn mono" onClick={() => up('comfy', { launcherPath: p })}>
                  {p}
                </button>
              ))}
            </span>
          )}
        </Field>
        )}
        {canStart && (
          <>
            <Check
              checked={s.comfy.autoStart}
              onChange={(autoStart) => up('comfy', { autoStart })}
              label="Start it by itself"
              hint="When Scene Chat starts, and whenever a picture, video or sound needs ComfyUI while it is not running: the picture then waits for it instead of failing. The first start takes a minute or so."
            />
            {s.comfy.autoStart && !background && (
              <Check
                checked={s.comfy.startMinimized}
                onChange={(startMinimized) => up('comfy', { startMinimized })}
                label="Keep its window minimized"
                hint="Only when it starts by itself; the Start button shows the window."
              />
            )}
          </>
        )}
        <Fold title="Where it is" summary={s.comfy.url}>
          <Field label="Address">
            <input className="input mono" value={s.comfy.url} onChange={(e) => up('comfy', { url: e.target.value })} />
          </Field>
        </Fold>
      </Card>

      <Card
        title="Civitai"
        what="A site where picture and video models and their add-ons (LoRAs) are shared, many of them only there. The lab searches it without a token, but Civitai refuses many downloads, adult models among them, unless you are signed in: that is what this token is for. It comes with a free Civitai account."
        state={lab.setup?.civitaiToken ? (lab.token === '' ? { text: 'Removed on Save', tone: 'warn' } : { text: 'Token saved', tone: 'ok' }) : lab.token ? { text: 'Saved on Save', tone: 'off' } : { text: 'Not set: lab downloads limited', tone: 'warn' }}
        links={[{ label: 'Get a token', href: 'https://civitai.com/user/account' }]}
        guide="civitai"
      >
        <Field block label="API token">
          <div className="row gap-sm">
            <input
              className="input"
              type="password"
              autoComplete="off"
              placeholder={lab.setup?.civitaiToken ? '•••••••• (enter a new token to replace it)' : 'Paste the token'}
              value={lab.token ?? ''}
              onChange={(e) => lab.setToken(e.target.value || undefined)}
            />
            {lab.setup?.civitaiToken && (
              <button className="btn ghost" onClick={() => lab.setToken(lab.token === '' ? undefined : '')}>
                {lab.token === '' ? 'Keep it' : 'Clear'}
              </button>
            )}
          </div>
        </Field>
      </Card>

      <Card
        title="A model server on this PC"
        what="Optional. A program such as Ollama or LM Studio that runs language models you download, so that writing costs nothing and never leaves your PC. Its models then appear in every model list. The lab can set Ollama up for you."
        state={!serverSet ? { text: 'Not used', tone: 'off' } : local.info ? { text: `${serverName} answers`, tone: 'ok' } : local.info === null ? { text: 'Nothing answers there', tone: 'warn' } : { text: local.busy ? 'Asking…' : 'Not checked', tone: 'off' }}
        links={[
          { label: 'Ollama', href: 'https://ollama.com/download' },
          { label: 'LM Studio', href: 'https://lmstudio.ai' }
        ]}
        guide="local-models"
      >
        <Field block label="Address" hint="As seen from this desktop.">
          <div className="row gap-sm">
            <input
              className="input mono"
              placeholder="http://127.0.0.1:1234"
              value={s.local?.url ?? ''}
              spellCheck={false}
              onChange={(e) => {
                up('local', { url: e.target.value })
                local.forget()
              }}
              onBlur={(e) => local.ask(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && local.ask(e.currentTarget.value)}
            />
            <button className="btn" disabled={local.busy} onClick={() => void local.find()} title="Look for a model server at the usual addresses on this desktop">
              <Search size={15} /> Find
            </button>
          </div>
          {serverSet && local.info && (
            <em className="ok">
              <CheckIcon size={12} />{' '}
              {local.info.models.length
                ? `${local.info.models.length} model${local.info.models.length === 1 ? '' : 's'}, now in the model lists`
                : local.info.kind === 'ollama'
                  ? 'It has no models yet: pull one there, or ask the lab to fetch one'
                  : 'It lists no models yet: download or load one there'}
            </em>
          )}
          {serverSet && local.info === null && <em className="hint warn">Is the server started, and is this its address?</em>}
        </Field>
        {serverSet && (
          <>
            <Check
              checked={s.local.shareGpu}
              onChange={(shareGpu) => up('local', { shareGpu })}
              label="It uses the same graphics card as ComfyUI"
              hint="The two then take turns: each clears its memory before the other works, which costs a moment at every handover. Without it they do not fit on one card together. Turn it off if the model server runs on another machine, another card, or the processor."
            />
            <KeyInput name="local" label="Server key" help="only if your server asks for one" />
            <p className="muted small">
              Give a local model room to read: a character card with the conversation and the director's instructions is long, and a model loaded with too little context quietly loses the beginning. 16k or more is a good start.
            </p>
          </>
        )}
      </Card>

      <Card
        title="ElevenLabs"
        what="An online service that reads replies aloud in a voice you pick for each character. Optional: a speech model on this PC can read instead (Voice & sound)."
        state={keys?.eleven ? { text: 'Key saved', tone: 'ok' } : { text: 'Not used', tone: 'off' }}
        links={[
          { label: 'Get a key', href: 'https://elevenlabs.io/app/developers/api-keys' },
          { label: 'Plans', href: 'https://elevenlabs.io/pricing' }
        ]}
        guide="elevenlabs"
      >
        <KeyInput name="eleven" label="API key" help="xi-api-key" />
      </Card>
    </>
  )
}

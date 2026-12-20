import { readFile } from 'node:fs/promises'
import * as comfy from '../server/comfy'
import * as local from '../server/local'
import { getKey, getSettings, setKey } from '../server/store'
import { token } from './civitai'
import { downloadText, type LabItemEvent, type LabProgressEvent } from '../shared/lab'
import { briefFile, DEFAULT_CONFIG, type LabConfig, labDir, loadConfig, saveConfig, ticketsDir } from './config'
import { type ModelFacts, modelFacts } from './models'
import * as sessions from './session'
// the names of the files this writes follow the screen's ratings, as in the app (server/screenfiles.ts)
import '../server/screenfiles'
import { listTickets } from './tickets'

const HELP = `Scene Chat lab: an orchestrator model that downloads, validates and test-renders through tools.

  npm run lab -- run "<goal>" [--model <id>] [--steps <n>] [--quiet]
  npm run lab -- run --goal-file <path>          the goal from a text file
  npm run lab -- check                           is everything in place?
  npm run lab -- config                          show the settings
  npm run lab -- config <name> <value>           change one (orchestratorModel, visionModel, clerkModel, civitaiHost, civitaiAdult true/false, modelsDir, maxSteps, maxRenders, skipProviders as a comma-separated list)
  npm run lab -- key civitai                     store the Civitai API token (typed hidden, encrypted like the other keys)
  npm run lab -- tickets                         change requests filed for the engineer

Sessions, notes and the brief live in ${labDir()}. The same sessions are in the app, under Lab.
Standing preferences for the orchestrator go in ${briefFile()}`

/** Reads a secret without echoing it (or from a pipe). */
function readSecret(prompt: string): Promise<string> {
  const stdin = process.stdin
  if (!stdin.isTTY) {
    return new Promise((resolve) => {
      let s = ''
      stdin.on('data', (d) => (s += d)).on('end', () => resolve(s.trim()))
    })
  }
  process.stdout.write(prompt)
  return new Promise((resolve, reject) => {
    let s = ''
    stdin.setRawMode(true)
    stdin.resume()
    stdin.setEncoding('utf8')
    const done = (): void => {
      stdin.setRawMode(false)
      stdin.pause()
      stdin.off('data', onData)
      process.stdout.write('\n')
    }
    const onData = (chunk: string): void => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') return done(), resolve(s.trim())
        if (ch === '\u0003') return done(), reject(new Error('Cancelled'))
        if (ch === '\u0008' || ch === '\u007f') s = s.slice(0, -1)
        else s += ch
      }
    }
    stdin.on('data', onData)
  })
}

async function check(): Promise<boolean> {
  const config = await loadConfig()
  const settings = await getSettings()
  let ok = true
  const line = (good: boolean | 'warn', text: string): void => {
    if (good === false) ok = false
    console.log(`${good === true ? '  ok  ' : good === 'warn' ? ' warn ' : ' FAIL '} ${text}`)
  }
  const status = await comfy.status(settings)
  line(status.online, status.online ? `ComfyUI at ${settings.comfy.url} (${status.device ?? 'device unknown'})` : `ComfyUI is not reachable at ${settings.comfy.url}: start Comfy Desktop`)
  // with every model of the lab on the owner's own hardware, no OpenRouter key is needed
  const allLocal = [config.orchestratorModel, config.visionModel || config.orchestratorModel, config.clerkModel || config.orchestratorModel].every((m) => m === 'local' || m.startsWith('local:') || m.startsWith('comfy:'))
  line((await getKey('openrouter')) ? true : allLocal ? 'warn' : false, 'OpenRouter key (set in the app: Settings → Accounts & connections)')
  if (settings.local?.url?.trim()) {
    const server = await local.server(true)
    line(server ? true : 'warn', server ? `Local model server at ${server.url} (${server.kind}): ${server.models.length} models` : `The local model server at ${settings.local.url} does not answer`)
  }
  line((await token()) ? true : 'warn', 'Civitai API token (needed for downloads): npm run lab -- key civitai')

  const facts = new Map<string, ModelFacts | undefined>()
  const factsOf = async (id: string): Promise<ModelFacts | undefined> => {
    if (!facts.has(id)) facts.set(id, await modelFacts(id).catch(() => undefined))
    return facts.get(id)
  }
  if (!config.orchestratorModel) line(false, 'orchestratorModel is not set: npm run lab -- config orchestratorModel <openrouter id>')
  else {
    const f = await factsOf(config.orchestratorModel)
    if (!f) line('warn', `orchestratorModel ${config.orchestratorModel}: not in ${config.orchestratorModel.startsWith('local:') ? "the local server's" : "OpenRouter's"} listing (could not verify)`)
    else if (f.assumed) line('warn', `orchestratorModel ${config.orchestratorModel}: the local server does not say whether it calls tools (the first turn shows it)`)
    else {
      line(f.tools, `orchestratorModel ${config.orchestratorModel}: ${f.tools ? 'supports tool calling' : 'does NOT support tool calling'}`)
      if (f.moderated) line('warn', `orchestratorModel ${config.orchestratorModel} is routed through provider-side moderation`)
    }
  }
  const vision = config.visionModel || config.orchestratorModel
  if (vision === 'local') line(true, 'visionModel local: images are described by the text encoder in ComfyUI and do not leave this PC')
  else if (vision) {
    const f = await factsOf(vision)
    if (!f) line('warn', `visionModel ${vision}: not in ${vision.startsWith('local:') ? "the local server's" : "OpenRouter's"} listing (could not verify)`)
    else if (f.assumed) line('warn', `visionModel ${vision}: the local server does not say whether it accepts images (ask_image shows it)`)
    else {
      line(f.images, `visionModel ${vision}: ${f.images ? 'accepts images' : 'does NOT accept images: set visionModel to one that does, or to "local"'}`)
      if (f.moderated) line('warn', `visionModel ${vision} is routed through provider-side moderation`)
    }
  }
  return ok
}

const NUMERIC: (keyof LabConfig)[] = ['maxSteps', 'maxRenders', 'trialAskMinutes']

async function main(): Promise<number> {
  const [cmd, ...rest] = process.argv.slice(2)
  const flag = (name: string): string | undefined => {
    const i = rest.indexOf(`--${name}`)
    return i >= 0 ? rest.splice(i, 2)[1] : undefined
  }
  const has = (name: string): boolean => {
    const i = rest.indexOf(`--${name}`)
    if (i >= 0) rest.splice(i, 1)
    return i >= 0
  }

  if (cmd === 'run') {
    const model = flag('model')
    const steps = flag('steps')
    const goalFile = flag('goal-file')
    const quiet = has('quiet')
    const goal = (goalFile ? await readFile(goalFile, 'utf8') : rest.join(' ')).trim()
    if (!goal) throw new Error('Give the goal: npm run lab -- run "<goal>"')
    {
      const session = await sessions.createSession()
      const cut = (s: string | undefined, n: number): string => ((s ?? '').length > n ? `${s!.slice(0, n)}…` : (s ?? ''))
      let failed = false
      let downloadShown = 0
      sessions.listeners.add((channel, payload) => {
        // a download: a line every ten seconds, and one when everything has arrived
        if (channel === 'lab:progress') {
          const d = (payload as LabProgressEvent).download
          if (!d || (Date.now() - downloadShown < 10_000 && d.received < d.total)) return
          downloadShown = Date.now()
          const t = downloadText(d)
          return console.log(`  ↓ ${d.name}: ${t.size} (${t.percent}%) · ${t.rate} · ${t.left}`)
        }
        if (channel !== 'lab:item') return
        const { item } = payload as LabItemEvent
        if (item.kind === 'assistant' && !quiet) console.log(`\n${item.text}\n`)
        if (item.kind === 'tool' && item.status === 'running') console.log(`· ${item.name}${quiet ? '' : ` ${cut(item.args, 300)}`}`)
        if (item.kind === 'tool' && item.status === 'error') console.log(`  ✗ ${cut(item.result, 300)}`)
        if (item.kind === 'tool' && item.status === 'done' && !quiet) console.log(`  → ${cut(item.result, 300)}`)
        if (item.kind === 'notice') {
          console.log(`[${item.text}]`)
          if (item.tone === 'error') failed = true
        }
      })
      process.once('SIGINT', () => {
        console.log('\nStopping…')
        void sessions.stop(session.id)
      })
      console.log(`Session ${session.id}\n`)
      // --model and --steps hold for this run only: the saved settings stay as they are
      await sessions.send(session.id, goal, { interactive: false, model, maxSteps: steps ? Number(steps) : undefined })
      await sessions.whenIdle(session.id)
      console.log(`\nConversation and images: ${sessions.sessionDir(session.id)}  (it is also in the app, under Lab, where you can continue it)`)
      const open = (await listTickets()).filter((t) => t.status === 'open').length
      if (open) console.log(`${open} open change request${open === 1 ? '' : 's'} in ${ticketsDir()}`)
      return failed ? 2 : 0
    }
  }

  if (cmd === 'check') return (await check()) ? 0 : 1

  if (cmd === 'config') {
    const [name, ...value] = rest
    if (!name) {
      console.log(JSON.stringify(await loadConfig(), null, 2))
      return 0
    }
    if (!(name in DEFAULT_CONFIG)) throw new Error(`No setting named ${name}. Settings: ${Object.keys(DEFAULT_CONFIG).join(', ')}`)
    const key = name as keyof LabConfig
    const raw = value.join(' ').trim()
    const parsed = NUMERIC.includes(key) ? Number(raw) : typeof DEFAULT_CONFIG[key] === 'boolean' ? raw === 'true' : Array.isArray(DEFAULT_CONFIG[key]) ? raw.split(',').map((p) => p.trim()).filter(Boolean) : raw
    // a trial's limit may be 0 (ask before every trial that renders)
    if (NUMERIC.includes(key) && !(Number(raw) > 0 || (key === 'trialAskMinutes' && Number(raw) === 0))) throw new Error(`${name} needs a positive number`)
    console.log(JSON.stringify(await saveConfig({ [key]: parsed }), null, 2))
    return 0
  }

  if (cmd === 'key') {
    if (rest[0] !== 'civitai') throw new Error('Only the Civitai token is set here: npm run lab -- key civitai  (the others are set in the app)')
    const value = await readSecret('Civitai API token (hidden; empty to remove): ')
    await setKey('civitai', value)
    console.log(value ? 'Civitai token saved.' : 'Civitai token removed.')
    return 0
  }

  if (cmd === 'tickets') {
    const all = await listTickets()
    if (!all.length) console.log('No change requests yet.')
    // by lab: the orchestrator closed it (close_ticket), not the engineer
    for (const t of all) console.log(`${t.id}  ${t.status.padEnd(8)} ${(t.closedBy ? 'by lab' : '').padEnd(6)} ${t.kind.padEnd(8)} ${t.area.padEnd(17)} ${t.title}`)
    return 0
  }

  console.log(HELP)
  return cmd && cmd !== 'help' ? 1 : 0
}

main()
  .then((code) => process.exit(code))
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e)
    process.exit(1)
  })

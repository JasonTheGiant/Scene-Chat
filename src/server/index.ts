import { spawn } from 'node:child_process'
import { createReadStream, existsSync } from 'node:fs'
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createSocket } from 'node:dgram'
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import { connect } from 'node:net'
import { networkInterfaces } from 'node:os'
import { extname, join, normalize, resolve, sep } from 'node:path'
import QRCode from 'qrcode'
import type {
  Aspect,
  AssistField,
  AssistMode,
  Character,
  CharacterImageCandidate,
  CharacterImageKind,
  Pov,
  ReferenceSource,
  ReferenceView,
  SceneState,
  Settings,
  Flourish,
  VariantSpec
} from '../shared/types'
import * as audit from './audit'
import * as screenfiles from './screenfiles'
import { getAccessKey, isAuthorized, isLocal, login } from './auth'
import { cleanHide, cleanScreen } from '../shared/screen'
import * as balances from './balances'
import { importCard } from './cards'
import * as comfy from './comfy'
import * as eleven from './eleven'
import { addClient, broadcast, clientCount } from './events'
import * as legacy from './legacy'
import * as decisions from './decisions'
import * as local from './local'
import * as notify from './notify'
import * as onboarding from './onboarding'
import * as or from './openrouter'
import * as pipeline from './pipeline'
import * as presets from './presets'
import * as firstpick from './firstpick'
import * as privatefiles from './privatefiles'
import * as screenCriteria from './screencriteria'
import * as push from './push'
import * as sounds from './sound'
import * as store from './store'
import * as tls from './tls'
import * as videos from './video'
import * as pictures from './pictures'
import { ICON, MANIFEST, SERVICE_WORKER } from './worker'
import type { LabConfig } from '../shared/lab'
import * as labCivitai from '../lab/civitai'
import * as labConfig from '../lab/config'
import * as labDownloads from '../lab/downloads'
import * as labOffers from '../lab/offers'
import { cleanRouting } from '../shared/offers'
import * as inventory from '../lab/inventory'
import * as lab from '../lab/session'
import { listTickets } from '../lab/tickets'
import * as rules from './rules'
import { shotCardViews } from './shots'
import { SHOT_TEST_MEDIA, judgeShotTest, saveShotTestFile, shotTests, shotTestsDir } from './shottests'
import * as rulesets from './rulesets'
import * as packfile from './packfile'
import * as packs from './packs'
import * as styles from './styles'
import { styleRules } from './stylerules'
import * as stylepage from './stylepage'
import * as stylemodels from './stylemodels'
import * as isolationmigrate from './isolationmigrate'
import * as stylepin from './stylepin'
import * as modelrules from './modelrules'
import * as stylefile from './stylefile'
import type { StyleImportChoices } from '../shared/stylefile'
import { familyKey, PACK_ORIGIN_LABEL, packWorkflows, type PackImportChoices } from '../shared/packs'
import { knownTags, MAX_CHAT_TAGS } from '../shared/rulesets'

const PORT = Number(process.env.PORT ?? 5180)
const HOST = process.env.HOST ?? '0.0.0.0' // all interfaces: reachable from the LAN
/** Where people open the UI: this server in production, the Vite dev server in live mode. */
const UI_PORT = Number(process.env.SCENECHAT_UI_PORT ?? PORT)
/**
 * The same app over https, with the certificate the app makes itself (tls.ts): what a phone needs
 * before its browser allows notifications. 0 turns it off.
 */
const HTTPS_PORT = Number(process.env.SCENECHAT_HTTPS_PORT ?? 5443)
const CLIENT_DIR = resolve(__dirname, '../../dist/client')

// ---------------------------------------------------------------- API (formerly Electron IPC)

type Handler = (...args: never[]) => unknown
const handlers = new Map<string, Handler>()
const handle = (channel: string, fn: Handler): void => void handlers.set(channel, fn)

handle('settings:get', () => store.getSettings())
handle('settings:save', async (patch: Partial<Settings>) => {
  // the sound settings likewise, and each sound workflow in the slot of its kind
  if (patch.sound) {
    const before = (await store.getSettings()).sound
    const sound = sounds.cleanSoundSettings({ voice: { ...before?.voice, ...patch.sound.voice }, video: { ...before?.video, ...patch.sound.video } })
    await sounds.checkSoundSlot('voice', sound.voice.workflow)
    await sounds.checkSoundSlot('video', sound.video.workflow)
    patch = { ...patch, sound }
  }
  // the screen: a limit inside what a probability can be
  if (patch.screen) patch = { ...patch, screen: cleanScreen({ ...(await store.getSettings()).screen, ...patch.screen }) }
  // the decision model and the picture check: a known mode, numbers a check can use
  if (patch.decisions) patch = { ...patch, decisions: decisions.cleanSettings({ ...(await store.getSettings()).decisions, ...patch.decisions }) }
  // the default tags of a chat: tags that exist, each once
  // the style of a new chat whose character names none: a style there is, or none (the default style)
  if ('style' in patch) patch = { ...patch, style: styles.known(patch.style) }
  if (patch.chatTags !== undefined) patch = { ...patch, chatTags: knownTags(rulesets.library(), Array.isArray(patch.chatTags) ? patch.chatTags.map(String) : []).slice(0, MAX_CHAT_TAGS) }
  // the picture workflow and the reference workflow: none ('') or an adopted one of the right kind; another one is said, not saved (a name kept from before stays as it is)
  if (patch.comfy) {
    const was = (await store.savedSettings()).comfy
    for (const [key, reference] of [
      ['workflow', false],
      ['referenceWorkflow', true]
    ] as const) {
      const name = patch.comfy[key]
      if (typeof name !== 'string' || !name || name === (was[key] ?? '')) continue
      const info = pictures.pictureInfo(name)
      if (!info) throw new Error(`There is no adopted picture workflow "${name}". The adopted ones: ${pictures.listPictureWorkflows().map((w) => w.name).join(', ') || 'none'}; '' is none. Nothing was saved.`)
      if (!!info.reference !== reference)
        throw new Error(
          reference
            ? `The picture workflow "${name}" takes no reference picture ({{reference}}): it makes pictures from their caption, so it is a picture workflow, not a reference workflow. Nothing was saved.`
            : `The picture workflow "${name}" builds a picture on a reference picture ({{reference}}): it is a reference workflow, not one to make pictures from their caption with. Nothing was saved.`
        )
    }
  }
  // the video numbers are kept inside what a render can use, whoever sends them
  const saved = await store.saveSettingsForm(patch.video ? { ...patch, video: await cleanVideoPatch(patch.video) } : patch)
  // and with the workflow they belong to, so they come back when it is picked again
  if (patch.video) await videos.rememberNumbers(saved.video).catch(() => undefined)
  // a workflow that got a job and is in no model pack gets one
  if (patch.video) await packsFollow()
  // a model or an add-on for one kind of turn is a ruleset's to name: a form from before that (a page left open) is moved, not kept
  if (legacy.hasLegacy(saved)) {
    await legacy.move()
    return store.getSettings()
  }
  return saved
})
/** Each alternate's video profile of a patch laid over the saved one; null takes an alternate's profile away. */
function alternatesPatched(saved: Settings['video']['byAlternate'], patch: unknown): Settings['video']['byAlternate'] {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return saved
  const out = { ...saved }
  for (const [name, p] of Object.entries(patch as Record<string, unknown>)) {
    if (p === null) delete out[name]
    else if (p && typeof p === 'object') out[name] = { ...saved[name], ...(p as object) } as Settings['video']['byAlternate'][string]
  }
  return out
}

/** A change to the video settings, laid over the saved ones: numbers inside their limits, and each workflow in a slot it fits. */
async function cleanVideoPatch(patch: Partial<Settings['video']>): Promise<Settings['video']> {
  // the saved ones: a style's values are never written back (stylescope.ts)
  const saved = (await store.savedSettings()).video
  const next = videos.cleanVideoSettings({
    ...saved,
    ...patch,
    // each alternate's profile: the patch's over the saved one; an alternate the patch names as null goes
    byAlternate: alternatesPatched(saved.byAlternate, patch.byAlternate),
    // the high quality profile of before 2026-12-13, when a form from then sends it (a page left open): legacy.ts moves it
    ...(patch.high ? { high: { ...saved.high, ...patch.high } as Settings['video']['high'] } : {})
  })
  // a model's clip length is what it makes in one go (a longer video is made from it): no more than MAX_VIDEO_SECONDS
  videos.heldToClipLength(next)
  for (const p of videos.profilesOf(next)) {
    await videos.checkSlot('workflow', p.workflow)
    await videos.checkSlot('endWorkflow', p.endWorkflow)
    await videos.checkSlot('extendWorkflow', p.extendWorkflow)
    // a variant starts a video from a picture, as the profile's workflow does
    for (const variant of p.variants ?? []) await videos.checkSlot('workflow', variant.workflow)
  }
  // an alternate's profile is its video model in the default style, of any checkpoint; its workflows for an end picture or continuing of another model than its own are refused, one kept from before is not used
  await stylemodels.checkAlternateWrite(videos.cleanVideoSettings(saved), next)
  return next
}

handle('keys:status', () => store.keyStatus())
handle('keys:set', async (name: 'openrouter' | 'eleven' | 'local', value: string) => {
  if (!['openrouter', 'eleven', 'local'].includes(name)) throw new Error('Unknown key')
  await store.setKey(name, value)
  // a new key is another account, no key is none: the sidebar's balances follow
  void balances.keyChanged(name)
  return store.keyStatus()
})
// what the accounts the app pays from have left (OpenRouter, ElevenLabs): the sidebar, under the ComfyUI status
handle('balances:list', () => balances.list())

handle('chars:list', () => store.listCharacters())
handle('chars:blank', () => store.blankCharacter())
handle('chars:save', async (c: Character) => {
  // the style a new chat with the character starts in: kept only when it names a style there is
  const saved = await store.saveCharacter({ ...c, hideFrom: cleanHide(c.hideFrom), style: styles.known(c.style) })
  // hiding a character hides its chats: their files are named anew (screenfiles.ts)
  void screenfiles.settleNames().catch(() => undefined)
  return saved
})
// the screen (shared/screen.ts): the owner's switches on a chat, their own tag for a picture or a video, and how the screen stands
handle('chats:setHidden', (id: string, hide: unknown) => pipeline.setHidden(id, hide))
handle('media:rate', (chatId: string, swipeId: string, what: unknown, rating: unknown) => pipeline.rateMedia(chatId, swipeId, what, rating))
handle('screen:status', () => audit.status())
// the owner's own words for what is private (screencriteria.ts): for the Settings page alone, never a call of the audit API
handle('screen:criteria', () => screenCriteria.criteria())
handle('screen:saveCriteria', (c: unknown) => screenCriteria.save(c))
// a character's pictures and their tags, for its editor: rated when asked for only with "Tag what each turn makes" on
handle('chars:pictureTags', async (id: string, files: unknown) => screenfiles.pictureTags(String(id ?? ''), { files, rate: cleanScreen((await store.getSettings()).screen).auto }))
// what the checking model said about the turn in view or about a character: for the owner alone, so not a call of the audit API
handle('screen:said', (o: { chatId?: unknown; swipeId?: unknown; characterId?: unknown }) => screenfiles.said(o ?? {}))
handle('chars:tagPicture', (id: string, file: unknown, rating: unknown) => screenfiles.tagPicture(String(id ?? ''), file, rating))
handle('chars:delete', async (id: string) => {
  const chats = await store.listChats(id)
  for (const c of chats) {
    pipeline.stop(c.id)
    pipeline.cancelRenders(c.id)
  }
  await store.deleteCharacter(id)
  // every open page drops the card and its chats from its lists (store.ts onCharDeleted): nothing else tells them
  broadcast('char:deleted', { id, chats: chats.map((c) => c.id) })
})
handle('chars:assist', (c: Character, field: AssistField, mode: AssistMode) => pipeline.assist(c, field, mode))
handle('chars:generate', (prompt: string, flourish: Flourish, who?: string) => pipeline.generateCharacter(prompt, flourish, who))
handle('chars:makeVariant', (spec: VariantSpec) => pipeline.makeVariant(spec))
handle('chars:revise', (c: Character, instruction: string, replacement: string) => pipeline.reviseCharacter(c, instruction, replacement))
// one pass of an update to the character form as it stands now: what the card needs for the next version it is behind (nothing is saved)
handle('chars:formUpdate', (c: Character, version: number) => pipeline.formUpdate(c, version))
handle('chars:renderImage', (id: string, kind: CharacterImageKind, source?: ReferenceSource, freshSeed?: boolean) =>
  pipeline.renderCharacterImage(id, kind, source, freshSeed)
)
handle('chars:adoptImage', (id: string, candidate: CharacterImageCandidate) => pipeline.adoptCharacterImage(id, candidate))
handle('chars:discardImage', (id: string, file: string) => pipeline.discardCharacterImage(id, file))

handle('persona:generate', (prompt: string, card?: Character) => pipeline.generatePersona(prompt, card))
handle('persona:renderImage', (freshSeed?: boolean) => pipeline.renderPersonaImage(freshSeed))
handle('persona:adoptImage', (candidate: CharacterImageCandidate) => pipeline.adoptPersonaImage(candidate))
handle('persona:discardImage', (file: string) => pipeline.discardPersonaImage(file))

handle('chats:list', (characterId?: string) => store.listChats(characterId))
handle('chats:get', (id: string) => store.getChat(id))
// a new chat in the style picked, else its character's default, else the app's (styles.ts startStyle)
handle('chats:create', (characterId: string, style?: unknown) => pipeline.createChat(characterId, styles.known(style)))
handle('chats:delete', async (id: string) => {
  pipeline.stop(id)
  pipeline.cancelRenders(id)
  await store.deleteChat(id)
  // every open page drops the chat from its lists (store.ts onChatDeleted), whoever deleted it: this page, another device, the audit API
  broadcast('chat:deleted', { id })
})
handle('chats:fork', (id: string, messageId: string, content?: string, generate?: boolean) => pipeline.forkChat(id, messageId, content, generate))
handle('chats:rename', (id: string, title: string) => pipeline.renameChat(id, title))
handle('chats:setPov', (id: string, pov: Pov) => pipeline.setPov(id, pov))
// the tags of a chat (null: the default in Settings again), and the library they come from
handle('chats:setTags', (id: string, tags: unknown) => pipeline.setTags(id, tags))
// the style of a chat (null: it follows its character's default and the app's again), and the styles there are (shared/styles.ts)
handle('chats:setStyle', (id: string, style: unknown) => pipeline.setStyle(id, style))
handle('styles:list', () => styles.list())
// what each step of a turn in a style is told, level by level (stylerules.ts); a style made or changed, copied (with a tag and rulesets of
// its own when it has a tag), or removed (not the default one: a chat or a card that named it falls through to the next style in line)
// (for the Styles page: with each text's family or pack by name, what stands in place of one that is not told, how many styles a change
// of it reaches and where it is edited; slice 5 of styles). tags: tags of a moment to look at the style's turns with, beside its own.
handle('styles:rules', (id: unknown, step?: unknown, tags?: unknown) => styleRules(id, { step, tags, texts: true, page: true }))
// a video model picked by its workflow alone (the Styles page) brings its pack's workflows for each kind of video and its numbers; a workflow of
// an alternate's video model for an end picture or continuing of another model than its own is refused (one video, one model)
handle('styles:save', async (change: styles.StyleChange) => {
  const c = await stylemodels.withItsRoles(change ?? {})
  await stylemodels.checkStyleWrite(c)
  return styles.put(c, 'the owner')
})
handle('styles:duplicate', (id: unknown, name?: unknown) => styles.duplicate(id, name, 'the owner', '', true))
// the Styles page (slice 5 of styles): every style with what it is made with and who is in it; a new style with a name and a tag of its
// own; and a style's own rules (the ruleset of its tag) written and taken away part by part, a tag of its own made for one that has none
handle('styles:overview', () => stylepage.overview())
// a style's models in one answer (its picture checkpoint, its video model and each alternate's, per condition the add-ons or workflow of the same pack), and what the
// library holds that would swap a model in by condition and is kept, not applied (rule isolation, slice C; counts and ids)
handle('styles:models', (id: unknown) => stylemodels.modelsOf(id))
handle('styles:notApplied', () => stylemodels.notApplied())
handle('isolation:migration', async () => (await isolationmigrate.migrationRecord()) ?? { ran: false })
// every style owns its values: the start-up run that made the styles from before whole (counts and ids, no text)
handle('styles:pinning', () => stylepin.pinningRecord() ?? { ran: false })
handle('styles:create', (name: unknown) => styles.create(name, 'the owner'))
// a style's own rule for the picture prompt or the motion prompt is worded for one model (its pack's id): a family key, or none, is refused
// in words (rule isolation, slice D: families are retired, and a text for every model is the archive)
handle('styles:writeOwn', (id: unknown, part: unknown, text: unknown, key?: unknown) => {
  modelrules.ownRuleKey(part, key, 'written')
  return styles.writeOwn(id, part, text, key, 'the owner')
})
handle('styles:clearOwn', (id: unknown, part: unknown, key?: unknown) => {
  modelrules.ownRuleKey(part, key, 'taken away')
  return styles.clearOwn(id, part, key, 'the owner')
})
// a style as a file (slice 6 of styles, stylefile.ts): written into the folder of style files, the files there, a file checked whole
// before anything is written (by its name in that folder, or its text), and brought in with the reader's choices; and a style made of a
// model preset (presets stay as they are)
const styleFileText = async (file: unknown): Promise<unknown> => (typeof file === 'string' && !file.trim().startsWith('{') ? stylefile.readFileNamed(file) : file)
handle('styles:export', async (id: unknown) => {
  const r = await stylefile.writeStyleFile(id, 'the owner')
  return { file: r.file, path: r.path }
})
handle('styles:files', () => stylefile.listFiles())
handle('styles:check', async (file: unknown, choices?: StyleImportChoices) => stylefile.check(await styleFileText(file), choices ?? undefined))
handle('styles:import', async (file: unknown, choices?: StyleImportChoices) => {
  const r = await stylefile.importStyle(await styleFileText(file), choices ?? undefined, 'the owner')
  return { style: r.style, check: r.check, packs: r.packs, adopted: r.adopted, tag: r.tag }
})
handle('styles:fromPreset', (id: unknown) => stylefile.fromPreset(id, 'the owner'))
handle('styles:remove', async (id: unknown) => {
  const uses = await styles.usesOf(id)
  styles.remove(id, 'the owner')
  return { removed: String(id ?? ''), ...uses, styles: styles.list() }
})
// a chat's own standing direction, in the owner's words ('' takes it away)
handle('chats:setDirection', (id: string, direction: unknown) => pipeline.setDirection(id, direction))
handle('rulesets:get', () => rulesets.library())
// what a ruleset uses (a picture model, add-ons, a video workflow), set by the owner on the Rules page; and a ruleset made or removed there
handle('rulesets:setUses', async (tags: unknown, change: { model?: unknown; loras?: unknown; video?: unknown }) => {
  const c = change ?? {}
  // a picture model, or a video workflow of another checkpoint than the styles' it reaches, is refused (rule isolation, slice C)
  await stylemodels.checkUsesWrite(tags, c)
  // add-ons are always for one picture pack's pictures (the app has no picture graph of its own): those of the picture workflow in force
  if (c.loras !== undefined) {
    const now = await store.getSettings()
    if (now.comfy.workflow) packs.ensurePictures()
    const pack = packs.ofPicture(now)
    if (!pack) throw new Error('No picture workflow is set up, so there are no pictures for these add-ons yet. Set one up first (the lab can), then add them.')
    await rulesets.writeUses(tags, { loras: c.loras, pack: pack.id }, 'the owner')
  }
  const rest = { ...(c.model !== undefined ? { model: c.model } : {}), ...(c.video !== undefined ? { video: c.video } : {}) }
  if (Object.keys(rest).length) await rulesets.writeUses(tags, rest, 'the owner')
  await packsFollow()
  return rulesets.library()
})
handle('rulesets:create', (tags: unknown, about?: unknown) => {
  rulesets.createRuleset(tags, about, 'the owner')
  return rulesets.library()
})
handle('rulesets:remove', (tags: unknown) => {
  rulesets.removeRuleset(tags, 'the owner')
  return rulesets.library()
})
// an alternate, the owner's own split of pictures and videos (shared/alternates.ts): made, changed and removed on the Rules page only
handle('alternates:save', (change: { name?: unknown; about?: unknown; when?: unknown; video?: unknown; otherwise?: unknown; private?: unknown; check?: unknown }) => {
  const c = change ?? {}
  rulesets.saveTag({ name: c.name, about: c.about, kind: 'alternate', when: c.when, alternate: { video: c.video, otherwise: c.otherwise, private: c.private, check: c.check } }, 'the owner')
  return rulesets.library()
})
handle('alternates:remove', (name: unknown) => {
  const was = rulesets.library().tags.find((t) => t.name === String(name ?? '').toLowerCase())
  if (!was?.alternate) throw new Error(`There is no alternate "${String(name ?? '')}".`)
  rulesets.removeTag(name, 'the owner')
  return rulesets.library()
})
// the wording the app ships with for each step, as it stands (the lab may have rewritten a block), for the Rules view; and a block put back
// A block that is worded for a model is followed by each model pack's own version of it ("video.rules@<pack id>"): what that model is told
// in place of the shared block. Resetting such an entry takes the pack's version away, and the shared block stands for it again.
// A family of models with its own text of such a block follows it too ("caption.rules@family:<id>", slice 3 of styles): what every
// pack of that family is told, in place of the shared block or after it. Resetting it takes the family's text away.
const PACK_ENTRY = /^([a-z.-]+(?:#(?:end|extend))?)@([a-z0-9-]+)$/
const FAMILY_ENTRY = /^([a-z.-]+)@family:([a-z0-9-]+)$/
const ruleBlocks = (): unknown =>
  rules.listRules().flatMap((b) => [
    {
      id: b.id,
      about: b.model ? `${b.about} Rule isolation: this shared text is the archive, told to no turn; a model is told its own pack's text of this block (the entries below) and nothing else.` : b.about,
      text: b.text,
      rewritten: b.overridden,
      changedAt: b.changedAt,
      changedBy: b.changedBy
    },
    ...(b.model
      ? packs
          .families(b.model)
          .filter((f) => f.wording[b.id])
          .map((f) => {
            const own = f.wording[b.id]
            return {
              id: `${b.id}@${familyKey(f.id)}`,
              about: `The family "${f.name}"'s archived text of ${b.id} (rule isolation: families are retired and this text is told to no turn; it is read and copied into a pack). Reset takes it away.`,
              text: own.text,
              rewritten: true,
              changedAt: own.changedAt,
              changedBy: own.changedBy
            }
          })
      : []),
    ...(b.model
      ? packs
          .library()
          .flatMap((p) => Object.keys(p.wording).filter((key) => key === b.id || key.startsWith(`${b.id}#`)).map((key) => ({ p, key })))
          .map(({ p, key }) => {
            const own = p.wording[key]
            const input = key.includes('#') ? key.slice(key.indexOf('#') + 1) : ''
            const made = p.kind === 'picture' ? `every picture of the picture workflow ${p.picture?.workflow ?? ''} is captioned by this` : `every video ${input ? `of the input type ${input} ` : ''}its workflows make (${packWorkflows(p).join(', ') || 'none yet'}) is prompted by this`
            return {
              id: `${key}@${p.id}`,
              about: `What the model "${p.name}" is told of ${b.id}${input ? ` for the input type ${input}` : ''}, and nothing else (rule isolation): ${made}. It comes from ${PACK_ORIGIN_LABEL[own.origin]}${own.copiedFrom ? ` (copied from ${own.copiedFrom})` : ''}${own.untested ? ', untested on this model' : ''}${own.link ? ` (${own.link})` : ''}${own.note ? `: ${own.note}` : ''}. Reset takes it away, and the model is told nothing of this block then.`,
              text: own.text,
              rewritten: true,
              changedAt: own.changedAt,
              changedBy: own.changedBy
            }
          })
      : [])
  ])
handle('rules:list', ruleBlocks)
// the shot library's cards as the lab wrote them, with the player's character named in general terms
handle('shots:list', () => shotCardViews("the player's character"))
// the saved test videos of the cards (made-up scenes, scripts/shotset.mjs), and the owner's verdict on one
handle('shots:tests', () => shotTests())
handle('shots:judge', (run: string, scene: string, verdict: unknown) => judgeShotTest(run, scene, verdict))
handle('rules:reset', (id: string) => {
  const ofFamily = FAMILY_ENTRY.exec(String(id ?? ''))
  const ofPack = PACK_ENTRY.exec(String(id ?? ''))
  if (ofFamily) packs.clearFamilyText(ofFamily[2], ofFamily[1], 'owner')
  else if (ofPack) {
    const [block, input] = ofPack[1].split('#')
    packs.clearText(ofPack[2], block, 'owner', input)
  }
  else rules.resetRule(String(id ?? ''), 'owner')
  return ruleBlocks()
})

// the model packs: each model as the app uses it, with its workflows, its jobs and how it is told (shared/packs.ts)
const packsFollow = async (): Promise<void> => {
  await packs.ensure(await store.getSettings(), rulesets.library()).catch(() => undefined)
}
handle('packs:list', async () => packs.list(await store.getSettings(), rulesets.library(), rules.sharedText, rules.wordingFor))
// the families of models (slice 3 of styles): each with its packs and its archived text of the blocks worded for a model (read only since
// rule isolation, slice D)
handle('packs:families', () => packs.families())
// the archive of a generator block (rule isolation): its shared text and every family's, told to no turn, read and copied from
handle('rules:archive', (block: unknown) => packs.archiveOf(String(block ?? ''), rules.perModel(String(block ?? '')) ? rules.archivedShared(String(block ?? '')) : undefined))
// a family's text is no longer written or taken away by the owner (rule isolation, slice D): families are retired, and their texts are
// the archive, copied into a model (packs:copy). Refused in words, writing nothing.
handle('packs:familyWrite', () => modelrules.familiesRetired('written'))
handle('packs:familyClear', () => modelrules.familiesRetired('taken away'))
// the Rules page's reading of the rules written for each generator: every model with its own texts per input type, and the archive
// (rule isolation, slice D, modelrules.ts); and the owner's own writes of them. The lab writes a model's text only with a trial as its
// proof (pack_write); the owner's edit here is written without one, marked untested on that model, and its answer says so.
handle('packs:rules', () => modelrules.modelRules())
handle('packs:ownerWrite', (pack: unknown, block: unknown, input: unknown, text: unknown) => modelrules.ownerWrite(pack, block, input, text))
handle('packs:ownerClear', (pack: unknown, block: unknown, input: unknown) => modelrules.ownerClear(pack, block, input))
handle('packs:copy', (o: { from: unknown; to: unknown; input?: unknown; fromInput?: unknown; blocks?: unknown; overwrite?: unknown }) => modelrules.ownerCopy(o ?? { from: undefined, to: undefined }))
handle('packs:opening', (pack: unknown, source: unknown) => modelrules.ownerOpening(pack, source))
// a pack's model files, and a pack as a file to hand on (packfile.ts). A file that comes in is checked whole before anything is written.
handle('packs:files', async (id: string) => {
  const r = await packfile.readFiles(id, 'the owner')
  return { files: r.files, unplaced: r.unplaced, changed: r.changed }
})
handle('packs:filesHere', async (id: string) => packfile.filesView(packs.get(id)))
handle('packs:file', async (id: string, name: string, o: { link?: unknown; role?: unknown; optional?: unknown; folder?: unknown }) => (await packfile.correctFile(id, name, o ?? {}, 'the owner')).file)
handle('packs:export', (id: string) => packfile.exportBundle(id, 'the owner'))
handle('packs:check', (file: unknown, choices?: PackImportChoices) => packfile.check(file, choices))
handle('packs:import', async (file: unknown, choices?: PackImportChoices) => {
  const r = await packfile.importBundle(file, choices, 'the owner')
  return { pack: r.pack, check: r.check, adopted: r.adopted }
})
handle('packs:fetch', async (id: string) => {
  const r = await packfile.fetchMissing(id)
  return { started: r.started.map((f) => `${f.folder}/${f.name}`), cannot: r.cannot.map((f) => `${f.folder}/${f.name}`) }
})
handle('packs:cancelFetch', (id: string) => presets.cancelFetch(`pack:${packs.get(id).id}`))

// kind: the reply alone, with its picture (the default), or with a picture and a video; guide: the owner's direction for the turn.
// (video: true is how a page loaded before there were three send buttons asks for a video.)
handle('turn:send', (chatId: string, text: string, opts?: { kind?: string; video?: boolean; quality?: string; guide?: unknown }) =>
  pipeline.send(chatId, text, {
    kind: opts?.kind === 'text' || opts?.kind === 'video' ? opts.kind : opts?.video === true ? 'video' : 'image',
    quality: opts?.quality === 'high' ? 'high' : undefined,
    guide: opts?.guide
  })
)
// opts: the owner's checklist: how the new variant is sent (kind), and its video's length in parts
handle('turn:regenerate', (chatId: string, messageId?: string, mode?: 'all' | 'text', guide?: unknown, opts?: { kind?: unknown; parts?: unknown }) =>
  pipeline.regenerate(chatId, messageId, mode === 'text' ? 'text' : 'all', guide, opts ?? {})
)
// the picture, the video or both made again in place, the text left as it is
handle('media:redo', (chatId: string, swipeId: string, opts?: { image?: unknown; video?: unknown; parts?: unknown }) => pipeline.redoMedia(chatId, swipeId, opts ?? {}))
handle('turn:stop', (chatId: string) => pipeline.stop(chatId))
handle('turn:retry', (chatId: string, messageId: string) => pipeline.retryReply(chatId, messageId))
handle('turn:continue', (chatId: string) => pipeline.continueReply(chatId))
handle('turn:flow', (chatId: string, messageId: string) => pipeline.turnFlow(chatId, String(messageId ?? 'last')))
handle('turn:recipes', (chatId: string, messageId: string) => pipeline.turnRecipes(chatId, String(messageId ?? 'last')))
handle('image:cancel', (_chatId: string, swipeId: string) => pipeline.cancelRender(swipeId))
handle('msg:edit', (chatId: string, id: string, content: string) => pipeline.editMessage(chatId, id, content))
handle('msg:delete', (chatId: string, id: string, andAfter: boolean) => pipeline.deleteMessage(chatId, id, andAfter))
handle('msg:swipe', (chatId: string, id: string, index: number) => pipeline.selectSwipe(chatId, id, index))
handle('scene:update', (chatId: string, scene: SceneState) => pipeline.updateScene(chatId, scene))
handle('scene:establish', (chatId: string) => pipeline.establish(chatId))
handle('image:rerender', (chatId: string, swipeId: string, prompt?: string, aspect?: Aspect, keepSeed?: boolean, alternate?: string | null, view?: ReferenceView) =>
  pipeline.rerenderImage(chatId, swipeId, prompt, aspect, keepSeed, typeof alternate === 'string' && alternate ? alternate : alternate === null || alternate === '' ? null : undefined, view)
)
// the last picture of a first-and-last turn, rendered again
handle('image:rerenderEnd', (chatId: string, swipeId: string) => pipeline.rerenderEnd(chatId, swipeId))
handle('video:make', (chatId: string, swipeId: string, opts?: { endSwipeId?: string; extend?: boolean; sound?: boolean; quality?: string; line?: string; voice?: string }) => pipeline.makeVideo(chatId, swipeId, opts ?? {}))
handle('video:cancel', (_chatId: string, swipeId: string) => pipeline.cancelVideo(swipeId))
handle('video:delete', (chatId: string, swipeId: string) => pipeline.deleteVideo(chatId, swipeId))
handle('video:workflows', () => videos.listVideoWorkflows())
handle('picture:workflows', () => pictures.listPictureWorkflows())
// what Settings, Images offers for a picture workflow: the values it takes, the choices of its own loader nodes (ComfyUI's node info, one
// node class at a time) and the values kept with it, which come back when it is picked (slice 5 of styles)
handle('picture:options', async (name: unknown) => {
  const settings = await store.getSettings()
  return pictures.pictureOptions(name, (classType) => comfy.nodeOptions(settings, classType))
})
handle('sound:workflows', () => sounds.listSoundWorkflows())
handle('audio:ensure', (chatId: string, swipeId: string) => pipeline.ensureAudio(chatId, swipeId))
// takes a character's voice recording away: the file, and its place on the card as it is saved
handle('chars:dropVoice', async (id: string) => {
  const c = await store.getCharacter(id)
  if (!c?.localVoice?.sample) return c
  await rm(join(store.charDir(c.id), c.localVoice.sample), { force: true })
  return store.saveCharacter({ ...c, localVoice: { ...c.localVoice, sample: undefined } })
})

handle('comfy:status', async () => comfy.status(await store.getSettings()))
handle('comfy:launch', async () => comfy.launch(await store.getSettings()))
handle('comfy:findLauncher', () => comfy.findLauncher())
handle('comfy:launcherExists', (path: string) => comfy.launcherExists(path))
handle('comfy:fromDesktop', async () => (await comfy.fromDesktop(await store.getSettings())) ?? null)
handle('comfy:models', async () => comfy.modelLists(await store.getSettings()))
handle('or:models', () => or.listModels())
// the decision models there are to pick from: the ones that can be shown a picture
handle('decisions:models', async () => (await decisions.listModels()).filter((m) => m.takes.includes('image')))
handle('or:rankings', (category: string) => or.rankings(category))
// local models: what answers at an address (the one being typed in Settings, before it is saved), and what answers at the usual ones
handle('local:inspect', async (url: string) => (await local.inspect(String(url ?? ''))) ?? null)
handle('local:detect', () => local.detect())
handle('eleven:voices', () => eleven.voices())
handle('eleven:models', () => eleven.models())
handle('app:openData', () => {
  // opens Explorer on the desktop that runs the server, wherever the request came from
  spawn('explorer.exe', [store.libraryDir()], { detached: true, stdio: 'ignore' }).unref()
})
// opens Explorer on the folder of one media file, with the file selected; rel is its path under /media
handle('app:showFile', (rel: string) => {
  const file = mediaFile(String(rel ?? ''))
  if (!file) throw new Error('That is not a file of the library.')
  if (!existsSync(file)) throw new Error('The file is no longer there.')
  // explorer reads /select,"path" itself: the path has spaces, so it goes as written, not quoted whole
  spawn('explorer.exe', [`/select,"${file}"`], { detached: true, stdio: 'ignore', windowsVerbatimArguments: true }).unref()
})
handle('app:info', async () => {
  const urls = lanUrls()
  const key = await getAccessKey()
  const link = urls[0] ? `${urls[0]}/?key=${key}` : undefined
  return {
    urls,
    accessKey: key,
    link,
    qr: link ? await QRCode.toString(link, { type: 'svg', margin: 1, color: { dark: '#0e0d12', light: '#ffffff' } }) : undefined,
    devices: clientCount(),
    // live mode (started by scripts/dev.mjs): the pages show what only an engineer's session uses
    dev: audit.DEV
  }
})

// notifications: which chat a page shows, the devices that have them on, and what a phone needs to turn them on
handle('presence:set', (page: unknown, shows: unknown, visible: unknown, label: unknown, device: unknown) => notify.setPresence(page, shows, visible, label, device))
handle('push:info', async () => {
  const key = await getAccessKey()
  const ip = lanIps()[0]
  const svg = (text: string): Promise<string> => QRCode.toString(text, { type: 'svg', margin: 1, color: { dark: '#0e0d12', light: '#ffffff' } })
  // the certificate is fetched over plain http: a phone cannot open the https address before it trusts it
  const certLink = ip ? `http://${ip}:${UI_PORT}/api/ca.crt` : undefined
  const link = ip && secure ? `https://${ip}:${HTTPS_PORT}/?key=${key}` : undefined
  return {
    publicKey: await push.publicKey(),
    devices: await push.devices(),
    recent: notify.recent(),
    https: secure
      ? { port: HTTPS_PORT, urls: lanIps().map((a) => `https://${a}:${HTTPS_PORT}`), link, qr: link && (await svg(link)), certLink, certQr: certLink && (await svg(certLink)), caName: secure.caName, fingerprint: secure.fingerprint }
      : undefined,
    httpsError
  }
})
handle('push:subscribe', (sub: { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } }, label: unknown) => push.subscribe(sub, label))
handle('push:unsubscribe', (idOrEndpoint: string) => push.unsubscribe(String(idOrEndpoint ?? '')))
handle('push:test', (id?: string) =>
  push.send({ title: 'Scene Chat', body: 'Notifications work on this device.', tag: 'test', url: '/' }, typeof id === 'string' && id ? id : undefined)
)

// model presets: the models in use and their settings, saved, shared, and fetched where they are missing
handle('presets:list', () => presets.list())
handle('presets:save', (o: { name?: unknown; description?: unknown; sections?: unknown; wording?: unknown }) => presets.capture(o ?? {}))
handle('presets:import', (file: unknown) => presets.importPreset(file))
handle('presets:export', (id: string) => presets.exportPreset(id))
handle('presets:delete', (id: string) => presets.remove(id))
handle('presets:apply', async (id: string, sections?: unknown, wording?: unknown) => {
  const applied = await presets.apply(id, sections, wording !== false)
  await packsFollow()
  // a preset from before rulesets named models brings them as settings: they are moved to rulesets, like anything left there
  if (!legacy.hasLegacy(applied)) return applied
  await legacy.move()
  return store.getSettings()
})
handle('presets:source', (id: string, index: number, link: string) => presets.setSource(id, Number(index), String(link ?? '')))
handle('presets:fetch', (id: string) => presets.fetchMissing(id))
handle('presets:cancelFetch', (id: string) => presets.cancelFetch(id))
// what the app cannot fetch by itself goes to the lab's orchestrator, in a session of its own
handle('presets:askLab', async (id: string) => {
  const request = await presets.labRequest(id)
  const session = await lab.createSession()
  await lab.send(session.id, request)
  return session.id
})

// the lab: conversations with the orchestrator (src/lab)
handle('lab:sessions', () => lab.listSessions())
handle('lab:get', (id: string) => lab.getSession(id))
handle('lab:create', () => lab.createSession())
handle('lab:delete', (id: string) => lab.deleteSession(id))
handle('lab:rename', (id: string, title: string) => lab.renameSession(id, title))
// the Conversation only switch: calls send the conversation's own words, without the lab's instructions, notes and tools
handle('lab:conversationOnly', (id: string, on: unknown) => lab.setConversationOnly(id, on))
// which provider serves a session (lab/offers.ts): the offers of its model judged and priced, and the owner's own choice for the chat (no tag: the app picks again)
handle('lab:offers', (id: string, fresh?: unknown) => lab.sessionOffers(id, fresh))
handle('lab:pinOffer', (id: string, tag: unknown) => lab.pinOffer(id, tag))
// the same list for a model, without a session: for the limits in Settings
handle('lab:modelOffers', async (model: unknown) => labOffers.offersView({ model: String(model ?? ''), config: await labConfig.loadConfig(), steps: [], tools: true }))
// peg: the pegged message the owner had open when they sent it, so that the message is read as the answer to it
handle('lab:send', (id: string, text: string, opts?: { peg?: unknown }) => lab.send(id, text, { peg: typeof opts?.peg === 'string' ? opts.peg : undefined }))
// the owner opens the pegged message (their next message answers it), closes it again, or dismisses it
handle('lab:peg', (id: string, pegId: unknown, action: unknown) => lab.pegAction(id, pegId, action))
// the Models view: every model on this PC with where it stands, and the owner's marks on them (src/lab/inventory.ts)
handle('resources:list', () => inventory.build())
handle('resources:mark', (key: string, mark: string | null) => inventory.mark(key, mark))
// the owner asks what a set of models or a single model is: the question goes to the orchestrator, in a session of its own
handle('resources:ask', async (id: string) => {
  const request = await inventory.question(String(id ?? ''))
  const session = await lab.createSession()
  await lab.send(session.id, request)
  return session.id
})
// a download the lab runs in the background, stopped from above the message box (what had arrived of it is removed)
handle('lab:cancelDownload', (id: string) => labDownloads.cancel(String(id), { by: 'the owner' }))
// the answers to a delete that names several things, each by itself
handle('lab:decide', (id: string, itemId: string, decisions: unknown) => lab.decide(id, itemId, decisions))
// a turn of a chat with what the owner wants to talk about; resolves with the session it went to
handle('lab:fromChat', (o: { session?: unknown; chat?: unknown; message?: unknown; note?: unknown }) => lab.sendFromChat(o ?? {}))
handle('lab:stop', (id: string) => lab.stop(id))
handle('lab:hide', (id: string, imageId: string, hidden: boolean) => lab.hideImage(id, imageId, !!hidden))
// the owner's own tag for a picture or a video: 'public', 'private', or null for none
handle('lab:rate', (id: string, imageId: string, rating: unknown) => lab.rateImage(id, imageId, rating))
handle('lab:unqueue', (id: string, partId: string) => lab.unqueue(id, String(partId)))
handle('lab:sendQueued', (id: string) => lab.sendQueued(id))
handle('lab:review', (id: string, imageId: string, review: { verdict?: unknown; note?: unknown } | null) => lab.reviewImage(id, imageId, review))
// a trial's card (lab/trialcard.ts): the card as it stands, a verdict on one of its tiles, and the end of a blind trial's blind
handle('lab:trialCard', (id: string, trialId: unknown) => lab.trialCard(id, trialId))
handle('lab:shotCard', (id: string, itemId: unknown) => lab.shotCard(id, itemId))
handle('lab:trialReview', (id: string, trialId: unknown, tile: unknown, review: { verdict?: unknown; note?: unknown } | null) => lab.trialReview(id, trialId, tile, review))
handle('lab:trialReveal', (id: string, trialId: unknown) => lab.trialReveal(id, trialId))
const labSetup = async (): Promise<unknown> => ({
  config: await labConfig.loadConfig(),
  civitaiToken: !!(await labCivitai.token()),
  brief: await labConfig.readBrief(),
  notes: await labConfig.readNotes(),
  tickets: (await listTickets()).map((t) => ({ id: t.id, status: t.status, kind: t.kind, area: t.area, title: t.title, resolution: t.resolution, closedBy: t.closedBy })),
  rules: rules.listRules().map((b) => ({ id: b.id, about: b.about, rewritten: b.overridden, characters: b.text.length, changedAt: b.changedAt })),
  dataDir: labConfig.labDir()
})
handle('lab:setup', labSetup)
handle('lab:resetRule', (id: string) => {
  rules.resetRule(id, 'owner')
  return labSetup()
})
handle('lab:saveSetup', async (patch: { config?: Partial<LabConfig>; brief?: string; civitaiToken?: string }) => {
  if (patch.config) {
    const allowed = Object.keys(labConfig.DEFAULT_CONFIG) as (keyof LabConfig)[]
    const clean: Record<string, unknown> = {}
    for (const k of allowed) {
      const v = patch.config[k]
      if (v === undefined) continue
      if (typeof labConfig.DEFAULT_CONFIG[k] === 'number') {
        // a trial's limit may be 0: ask before every trial that renders
        if (typeof v === 'number' && (v > 0 || (k === 'trialAskMinutes' && v === 0))) clean[k] = v
      } else if (typeof labConfig.DEFAULT_CONFIG[k] === 'boolean') {
        if (typeof v === 'boolean') clean[k] = v
      } else if (Array.isArray(labConfig.DEFAULT_CONFIG[k])) {
        // a list of names (the providers to skip)
        if (Array.isArray(v)) clean[k] = [...new Set(v.filter((x): x is string => typeof x === 'string').map((x) => x.trim()).filter(Boolean))]
      } else if (typeof v === 'string') clean[k] = v.trim()
    }
    // which provider the lab's steps go to: the owner's switch and their limits by model
    if (patch.config.routing !== undefined) clean.routing = cleanRouting(patch.config.routing)
    await labConfig.saveConfig(clean as Partial<LabConfig>)
  }
  if (typeof patch.brief === 'string') {
    await labConfig.writeBrief(patch.brief)
  }
  if (typeof patch.civitaiToken === 'string') await store.setKey('civitai', patch.civitaiToken)
  return labSetup()
})

// the owner's first times: what has been seen, and the questions asked the first time something happens (shared/onboarding.ts)
handle('onboarding:get', () => onboarding.state())
handle('onboarding:seen', (id: unknown) => onboarding.seen(id))
handle('onboarding:answer', (id: unknown, choice: unknown) => onboarding.answer(id, choice))
handle('onboarding:reset', (id?: unknown) => onboarding.reset(id))
handle('onboarding:experience', (answer: unknown) => onboarding.experience(answer))
handle('onboarding:resetHints', () => onboarding.resetHints())

// the setup guides (docs/guides/*.md): what the app needs but does not install, shown in the guide viewer (components/GuideViewer.tsx) and on GitHub alike
const GUIDES_DIR = resolve(__dirname, '../../docs/guides')
handle('guides:get', async (slug: unknown) => {
  if (typeof slug !== 'string' || !/^[a-z0-9-]{1,60}$/.test(slug)) throw new Error('Not the name of a guide.')
  try {
    // 'index' is the guides' own list; 'recommendations' sits next to their folder (docs/recommendations.md), and the guides link to it
    const file = slug === 'index' ? 'README.md' : slug === 'recommendations' ? '../recommendations.md' : `${slug}.md`
    return await readFile(join(GUIDES_DIR, file), 'utf8')
  } catch {
    throw new Error(`There is no guide called ${slug}.`)
  }
})

// ---------------------------------------------------------------- helpers

/** The address this PC uses to reach the network (no packets are sent by a UDP "connect"). */
let primaryIp: string | undefined
function detectPrimaryIp(): Promise<void> {
  return new Promise((done) => {
    const sock = createSocket('udp4')
    sock.on('error', () => {
      sock.close()
      done()
    })
    sock.connect(53, '192.0.2.1', () => {
      primaryIp = sock.address().address
      sock.close()
      done()
    })
  })
}

// VirtualBox and Hyper-V internal adapters are unreachable from phones (unless they carry the real route)
const VIRTUAL_MAC = /^(0a:00:27|08:00:27|00:15:5d|00:50:56|00:0c:29|00:1c:42)/i

const lanUrls = (): string[] => lanIps().map((ip) => `http://${ip}:${UI_PORT}`)

/** The addresses this PC has on the network, the one it reaches the network with first. */
function lanIps(): string[] {
  const ips: string[] = []
  if (primaryIp && primaryIp !== '0.0.0.0') ips.push(primaryIp)
  for (const addrs of Object.values(networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.family !== 'IPv4' || a.internal || ips.includes(a.address)) continue
      if (VIRTUAL_MAC.test(a.mac) || a.address.startsWith('169.254.')) continue
      ips.push(a.address)
    }
  }
  return ips
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(body))
}

async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > limit) throw new Error(`Upload too large (limit ${Math.round(limit / 1e6)} MB)`)
    chunks.push(chunk as Buffer)
  }
  return Buffer.concat(chunks)
}

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e))

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.mp3': 'audio/mpeg',
  '.flac': 'audio/flac',
  '.opus': 'audio/ogg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2'
}

/** Streams a file, honouring Range requests (mobile Safari will not play audio without them). */
async function sendFile(req: IncomingMessage, res: ServerResponse, file: string, cache: string): Promise<void> {
  let info
  try {
    info = await stat(file)
    if (!info.isFile()) throw new Error('not a file')
  } catch {
    return send(res, 404, { error: 'Not found' })
  }
  const type = TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream'
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '')
  const headers: Record<string, string | number> = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': cache }
  if (range && (range[1] || range[2])) {
    let start = range[1] ? Number(range[1]) : info.size - Number(range[2])
    let end = range[1] && range[2] ? Number(range[2]) : info.size - 1
    start = Math.max(0, start)
    end = Math.min(end, info.size - 1)
    if (start > end) {
      res.writeHead(416, { 'Content-Range': `bytes */${info.size}` })
      return void res.end()
    }
    res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${info.size}`, 'Content-Length': end - start + 1 })
    if (req.method === 'HEAD') return void res.end()
    return void createReadStream(file, { start, end }).pipe(res)
  }
  res.writeHead(200, { ...headers, 'Content-Length': info.size })
  if (req.method === 'HEAD') return void res.end()
  createReadStream(file).pipe(res)
}

/** Resolves a path under a root, refusing anything that escapes it. */
function inside(root: string, rel: string): string | undefined {
  const target = resolve(root, normalize(decodeURIComponent(rel)).replace(/^[\\/]+/, ''))
  return target === root || target.startsWith(root + sep) ? target : undefined
}

/** Where a media path ("chats/<id>/images/x.png", "lab/<session>/img-007.png") is on disk; nothing for a path that is not media. */
function mediaFile(rel: string): string | undefined {
  // only character, chat and persona folders are media; the settings and key files beside them are not
  return /^(characters|chats|persona)\//.test(rel)
    ? inside(resolve(store.libraryDir(), rel.split('/')[0]), rel.slice(rel.indexOf('/') + 1))
    : // a lab session's images, and nothing else from its folder (the conversation record sits beside them)
      /^lab\/[A-Za-z0-9_-]+\/[^/]+\.(png|jpg|webp|gif|mp4|m4v|mov|webm|mp3|flac|opus|ogg|wav)$/i.test(rel)
      ? inside(resolve(labConfig.sessionsDir()), rel.slice('lab/'.length))
      : // a saved test video of the shot library, with its picture and frame sheet
        SHOT_TEST_MEDIA.test(rel)
        ? inside(resolve(shotTestsDir()), rel.slice('shottests/'.length))
        : undefined
}

// ---------------------------------------------------------------- routes

async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://local')
  const path = url.pathname

  // Requests that change anything must come from the app itself. A page on another site can make the
  // browser send a request here (and this PC's own browser is trusted without a key), but not with
  // these content types, and not without the browser marking it cross-site.
  if (path.startsWith('/api/') && req.method !== 'GET' && req.method !== 'HEAD') {
    const type = (req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase()
    const wanted = req.method === 'PUT' ? 'application/octet-stream' : 'application/json'
    if (req.headers['sec-fetch-site'] === 'cross-site' || type !== wanted) return send(res, 403, { error: 'Forbidden' })
  }

  // What a browser fetches by itself, without the access key: the app's certificate authority (public
  // by its nature: it is what a device is told to trust), the service worker, the manifest and the icon.
  if (req.method === 'GET' || req.method === 'HEAD') {
    const plain = (type: string, body: string | Buffer, extra: Record<string, string> = {}): void => {
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache', ...extra })
      res.end(req.method === 'HEAD' ? undefined : body)
    }
    if (path === '/api/ca.crt') {
      if (!secure) return send(res, 404, { error: 'Https is not running, so there is no certificate to install.' })
      // Chrome on Android hands a file of the certificate type straight to the system's certificate
      // installer ("Open with"), which refuses a CA (it has to be installed from Settings) and leaves
      // no file behind for Settings to pick (found 2026-12-05 on a Pixel). As a plain download it
      // lands in Downloads. An iPhone needs the certificate type: that is what makes it offer the profile.
      const type = /android/i.test(req.headers['user-agent'] ?? '') ? 'application/octet-stream' : 'application/x-x509-ca-cert'
      return plain(type, secure.caDer, { 'Content-Disposition': 'attachment; filename="scene-chat-ca.crt"' })
    }
    if (path === '/api/sw.js') return plain('text/javascript; charset=utf-8', SERVICE_WORKER, { 'Service-Worker-Allowed': '/' })
    if (path === '/api/manifest.webmanifest') return plain('application/manifest+json', MANIFEST)
    if (path === '/api/icon.svg') return plain('image/svg+xml', ICON, { 'Cache-Control': 'public, max-age=86400' })
  }

  if (path === '/api/auth' && req.method === 'POST') {
    const { key } = JSON.parse((await readBody(req, 4096)).toString() || '{}') as { key?: string }
    return (await login(res, key ?? '')) ? send(res, 200, { ok: true }) : send(res, 401, { error: 'Wrong access key' })
  }

  const protectedRoute = path.startsWith('/api/') || path === '/events' || path.startsWith('/media/')
  if (protectedRoute && !(await isAuthorized(req))) return send(res, 401, { error: 'auth' })

  if (path === '/events') return addClient(res)

  if (path.startsWith('/api/call/') && req.method === 'POST') {
    const fn = handlers.get(decodeURIComponent(path.slice('/api/call/'.length)))
    if (!fn) return send(res, 404, { error: 'Unknown call' })
    try {
      const { args } = JSON.parse((await readBody(req, 8e6)).toString() || '{}') as { args?: unknown[] }
      const result = await (fn as (...a: unknown[]) => unknown)(...(args ?? []))
      return send(res, 200, { result: result ?? null })
    } catch (e) {
      return send(res, 500, { error: errText(e) })
    }
  }

  // uploads arrive as the raw file body (no multipart), named by query parameters
  if (path === '/api/upload/card' && req.method === 'PUT') {
    try {
      const c = await importCard(await readBody(req, 40e6), url.searchParams.get('name') ?? 'card.png')
      return send(res, 200, { result: c })
    } catch (e) {
      return send(res, 400, { error: errText(e) })
    }
  }
  if (path === '/api/upload/avatar' && req.method === 'PUT') {
    try {
      const c = await store.getCharacter(url.searchParams.get('id') ?? '')
      if (!c) throw new Error('Save the character first.')
      const ext = extname(url.searchParams.get('name') ?? '').toLowerCase()
      if (!['.png', '.jpg', '.jpeg', '.webp'].includes(ext)) throw new Error('Use a PNG, JPEG or WebP image.')
      const file = `avatar-${Date.now()}${ext}`
      await mkdir(store.charDir(c.id), { recursive: true })
      await writeFile(join(store.charDir(c.id), file), await readBody(req, 40e6))
      if (c.avatar) await rm(join(store.charDir(c.id), c.avatar), { force: true })
      // an uploaded picture has no known caption; reverse-generation will describe it instead
      return send(res, 200, { result: await store.saveCharacter({ ...c, avatar: file, avatarPrompt: undefined, avatarSeed: undefined }) })
    } catch (e) {
      return send(res, 400, { error: errText(e) })
    }
  }
  // a file of a saved test of the shot library, from the regression runner (scripts/shotset.mjs)
  if (path === '/api/upload/shottest' && req.method === 'PUT') {
    try {
      saveShotTestFile(url.searchParams.get('run') ?? '', url.searchParams.get('scene') ?? '', url.searchParams.get('name') ?? '', await readBody(req, 80e6))
      return send(res, 200, { result: true })
    } catch (e) {
      return send(res, 400, { error: errText(e) })
    }
  }
  // a recording of a character's voice, for a voice workflow that clones one (Character.localVoice.sample)
  if (path === '/api/upload/voice' && req.method === 'PUT') {
    try {
      const c = await store.getCharacter(url.searchParams.get('id') ?? '')
      if (!c) throw new Error('Save the character first.')
      const ext = extname(url.searchParams.get('name') ?? '').toLowerCase()
      if (!['.mp3', '.wav', '.flac', '.ogg', '.opus', '.m4a'].includes(ext)) throw new Error('Use an MP3, WAV, FLAC, OGG, Opus or M4A recording.')
      const file = `voice-${Date.now()}${ext}`
      await mkdir(store.charDir(c.id), { recursive: true })
      await writeFile(join(store.charDir(c.id), file), await readBody(req, 30e6))
      if (c.localVoice?.sample) await rm(join(store.charDir(c.id), c.localVoice.sample), { force: true })
      return send(res, 200, { result: await store.saveCharacter({ ...c, localVoice: { ...c.localVoice, sample: file } }) })
    } catch (e) {
      return send(res, 400, { error: errText(e) })
    }
  }

  // The audit API (audit.ts): the app's own calls behind the screen, for the engineer. Live mode only, and this PC only.
  if (path === '/api/audit' || path.startsWith('/api/audit/')) {
    if (!audit.DEV) return send(res, 404, { error: 'The audit API is served in live mode only.' })
    if (!isLocal(req)) return send(res, 403, { error: 'The audit API answers this PC only.' })
    const base: audit.Base = async (name, ...args) => {
      const fn = handlers.get(name)
      if (!fn) throw new Error(`Unknown call ${name}`)
      return (fn as (...a: unknown[]) => unknown)(...args)
    }
    if (path.startsWith('/api/audit/call/') && req.method === 'POST') {
      try {
        const body = JSON.parse((await readBody(req, 8e6)).toString() || '{}') as { args?: unknown; wait?: unknown }
        return send(res, 200, await audit.call(decodeURIComponent(path.slice('/api/audit/call/'.length)), Array.isArray(body.args) ? body.args : [], Number(body.wait) || 0, base))
      } catch (e) {
        return send(res, 500, { error: await audit.errorSeen(e) })
      }
    }
    if (path.startsWith('/api/audit/media/') && (req.method === 'GET' || req.method === 'HEAD')) {
      const rel = path.slice('/api/audit/media/'.length)
      const file = mediaFile(rel)
      if (!file) return send(res, 403, { error: 'Forbidden' })
      const answer = await audit.media(decodeURIComponent(rel), file)
      if (!answer.serve) return send(res, answer.status, answer.body)
      return sendFile(req, res, file, 'no-store')
    }
    if (req.method === 'GET') return send(res, 200, (await audit.call('help', [], 0, base)).result)
    return send(res, 404, { error: 'Unknown route' })
  }

  // a tile of a blind trial, by the random name its card gives it: the file's own name would say when it was made
  const blindTile = /^\/media\/trial\/([A-Za-z0-9_-]+)\/(trl-\d+)\/([A-Za-z0-9_-]+)$/.exec(path)
  if (blindTile && (req.method === 'GET' || req.method === 'HEAD')) {
    const file = await lab.trialMediaFile(blindTile[1], blindTile[2], blindTile[3]).catch(() => undefined)
    if (!file) return send(res, 404, { error: 'Not found' })
    // not kept by the device: the same name serves the same file, but a reveal is no reason to cache it
    return sendFile(req, res, file, 'private, no-store')
  }

  if (path.startsWith('/media/')) {
    const file = mediaFile(path.slice('/media/'.length))
    if (!file) return send(res, 403, { error: 'Forbidden' })
    // media file names are unique per render, so they can be cached hard on the device
    return sendFile(req, res, file, 'private, max-age=31536000, immutable')
  }

  if (path.startsWith('/api/')) return send(res, 404, { error: 'Unknown route' })

  // the web app itself (production build); unknown paths fall back to index.html
  if (!existsSync(CLIENT_DIR)) {
    res.writeHead(503, { 'Content-Type': 'text/plain' })
    return void res.end('The web app is not built yet. Run "npm run build", or use "npm run dev" for live mode.')
  }
  const asset = path !== '/' ? inside(CLIENT_DIR, path) : undefined
  if (asset && existsSync(asset) && (await stat(asset)).isFile())
    return sendFile(req, res, asset, path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache')
  return sendFile(req, res, join(CLIENT_DIR, 'index.html'), 'no-cache')
}

// ---------------------------------------------------------------- https

/** The certificates the https listener runs with; absent while it is off or could not start (httpsError says why). */
let secure: tls.Tls | undefined
let httpsError: string | undefined

/**
 * Live mode: the web app comes from the Vite dev server, which speaks plain http. Over https the
 * app's own calls are answered here as always, and everything else (the page, its scripts) is
 * fetched from Vite on this machine and passed on. Nothing that Vite would hand back to this server
 * (vite.config.mts proxies /api, /media and /events) goes that way round: it is answered here, where
 * the device's address is the connection's own.
 */
const ownRoute = (path: string): boolean => /^\/(api|media|events)/.test(path)

function passToUi(req: IncomingMessage, res: ServerResponse): void {
  // the device's address as this server saw it, not as the device claims it (auth.ts clientAddress)
  const headers = { ...req.headers, 'x-forwarded-for': req.socket.remoteAddress ?? '' }
  const up = httpRequest({ host: '127.0.0.1', port: UI_PORT, method: req.method, path: req.url, headers }, (r) => {
    res.writeHead(r.statusCode ?? 502, r.headers)
    r.pipe(res)
  })
  up.on('error', () => {
    if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain' })
    res.end('The live UI server is not answering.')
  })
  req.pipe(up)
}

async function startHttps(): Promise<void> {
  if (!HTTPS_PORT) return
  try {
    secure = await tls.ensure(lanIps())
  } catch (e) {
    httpsError = `The app could not make its certificate: ${errText(e)}`
    return
  }
  const live = UI_PORT !== PORT
  const server = createHttpsServer({ key: secure.key, cert: secure.cert }, (req, res) => {
    if (live && !ownRoute(new URL(req.url ?? '/', 'http://local').pathname)) return passToUi(req, res)
    route(req, res).catch((e) => {
      if (!res.headersSent) send(res, 500, { error: errText(e) })
      else res.end()
    })
  })
  server.requestTimeout = 0
  // live mode: the dev server's hot-reload socket, passed through as it is
  server.on('upgrade', (req, socket, head) => {
    if (!live) return socket.destroy()
    const up = connect(UI_PORT, '127.0.0.1', () => {
      const lines = [`${req.method} ${req.url} HTTP/1.1`]
      for (let i = 0; i < req.rawHeaders.length; i += 2) lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`)
      up.write(`${lines.join('\r\n')}\r\n\r\n`)
      if (head.length) up.write(head)
      socket.pipe(up)
      up.pipe(socket)
    })
    up.on('error', () => socket.destroy())
    socket.on('error', () => up.destroy())
  })
  server.on('error', (e: NodeJS.ErrnoException) => {
    // the app runs without it: only notifications on other devices need it
    secure = undefined
    httpsError = e.code === 'EADDRINUSE' ? `Port ${HTTPS_PORT} is in use by another program, so https is off. Set SCENECHAT_HTTPS_PORT to a free port.` : `Https could not start: ${errText(e)}`
    console.error(`  Https: ${httpsError}`)
  })
  server.listen(HTTPS_PORT, HOST, () => {
    for (const ip of lanIps()) console.log(`  Over https:        https://${ip}:${HTTPS_PORT}   (for notifications on a phone: Settings → Notifications)`)
  })
}

// ---------------------------------------------------------------- start

function pollComfy(): void {
  // with no device connected nobody is looking; a device that connects asks for the status itself
  const tick = async (): Promise<void> => {
    if (clientCount()) broadcast('comfy:status', await comfy.status(await store.getSettings()))
  }
  void tick()
  setInterval(() => void tick(), 4000).unref()
}

async function main(): Promise<void> {
  await mkdir(store.libraryDir(), { recursive: true })
  // the first-times record begins before anything at the start writes the library (firstpick saves the settings): on a new install
  // there is then no settings file yet, and the owner is rightly taken for a new one (onboarding.ts, `existing`)
  await onboarding.state().catch((e) => console.error(`  Could not read the first-times record: ${errText(e)}`))
  // the files kept under a name that says they are private ended in -nsfw before 2026-12-17: once, before anything reads
  // the library, every such file and folder of the data folder takes its -private name (privatefiles.ts; counts only in the log)
  try {
    const r = privatefiles.migrateNames(store.dataDir(), store.libraryDir())
    if (r.ran && (r.renamed || r.skipped || r.failed))
      console.log(`  Private file names: ${r.renamed} renamed from -nsfw to -private${r.skipped ? `, ${r.skipped} left as they were (the new name was taken)` : ''}${r.failed ? `, ${r.failed} could not be renamed (tried again at the next start)` : ''}`)
  } catch (e) {
    console.error(`  Could not rename the private files (tried again at the next start): ${errText(e)}`)
  }
  // settings that named a model for one kind of turn are rulesets now (legacy.ts): moved once, here, and said
  await legacy.move().then(
    (moved) => moved.length && console.log(`  Moved from Settings to rulesets: ${moved.join('; ')}`),
    (e) => console.error(`  Could not move the old model settings to rulesets: ${errText(e)}`)
  )
  // no writer or director of the app's own: the first start picks one from OpenRouter's roleplay list and asks (firstpick.ts); not waited for
  void firstpick.atStart().then(
    (said) => said && console.log(`  ${said}`),
    (e) => console.error(`  Could not pick a writer and a director: ${errText(e)}`)
  )
  // nor a model for the lab: picked from OpenRouter's programming list the same way, and asked (firstpick.ts)
  void firstpick.labAtStart().then(
    (said) => said && console.log(`  ${said}`),
    (e) => console.error(`  Could not pick a model for the lab: ${errText(e)}`)
  )
  // every video model that has a job has a pack (packs.ts): made here for the ones from before there were packs, with no wording of their own
  // (first the numbers of each workflow as the profiles have them now: a pack puts those on a job)
  await videos.rememberNumbers((await store.getSettings()).video).catch(() => undefined)
  // the default style is in the library (styles.ts): written once, here, for a library from before there were styles
  try {
    const made = styles.ensure()
    if (made.length) console.log(`  Styles: ${made.join('; ')}`)
  } catch (e) {
    console.error(`  Could not write the default style: ${errText(e)}`)
  }
  // every style owns its values (stylepin.ts): once, every style from before is given all of them, as it is made now (counts only in the log)
  await stylepin.pinAtStart().then(
    (r) => r.ran && console.log(`  Styles: ${r.record.styles.pinned} of ${r.record.styles.count} made to hold all their own values (${r.record.styles.alreadyWhole} did already), backup in library/${r.record.backup.folder}`),
    (e) => console.error(`  Could not give the styles their own values (tried again at the next start): ${errText(e)}`)
  )
  await packs.ensure(await store.getSettings(), rulesets.library()).then(
    (made) => made.length && console.log(`  Model packs: ${made.join('; ')}`),
    (e) => console.error(`  Could not make the model packs: ${errText(e)}`)
  )
  // a picture pack for every adopted picture workflow (slice 2 of styles)
  try {
    const made = packs.ensurePictures()
    if (made.length) console.log(`  Picture packs: ${made.join('; ')}`)
  } catch (e) {
    console.error(`  Could not make the picture packs: ${errText(e)}`)
  }
  // rule isolation: once, every model a style uses is given what it was told before as its own rules (counts only in the log)
  await isolationmigrate.migrateAtStart().then(
    (r) => r.ran && console.log(`  Rule isolation: ${r.record.report.texts.write} texts carried over to ${r.record.report.packs.picture + r.record.report.packs.video} models, backup in library/${r.record.backup.folder}`),
    (e) => console.error(`  Could not carry the rules over to rule isolation (tried again at the next start): ${errText(e)}`)
  )
  await detectPrimaryIp()
  const key = await getAccessKey()
  const server = createServer((req, res) => {
    route(req, res).catch((e) => {
      if (!res.headersSent) send(res, 500, { error: errText(e) })
      else res.end()
    })
  })
  server.requestTimeout = 0 // SSE streams and long turns stay open
  server.on('error', (e: NodeJS.ErrnoException) => {
    console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is already in use — is Scene Chat already running?` : e)
    process.exit(1)
  })
  server.listen(PORT, HOST, () => {
    const urls = lanUrls()
    console.log(`\n  Scene Chat is running.\n`)
    console.log(`  On this PC:        http://localhost:${UI_PORT}`)
    for (const u of urls) console.log(`  On your network:   ${u}`)
    console.log(`  Access key:        ${key}   (other devices enter this once — or scan the QR code in Settings → Phone & other devices)\n`)
    void startHttps()
    // downloads of the lab that were under way when the app stopped go on from the pieces they have
    void labDownloads.resume().catch(() => undefined)
    // and a lab turn that a restart cut off: what ComfyUI finished for it since is brought into its session
    void lab.resumeInterrupted().catch(() => undefined)
    // the names of the library's files follow the screen's ratings from here on (screenfiles.ts)
    screenfiles.start({ sessions: lab.settleSessionNames })
    // from here on a finished reply or lab turn is told to whoever is not looking (not from the command line's own runs)
    notify.serve()
    // ComfyUI is started with the app when Settings say so (Settings → Connections), with Comfy Desktop or in
    // the background; a job that needs it later starts it too
    void store.getSettings().then((s) => comfy.ensureRunning(s)).then(
      () => undefined,
      (e) => console.error(`  ComfyUI: ${errText(e)}`)
    )
  })
  pollComfy()
  balances.serve()
}

void main()

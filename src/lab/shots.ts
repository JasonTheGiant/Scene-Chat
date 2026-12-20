import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import * as calls from '../server/calls'
import * as comfy from '../server/comfy'
import * as pipeline from '../server/pipeline'
import { getChat } from '../server/store'
import { withStyle } from '../server/stylescope'
import type { Style } from '../shared/styles'
import type { Swipe } from '../shared/types'
import type { LabTrialCard, LabTrialChange, TrialRender, TurnStage } from '../shared/lab'
import { lostWords, type KeptTrial, type TrialLayout } from './trial'
import { cardOf } from './trialcard'
import type { StageResult } from './trialstages'
import type { ImageRecord, Run } from './tools'

/**
 * The single-shot tools on the trial's core (docs/trial-tool.md, slice 5). A single shot is a trial
 * of one variant and one run, made at once and not kept as a trl-: what it shares with the trial is
 * done here, around the tool, for all nine alike:
 *
 * - the arguments: the names the trial uses for the same input are taken (caption,
 *   caption_model, director, sent_as, motion_prompt, sound_prompt, end_image, line), and every old
 *   name still is; both with different values is refused in words;
 * - a call that lost its main argument (the chat, a chat_replay_with's change, render's prompt,
 *   run_graph's graph) is refused in the trial's wording (lostWords), before anything is asked of a
 *   model or of ComfyUI;
 * - the measures: every text model call made inside is metered as a trial's stage is (calls.metered:
 *   model, calls, tokens, what it was charged), and every ComfyUI job as a trial's render is (the
 *   PC's memory at its peak, how many jobs: comfy.withJobHooks); nothing is told to the session's
 *   restart record that the tool did not tell it before;
 * - the answer: the same facts under the same names in every tool (made, runSeconds, textModels,
 *   charged, texts), beside the tool's own fields, which stay;
 * - the record: what the call made as a trial of one (a layout of one tile, its stages as
 *   StageResults), so that the owner's row shows it with the trial's tile and details pane
 *   (trialcard.ts cardOf, unchanged).
 *
 * What each tool makes stays its own: chat_replay renders on the picture's own seed, render takes
 * references and up to four pictures, chat_video extends and keeps its parts, run_graph is brought
 * back after a restart, chat_rerun makes a reply that has no answer yet. Those paths are the tools'
 * and are not run through the trial's makers (see docs/trial-tool.md, "What slice 5 settled").
 */

export const SHOT_TOOLS = ['chat_replay', 'chat_replay_with', 'chat_recaption', 'chat_direct', 'chat_rerun', 'chat_video', 'chat_voice', 'render', 'run_graph'] as const
export type ShotTool = (typeof SHOT_TOOLS)[number]
export const isShot = (name: string): name is ShotTool => (SHOT_TOOLS as readonly string[]).includes(name)

/**
 * The names a single shot takes now, by tool: the name the trial gives the same input → the name the
 * tool has read until now, which it still takes. chat, message, turn, seed, label, rating and workflow
 * were one name in every tool already.
 */
export const RENAMED: Partial<Record<ShotTool, Record<string, string>>> = {
  chat_replay_with: { caption: 'prompt' },
  chat_recaption: { caption_model: 'model' },
  chat_direct: { director: 'model' },
  chat_rerun: { caption_model: 'caption', sent_as: 'sentAs' },
  chat_video: { motion_prompt: 'prompt', sound_prompt: 'soundPrompt', end_image: 'lastImage' },
  chat_voice: { line: 'text' }
}

/** What a refusal of each tool says was not made, in the house words (NOTHING WAS ...). */
const NOTHING: Record<ShotTool, string> = {
  chat_replay: 'RENDERED',
  chat_replay_with: 'RENDERED',
  chat_recaption: 'WRITTEN',
  chat_direct: 'WRITTEN',
  chat_rerun: 'MADE',
  chat_video: 'RENDERED',
  chat_voice: 'RENDERED',
  render: 'RENDERED',
  run_graph: 'RUN'
}

/** How each tool is written, for a refusal. */
const WRITTEN_AS: Record<ShotTool, string> = {
  chat_replay: '{"chat": "<chat id>", "message": "<reply id>", "rating": "public"}',
  chat_replay_with: '{"caption": "<the whole caption>", "chat": "<chat id>", "message": "<reply id>", "rating": "public"}',
  chat_recaption: '{"chat": "<chat id>", "message": "<reply id>"}',
  chat_direct: '{"chat": "<chat id>", "message": "<reply id>"}',
  chat_rerun: '{"chat": "<chat id>", "rating": "public"}',
  chat_video: '{"chat": "<chat id>", "message": "<reply id>", "promptFrom": "app", "rating": "public"}',
  chat_voice: '{"chat": "<chat id>", "message": "<reply id>"}',
  render: '{"prompt": "<the whole prompt>", "rating": "public"}',
  run_graph: '{"workflow": "<saved workflow>", "values": {"prompt": "..."}, "rating": "public"}'
}

/** A single shot refused in the common words: what was wrong, what arrived, that nothing was made, that the same call fails the same way, how it is written. */
export function refuseShot(tool: ShotTool, what: string, a: Record<string, unknown>, how?: string): Error {
  return new Error(lostWords(what, a, how ?? `${tool} is written ${WRITTEN_AS[tool]}.`, NOTHING[tool]))
}

/** The arguments with the old names the tool reads filled in from the new ones; the two with different values is refused. */
export function readNames(tool: ShotTool, a: Record<string, unknown>): Record<string, unknown> {
  const table = RENAMED[tool]
  if (!table) return a
  const out = { ...a }
  for (const [now, old] of Object.entries(table)) {
    if (!(now in a)) continue
    if (old in a && JSON.stringify(a[old]) !== JSON.stringify(a[now]))
      throw refuseShot(tool, `${now} and ${old} both arrived, with different values: they are one argument (${old} is its old name, still taken).`, a, `Send the call again with ${now} alone.`)
    out[old] = a[now]
    delete out[now]
  }
  return out
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/**
 * The main argument of a single shot, lost on the way: refused before anything is asked of anyone.
 * The chat for the chat_ tools; render's prompt; run_graph's graph or workflow. (chat_replay_with's
 * change, chat_video's promptFrom and chat_direct's thinking without a model are refused by the tools
 * themselves, in the same words, where they read them.)
 */
export function lostOf(tool: ShotTool, a: Record<string, unknown>): void {
  if (tool.startsWith('chat_') && !str(a.chat))
    throw refuseShot(tool, `No chat arrived with this call${a.chat !== undefined ? ` (chat arrived as ${JSON.stringify(a.chat)?.slice(0, 40)})` : ''}: ${tool} needs the id of a chat (chats lists them), written first.`, a)
  if (tool === 'render' && !str(a.prompt))
    throw refuseShot(tool, 'No prompt arrived with this call: render renders a prompt, the whole of it. If you wrote one, it was lost on the way.', a, 'Send the call again with prompt first and whole: {"prompt": "<the whole prompt>", "rating": "public"}.')
}

// ---------- the measures ----------

/** One text model's calls inside a single shot. */
export interface ShotSpent {
  model: string
  calls: number
  tokensRead: number
  tokensWritten: number
  charged?: number
}

interface Measured {
  spent: Map<string, ShotSpent>
  peakRamGB?: number
  peakVramGB?: number
  jobs: number
  seconds: number
}

/**
 * Runs a single shot on the shared core: its arguments read (readNames, lostOf), its text model calls
 * and ComfyUI jobs measured, its answer given the common facts (factsOf), and what it made kept as a
 * trial of one for the owner's row (run.shotKept). tool.run is the tool's own work, unchanged.
 */
export async function runShot(tool: { name: string; run: (a: Record<string, unknown>, run: Run) => Promise<unknown> }, raw: Record<string, unknown>, run: Run): Promise<unknown> {
  const name = tool.name as ShotTool
  const a = readNames(name, raw)
  lostOf(name, a)
  const m: Measured = { spent: new Map(), jobs: 0, seconds: 0 }
  const peak = { ram: 0, vram: 0 }
  const started = Date.now()
  const style = await styleOfShot(name, a, run)
  const result = await withStyle(style.style, () => calls.metered(
    (model, usage) => {
      const s = m.spent.get(model) ?? { model, calls: 0, tokensRead: 0, tokensWritten: 0 }
      s.calls++
      s.tokensRead += usage?.prompt_tokens ?? 0
      s.tokensWritten += usage?.completion_tokens ?? 0
      if (typeof usage?.cost === 'number') s.charged = (s.charged ?? 0) + usage.cost
      m.spent.set(model, s)
    },
    () =>
      comfy.withJobHooks(
        {
          // counted only: the session is told of a job (for a restart) by the tools that tell it, as before
          queued: () => void m.jobs++,
          memory: (x) => {
            peak.ram = Math.max(peak.ram, x.ramUsedGB ?? 0)
            peak.vram = Math.max(peak.vram, x.vramUsedGB ?? 0)
          }
        },
        () => tool.run(a, run)
      )
  ), style.chat)
  m.seconds = Math.round((Date.now() - started) / 100) / 10
  m.peakRamGB = peak.ram || undefined
  m.peakVramGB = peak.vram || undefined
  if (!isObj(result) || 'error' in result) return result
  const out: Record<string, unknown> = { ...result }
  for (const [k, v] of Object.entries(factsOf(name, a, result, m))) if (!(k in out) && v !== undefined) out[k] = v
  const rec = recordOf(name, a, result, run.images, m)
  if (rec) run.shotKept?.(rec)
  return out
}

/**
 * The style a single shot is made in (docs/styles.md), as a trial's base: the style its turn was made
 * in (a reply of the chat, or a turn of this session), else its chat's. A shot with no chat (render,
 * run_graph): the default style of the character it names, else the app's.
 */
async function styleOfShot(name: ShotTool, a: Record<string, unknown>, run: Run): Promise<{ style: Style; chat?: string }> {
  const turnId = str(a.turn)?.toLowerCase()
  const kept = turnId && /^trn-\d+$/.test(turnId) ? await readFile(join(run.dir, `${turnId}.json`), 'utf8').then((t) => JSON.parse(t) as { chat?: string; swipe?: Swipe }, () => undefined) : undefined
  const chatId = str(a.chat) ?? kept?.chat
  const chat = name.startsWith('chat_') && chatId ? await getChat(chatId).catch(() => undefined) : undefined
  if (!chat) return { style: await pipeline.styleOfCard(str(a.character)) }
  const message = str(a.message) ?? 'last'
  // "last": the last reply with a picture, as the shots that work on a picture read it; else the last reply
  const replies = [...chat.messages].reverse().filter((x) => x.role === 'assistant')
  const reply = kept?.swipe
    ? undefined
    : message === 'last'
      ? (replies.find((x) => !!(x.swipes[x.sel] ?? x.swipes[0])?.image) ?? replies[0])
      : chat.messages.find((x) => x.id === message)
  const swipe = kept?.swipe ?? (reply ? (reply.swipes[reply.sel] ?? reply.swipes[0]) : undefined)
  return { style: await pipeline.styleOfTurn(chat, swipe), chat: chat.id }
}

/** The ids a single shot's answer names as made by it: pictures, videos, sounds, and a turn or prompt it kept. */
function madeOf(r: Record<string, unknown>): { media: string[]; texts: string[] } {
  const media: string[] = []
  const add = (v: unknown): void => {
    if (typeof v === 'string' && /^(img|vid|aud)-\d+$/.test(v)) media.push(v)
    else if (isObj(v) && typeof v.id === 'string') add(v.id)
    else if (isObj(v) && typeof v.image === 'string') add(v.image)
    else if (isObj(v) && typeof v.video === 'string') add(v.video)
  }
  for (const k of ['image', 'video', 'audio']) add(r[k])
  for (const k of ['images', 'videos', 'sounds']) if (Array.isArray(r[k])) (r[k] as unknown[]).forEach(add)
  // chat_rerun: the turn's picture, last picture and video
  for (const k of ['picture', 'lastPicture']) if (isObj(r[k]) && typeof (r[k] as { image?: unknown }).image === 'string') add((r[k] as { image: string }).image)
  if (isObj(r.video) && typeof (r.video as { video?: unknown }).video === 'string') add((r.video as { video: string }).video)
  const texts = [r.turn, r.promptId].filter((x): x is string => typeof x === 'string' && /^(trn|prm)-\d+$/.test(x))
  return { media: [...new Set(media)], texts }
}

/**
 * The facts every single shot's answer gives under the same names (slice 5), beside its own fields:
 * made (the ids it made; none when it answered with what the session had), runSeconds (with seconds
 * and loadSeconds where the tool gives them), textModels and charged (what each text model was asked
 * and charged inside the call), texts (a turn or a prompt it kept). Only facts that do not change
 * from one identical call to the next: an answer given again word for word stays word for word.
 */
export function factsOf(tool: ShotTool, a: Record<string, unknown>, r: Record<string, unknown>, m: Pick<Measured, 'spent'>): Record<string, unknown> {
  const { media, texts } = madeOf(r)
  const made = r.samePictureAs !== undefined || r.answeredFrom !== undefined ? [] : [...media, ...texts]
  const seconds = num(r.seconds)
  const load = num(r.loadSeconds)
  const spent = [...m.spent.values()]
  const charged = spent.some((s) => s.charged !== undefined) ? Math.round(spent.reduce((n, s) => n + (s.charged ?? 0), 0) * 1e6) / 1e6 : undefined
  return {
    made,
    runSeconds: seconds !== undefined && load !== undefined ? Math.max(0, Math.round((seconds - load) * 10) / 10) : undefined,
    textModels: spent.length ? spent.map((s) => ({ ...s, ...(s.charged !== undefined ? { charged: Math.round(s.charged * 1e6) / 1e6 } : {}) })) : undefined,
    charged,
    texts: texts.length ? texts : undefined
  }
}

// ---------- the record: a trial of one ----------

/** A single shot as it is kept for the owner's row: one tile of a trial of one (session.ts keeps it beside the row, shot-<item>.json). */
export interface ShotRecord {
  tool: ShotTool
  at: string
  label?: string
  make: TurnStage
  shows: TrialLayout['shows']
  /** What it was made from, in words. */
  base: string
  /** What the call changed, in words (the tile's group head). */
  changes: LabTrialChange[]
  line: TrialLayout['tiles'][number]['line']
  results: Record<string, StageResult>
}

/** A render as the trial's card reads one, from the session's media record and the shot's measures. */
function renderOf(images: Map<string, ImageRecord>, id: string, sameAs: boolean, m: Measured, kind?: TrialRender['kind']): TrialRender {
  const rec = images.get(id)
  const i = (rec?.info ?? {}) as Record<string, unknown>
  const seconds = num(i.seconds)
  const load = num(i.loadSeconds)
  return {
    kind: kind ?? (rec?.video ? 'video' : rec?.audio ? 'voice' : 'picture'),
    image: id,
    ...(sameAs ? { sameAs: true } : {}),
    renderPrint: String(i.renderPrint ?? ''),
    seed: num(i.seed) ?? 0,
    unet: str(i.unet),
    steps: num(i.steps),
    cfg: num(i.cfg),
    sampler: str(i.sampler),
    scheduler: str(i.scheduler),
    width: num(i.width),
    height: num(i.height),
    workflow: str(i.workflow),
    group: '',
    ...(sameAs
      ? {}
      : {
          seconds,
          loadSeconds: load,
          runSeconds: seconds !== undefined && load !== undefined ? Math.max(0, Math.round((seconds - load) * 10) / 10) : undefined,
          peakRamGB: m.peakRamGB,
          peakVramGB: m.peakVramGB,
          jobs: m.jobs || undefined
        })
  }
}

/** A written stage of a single shot, with what its text models came to. */
function writtenOf(stage: TurnStage, text: string, spent: ShotSpent[], seconds?: number): StageResult {
  const calls = spent.reduce((n, s) => n + s.calls, 0)
  const priced = spent.some((s) => s.charged !== undefined)
  return {
    print: `shot:${stage}`,
    stage,
    how: 'made',
    text,
    madeFor: 'shot',
    ...(spent.length ? { models: spent.map((s) => s.model) } : {}),
    ...(calls ? { calls, tokensRead: spent.reduce((n, s) => n + s.tokensRead, 0), tokensWritten: spent.reduce((n, s) => n + s.tokensWritten, 0) } : {}),
    ...(priced ? { charged: Math.round(spent.reduce((n, s) => n + (s.charged ?? 0), 0) * 1e6) / 1e6 } : {}),
    ...(seconds !== undefined ? { seconds } : {})
  }
}

const said = (name: string, v: unknown): LabTrialChange => ({
  name,
  said: typeof v === 'string' ? (v.length > 80 ? `${name}: a new text of ${v.length} characters` : `${name}: ${v}`) : `${name}: ${JSON.stringify(v)?.slice(0, 120)}`
})

/** The arguments that changed something, under the names the tool list shows now (the call is read under the old ones, readNames). */
function changesOf(tool: ShotTool, a: Record<string, unknown>, names: string[]): LabTrialChange[] {
  const shown = Object.fromEntries(Object.entries(RENAMED[tool] ?? {}).map(([now, old]) => [old, now]))
  return names.filter((n) => a[n] !== undefined && a[n] !== null && a[n] !== '').map((n) => said(shown[n] ?? n, a[n]))
}

const baseWords = (a: Record<string, unknown>): string => `the chat ${String(a.chat ?? '')}, ${str(a.message) && a.message !== 'last' ? `the reply ${String(a.message)}` : 'its last reply'}`

/**
 * What a single shot made, as a trial of one: the stages its call went through, each a StageResult,
 * and the one tile that shows the last. Undefined when the call made nothing to show, or more than one
 * picture (render with count): that row keeps its pictures as they are.
 */
export function recordOf(tool: ShotTool, a: Record<string, unknown>, r: Record<string, unknown>, images: Map<string, ImageRecord>, m: Measured): ShotRecord | undefined {
  const at = new Date().toISOString()
  const label = str(a.label)
  const spent = [...m.spent.values()]
  const one = (stage: TurnStage, shows: ShotRecord['shows'], base: string, changes: LabTrialChange[], media: string | undefined, sameAs = false, kind?: TrialRender['kind'], written?: StageResult): ShotRecord | undefined => {
    if (!media || !images.has(media)) return undefined
    const results: Record<string, StageResult> = {}
    const line: ShotRecord['line'] = []
    if (written) {
      results[written.print] = written
      line.push({ stage: written.stage, print: written.print, how: 'made' })
    }
    const print = `shot:${stage}`
    results[print] = { print, stage, how: 'made', text: '', madeFor: 'shot', render: renderOf(images, media, sameAs, m, kind) }
    line.push({ stage, print, how: 'made' })
    return { tool, at, label, make: stage, shows, base, changes, line, results }
  }
  const text = (stage: TurnStage, base: string, changes: LabTrialChange[], words: string | undefined): ShotRecord | undefined => {
    if (words === undefined) return undefined
    const w = writtenOf(stage, words, spent, m.seconds)
    return { tool, at, label, make: stage, shows: 'text', base, changes, line: [{ stage, print: w.print, how: 'made' }], results: { [w.print]: w } }
  }
  switch (tool) {
    case 'chat_replay':
    case 'chat_replay_with': {
      const twin = str(r.samePictureAs)
      const changed = Array.isArray(r.changed) ? (r.changed as string[]) : []
      // words of the caption changed by find and put: said as the trial says such a change
      const edit = typeof a.find === 'string' && typeof a.put === 'string' ? [{ name: 'caption', said: `caption: "${a.find.slice(0, 120)}" becomes "${a.put.slice(0, 120)}"` }] : []
      return one('picture', 'picture', `the picture of ${baseWords(a)}`, [...edit, ...changesOf(tool, a, edit.length ? changed.filter((n) => n !== 'prompt') : changed)], twin ?? str(r.image), !!twin)
    }
    case 'render': {
      const list = Array.isArray(r.images) ? (r.images as { id?: unknown }[]) : []
      if (list.length !== 1) return undefined
      return one('picture', 'picture', 'a prompt on its own', changesOf(tool, a, ['unet', 'loras', 'steps', 'cfg', 'sampler', 'scheduler', 'seed', 'aspect', 'width', 'height', 'references', 'picture_workflow']), str(list[0]?.id))
    }
    case 'run_graph': {
      const ids = [...((r.images as string[]) ?? []), ...((r.videos as string[]) ?? []), ...((r.sounds as string[]) ?? [])]
      if (ids.length !== 1) return undefined
      const rec = images.get(ids[0])
      const stage: TurnStage = rec?.video ? 'video' : rec?.audio ? 'sound' : 'picture'
      return one(stage, stage, str(a.workflow) ? `the saved workflow ${String(a.workflow)}` : 'a graph of its own', changesOf(tool, a, ['values', 'set']), ids[0], false, rec?.video ? 'video' : rec?.audio ? 'sound' : 'graph')
    }
    case 'chat_video': {
      const prompts = Array.isArray(r.prompts) ? (r.prompts as unknown[]).map(String) : str(r.prompt) ? [String(r.prompt)] : undefined
      const changes = changesOf(tool, a, ['prompt', 'workflow', 'extendWorkflow', 'lastImage', 'shots', 'camera', 'happens', 'line', 'seconds', 'fps', 'parts', 'quality', 'extend', 'replay'])
      const base = str(a.turn) ? `the turn ${String(a.turn)} of this session` : `the picture of ${baseWords(a)}`
      if (a.promptOnly === true || a.promptOnly === 'true') return text('motion_prompt', base, changes, prompts?.join('\n\n'))
      const written = spent.length && prompts ? writtenOf('motion_prompt', prompts.join('\n\n'), spent) : undefined
      return one('video', 'video', base, changes, str(r.video), false, 'video', written)
    }
    case 'chat_voice':
      return one('voice', 'sound', `the reply of ${baseWords(a)}`, changesOf(tool, a, ['text', 'workflow', 'chunk', 'seed']), str(r.audio), false, 'voice')
    case 'chat_recaption':
      return text('caption', baseWords(a), changesOf(tool, a, ['model', 'tags']), str(r.caption))
    case 'chat_direct':
      return text('direction', baseWords(a), changesOf(tool, a, ['model', 'thinking']), directionWords(r))
    case 'chat_rerun': {
      const changes = changesOf(tool, a, ['writer', 'director', 'caption', 'sentAs', 'quality', 'thinking', 'stopAfter', 'seed'])
      const base = `${baseWords(a)}, made again from the writer on`
      const picture = isObj(r.picture) ? str(r.picture.image) : undefined
      const video = isObj(r.video) ? str(r.video.video) : undefined
      const words = str(r.caption) ?? (isObj(r.picture) ? str(r.picture.caption) ?? str(r.picture.prompt) : undefined) ?? str(r.reply)
      const written = words !== undefined ? writtenOf(picture || video ? 'caption' : str(r.caption) ? 'caption' : 'reply', words, spent, m.seconds) : undefined
      if (video) return one('video', 'video', base, changes, video, false, 'video', written)
      if (picture) return one('picture', 'picture', base, changes, picture, false, 'picture', written)
      return written ? { tool, at, label, make: written.stage, shows: 'text', base, changes, line: [{ stage: written.stage, print: written.print, how: 'made' }], results: { [written.print]: written } } : undefined
    }
  }
}

/** A direction in a few lines, for the tile of chat_direct: what it decided for the picture. */
function directionWords(r: Record<string, unknown>): string | undefined {
  const d = isObj(r.direction) ? r.direction : r
  const image = isObj(d.image) ? d.image : undefined
  const brief = str(image?.brief) ?? str(image?.prompt) ?? str(image?.caption)
  if (brief) return brief
  return d === r ? undefined : JSON.stringify(d, null, 1).slice(0, 4000)
}

/** A single shot's record as a kept trial of one, so that the trial's card is made of it unchanged. */
export function shotTrial(id: string, rec: ShotRecord): KeptTrial {
  const tile = { key: `${rec.tool}|1`, variant: rec.tool, run: 1, line: rec.line }
  const renders = Object.values(rec.results).filter((r) => r.render && !r.render.sameAs).length
  const writings = Object.values(rec.results).reduce((n, r) => n + (r.calls ?? 0), 0)
  return {
    id,
    at: rec.at,
    ended: rec.at,
    key: '',
    call: { label: rec.label, blind: false } as KeptTrial['call'],
    seed: 0,
    results: rec.results,
    layout: { base: rec.base, make: rec.make, shows: rec.shows, repeats: 1, variants: [{ name: rec.tool, changes: rec.changes }], tiles: [tile], estimate: { renders, writings, gpuSeconds: 0 } }
  }
}

/** The owner's one-tile card of a single shot: the trial's card of a trial of one. */
export function shotCard(rec: ShotRecord, o: { sessionId: string; itemId: string; images: Map<string, ImageRecord> }): LabTrialCard | undefined {
  return cardOf(shotTrial(`shot-${o.itemId}`, rec), { sessionId: o.sessionId, itemId: o.itemId, images: o.images })
}

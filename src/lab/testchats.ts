import { readFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Chat, Flourish, TurnKind, VideoQuality } from '../shared/types'
import * as pipeline from '../server/pipeline'
import { broadcast } from '../server/events'
import * as notify from '../server/notify'
import { getCharacter, getChat, saveCharacter } from '../server/store'
import { labDir } from './config'

/**
 * Test chats: characters and chats the lab makes itself, to try the app the way the owner uses it
 * (a whole story, turn by turn) and to look at what the turns cost and how they came out. The lab
 * never changes a chat or a card of the owner's: these calls work only on what the lab made, and
 * what it made is listed in <lab>/made.json with the session that made it. The audit API counts a
 * chat made in a lab session the engineer opened as the engineer's own (audit.ts own).
 */

export interface Made {
  characters: { id: string; session: string; at: string }[]
  chats: { id: string; character: string; session: string; at: string }[]
}

const madeFile = (): string => join(labDir(), 'made.json')

export function made(): Made {
  try {
    const m = JSON.parse(readFileSync(madeFile(), 'utf8')) as Partial<Made>
    return { characters: Array.isArray(m.characters) ? m.characters : [], chats: Array.isArray(m.chats) ? m.chats : [] }
  } catch {
    return { characters: [], chats: [] }
  }
}

async function keepMade(change: (m: Made) => void): Promise<void> {
  const m = made()
  change(m)
  await mkdir(labDir(), { recursive: true })
  await writeFile(madeFile(), JSON.stringify(m, null, 2), 'utf8')
}

/** A chat the lab made, and which session made it; nothing for any other chat. */
export const madeChat = (id: string): Made['chats'][number] | undefined => made().chats.find((c) => c.id.toLowerCase() === id.toLowerCase())
const madeCharacter = (id: string): Made['characters'][number] | undefined => made().characters.find((c) => c.id.toLowerCase() === id.toLowerCase())

const BUSY = new Set(['queued', 'running'])

/** What a chat has under way, in words; empty when nothing. */
export function busyIn(chat: Chat): string[] {
  const out: string[] = []
  if (chat.establishing) out.push('the opening scene')
  for (const m of chat.messages)
    for (const s of m.swipes) {
      if (s.status === 'writing' || s.status === 'directing') out.push(`a reply (${s.status})`)
      if (s.image && BUSY.has(s.image.status)) out.push('a picture')
      if (s.endImage && BUSY.has(s.endImage.status)) out.push('a last picture')
      if (s.image?.video && BUSY.has(s.image.video.status)) out.push('a video')
      if (s.audioStatus === 'generating') out.push('a voice')
    }
  return out
}

const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((done) => {
    const t = setTimeout(done, ms)
    signal?.addEventListener('abort', () => (clearTimeout(t), done()), { once: true })
  })

/** Waits until the chat has nothing under way, for at most minutes; the chat as it then is, and whether it settled. */
async function settle(id: string, minutes: number, signal: AbortSignal, reply?: string): Promise<{ chat: Chat; settled: boolean; busy: string[] }> {
  const began = Date.now()
  const until = began + minutes * 60_000
  // the opening scene starts in the background: give it a moment to show up as under way
  if (!reply) await sleep(1500, signal)
  for (;;) {
    const chat = await getChat(id)
    if (!chat) throw new Error(`The chat ${id} is gone.`)
    const busy = busyIn(chat)
    // a reply is done before its caption is written and its picture queued: the reply is held open meanwhile
    if (reply && !busy.length && notify.isWorking(reply)) busy.push('the caption of the picture')
    // the opening scene: it is no longer "establishing" once directed, but its caption and picture come after that (pipeline.establish);
    // a direction with a picture in it and no picture on record yet is still under way, for at most three minutes (a caption can fail)
    if (!reply && !busy.length && Date.now() - began < 180_000 && openingPictureDue(chat)) busy.push('the opening picture')
    if (!busy.length) return { chat, settled: true, busy }
    if (signal.aborted) {
      pipeline.stop(id)
      pipeline.cancelRenders(id)
      throw new Error('Stopped. The turn under way in the chat was stopped too.')
    }
    if (Date.now() >= until) return { chat, settled: false, busy }
    await sleep(3000, signal)
  }
}

function openingPictureDue(chat: Chat): boolean {
  const first = chat.messages.length === 1 && chat.messages[0].role === 'assistant' ? chat.messages[0] : undefined
  const s = first?.swipes[first.sel]
  return !!s?.director && !!(s.director.image?.prompt || s.director.image?.brief) && !s.image && !s.error
}

const FLOURISHES: Flourish[] = ['none', 'some', 'lot']

/** Writes a card with the app's own generator (as "Generate" in the character editor does) and saves it as the lab's. */
export async function createCharacter(a: { description?: string; who?: string; flourish?: string }, session: string): Promise<unknown> {
  const description = a.description?.trim()
  if (!description)
    return 'Not run: character_create needs description, the character and the situation in your own words (it is what the owner types into "Generate"). It did not arrive with this call. Nothing was made. Write the call again with description first.'
  const flourish: Flourish = FLOURISHES.includes(a.flourish as Flourish) ? (a.flourish as Flourish) : 'some'
  const draft = await pipeline.generateCharacter(description, flourish, a.who?.trim() || undefined)
  const saved = await saveCharacter(draft)
  await keepMade((m) => m.characters.push({ id: saved.id, session, at: new Date().toISOString() }))
  broadcast('chars:changed', { id: saved.id, name: saved.name, by: 'lab' })
  return {
    character: saved.id,
    name: saved.name,
    card: {
      tagline: saved.tagline || undefined,
      tags: saved.tags.length ? saved.tags : undefined,
      appearance: saved.appearance,
      personality: saved.personality,
      scenario: saved.scenario,
      firstMessage: saved.firstMessage,
      imageStyle: saved.imageStyle,
      persona: saved.persona
    },
    note: 'Saved as a character of the lab, which the owner sees in their list. It has no reference picture: its pictures are made from the description alone. Start a chat with chat_start.'
  }
}

/** Starts a chat with a character the lab made, and waits for its opening scene. */
export async function startChat(a: { character?: string }, session: string, signal: AbortSignal): Promise<unknown> {
  const id = a.character?.trim()
  if (!id) return 'Not run: chat_start needs character, the id character_create gave. Nothing was started.'
  if (!madeCharacter(id)) return `Not run: ${id} is not a character the lab made, and the lab starts chats only with its own (character_create). The owner's characters are read with characters. Nothing was started.`
  const card = await getCharacter(id)
  if (!card) return `Not run: there is no character ${id} any more. Nothing was started.`
  const chat = await pipeline.createChat(card.id)
  await keepMade((m) => m.chats.push({ id: chat.id, character: card.id, session, at: new Date().toISOString() }))
  const { chat: now, settled, busy } = await settle(chat.id, 10, signal)
  const opening = now.messages[0]
  return {
    chat: now.id,
    character: card.id,
    opening: opening ? { message: opening.id, text: opening.swipes[opening.sel]?.content, picture: opening.swipes[opening.sel]?.image?.status } : undefined,
    ...(settled ? {} : { stillUnderWay: busy })
  }
}

/** Sends a message as the user in a chat the lab made, and waits for the whole turn (reply, picture, video). */
export async function say(a: { chat?: string; text?: string; kind?: string; quality?: string }, signal: AbortSignal): Promise<unknown> {
  const id = a.chat?.trim()
  const text = a.text?.trim()
  if (!id || !text)
    return `Not run: chat_say needs chat (from chat_start) and text, your message as the user. ${!id && !text ? 'Neither' : !id ? 'chat' : 'text'} arrived with this call. Nothing was sent. Write the call again with both, chat first.`
  if (!madeChat(id)) return `Not run: ${id} is not a chat the lab made. The lab writes only into its own chats (chat_start); the owner's chats are read-only. Nothing was sent.`
  const before = await getChat(id)
  if (!before) return `Not run: there is no chat ${id} any more. Nothing was sent.`
  // what is still under way (the opening picture, a video of the turn before) is waited for, as the owner would wait
  if (busyIn(before).length || openingPictureDue(before)) {
    const ready = await settle(id, 10, signal)
    if (!ready.settled) return `Not run: the chat still has ${ready.busy.join(', ')} under way after ten minutes. Nothing was sent.`
  }
  const kind: TurnKind = a.kind === 'text' || a.kind === 'image' || a.kind === 'video' ? a.kind : 'image'
  const quality: VideoQuality | undefined = a.quality === 'high' ? 'high' : undefined
  const started = Date.now()
  await pipeline.send(id, text, { kind, quality })
  const sent = await getChat(id)
  const answer = sent?.messages[sent.messages.length - 1]
  const { chat, settled, busy: still } = await settle(id, 20, signal, answer?.swipes[answer.sel]?.id)
  const last = chat.messages[chat.messages.length - 1]
  const swipe = last?.role === 'assistant' ? last.swipes[last.sel] : undefined
  const user = chat.messages[chat.messages.length - 2]
  const cost = (swipe?.calls ?? []).reduce((sum, c) => sum + (c.cost ?? 0), 0)
  return {
    chat: id,
    userMessage: user?.role === 'user' ? user.id : undefined,
    message: last?.id,
    sentAs: kind,
    status: swipe?.status,
    // the lab counts a call as failed when its answer has an error key at all (session.ts), so it is there only for one
    ...(swipe?.error ? { error: swipe.error } : {}),
    reply: swipe?.content,
    picture: swipe?.image ? { status: swipe.image.status, alternate: swipe.image.alternate, error: swipe.image.error || undefined } : undefined,
    video: swipe?.image?.video ? { status: swipe.image.video.status, error: swipe.image.video.error || undefined } : undefined,
    seconds: Math.round((Date.now() - started) / 1000),
    textModelCost: Number(cost.toFixed(5)),
    ...(settled ? {} : { stillUnderWay: still, note: 'The turn was not finished after 20 minutes. Its result will be in the chat: chat_turn shows it.' }),
    next: 'chat_turn with this chat and message loads the picture and the video into this session.'
  }
}

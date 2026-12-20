import type { Character, Chat, Message, Persona, SceneImage, SceneState, SceneVideo, Swipe } from '../../shared/types'
import { personaFor } from '../../shared/persona'

const unit = (n: number | undefined): number => Math.min(1, Math.max(0, n ?? 0))

/**
 * How far the bar of a picture being rendered is, 0 to 1. The picture of a reply sent with a video
 * has the first part of one bar that the video then carries to its end (SceneImage.barShare); the
 * last picture of a first-and-last video has the part after the first picture's (SceneImage.barStart).
 */
export function pictureBar(image: Pick<SceneImage, 'progress' | 'barShare' | 'barStart'>): number {
  const from = unit(image.barStart)
  return from + (unit(image.barShare ?? 1) - from) * unit(image.progress)
}

/** The same for a video being made: from where its picture's part of the bar ended, when it followed its picture. */
export function videoBar(video: Pick<SceneVideo, 'progress' | 'barStart'>): number {
  const from = unit(video.barStart)
  return from + (1 - from) * unit(video.progress)
}

/** URL for a file inside the library folder, served (with Range support) by the desktop server. */
export function media(...parts: string[]): string {
  const path = parts
    .join('/')
    .split('/')
    .filter(Boolean)
    .map(encodeURIComponent)
    .join('/')
  return `/media/${path}`
}

export const chatMedia = (chatId: string, rel: string): string => media('chats', chatId, rel)
export const avatarUrl = (charId: string, file?: string): string | undefined =>
  file ? media('characters', charId, file) : undefined

/** The reference image of the user's persona with a character: the character's own, or the default persona's. */
export function personaReferenceUrl(char: Pick<Character, 'id' | 'persona'> | undefined, base: Persona): string | undefined {
  const p = personaFor(char, base)
  if (!p.reference) return undefined
  return p.own && char ? media('characters', char.id, p.reference) : media('persona', p.reference)
}

/** How the user looks in chats with a character: their in-scenario picture, else their reference. */
export function personaAvatarUrl(char: Character | undefined, base: Persona): string | undefined {
  return char?.personaScene?.file ? media('characters', char.id, char.personaScene.file) : personaReferenceUrl(char, base)
}

export const sel = (m: Message): Swipe => m.swipes[m.sel] ?? m.swipes[0]

export function errorText(e: unknown): string {
  const s = e instanceof Error ? e.message : String(e)
  return s.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

export interface ImageEntry {
  messageId: string
  swipe: Swipe
  image: SceneImage
}

/** Images of the currently selected variants, oldest first. */
export function chatImages(chat: Chat): ImageEntry[] {
  const out: ImageEntry[] = []
  for (const m of chat.messages) {
    const s = sel(m)
    if (s?.image) out.push({ messageId: m.id, swipe: s, image: s.image })
  }
  return out
}

export function lastAssistant(chat: Chat): { message: Message; swipe: Swipe } | undefined {
  for (let i = chat.messages.length - 1; i >= 0; i--) {
    const m = chat.messages[i]
    if (m.role === 'assistant') return { message: m, swipe: sel(m) }
  }
  return undefined
}

export const busy = (s?: Swipe): boolean => s?.status === 'directing' || s?.status === 'writing'

/** Mirrors the main process: the selected variant of the last assistant message holds the live scene. */
export function currentScene(chat: Chat): SceneState {
  for (let i = chat.messages.length - 1; i >= 0; i--) {
    const m = chat.messages[i]
    if (m.role !== 'assistant') continue
    const s = sel(m)
    if (s?.sceneAfter) return s.sceneAfter
  }
  return chat.initialScene
}

/**
 * Chat titles no longer embed the character's name (it's shown live beside them). Older auto-titles
 * look like "Name · Nov 30, 02:04 PM" — drop that prefix, whatever name it froze.
 */
export function chatTitle(title: string): string {
  const m = /^.+? · ([A-Z][a-z]{2} \d{1,2}, .+)$/.exec(title)
  return m ? m[1] : title
}

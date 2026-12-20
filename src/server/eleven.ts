import { createHash } from 'node:crypto'
import type { ElevenModel, ElevenVoice, NarrationMode, VoiceSettings } from '../shared/types'
import * as balances from './balances'
import { getKey } from './store'

const BASE = process.env.SCENECHAT_ELEVEN_BASE || 'https://api.elevenlabs.io'

async function key(): Promise<string> {
  const k = await getKey('eleven')
  if (!k) throw new Error('ElevenLabs API key is not set (Settings → Accounts & connections).')
  return k
}

async function failure(res: Response): Promise<Error> {
  let detail = res.statusText
  try {
    const j = (await res.json()) as { detail?: { message?: string; status?: string } | string }
    detail = typeof j.detail === 'string' ? j.detail : (j.detail?.message ?? j.detail?.status ?? detail)
  } catch {
    /* ignore */
  }
  return new Error(`ElevenLabs ${res.status}: ${detail}`)
}

/** Turns roleplay markup into what should be spoken. */
export function speechText(text: string, mode: NarrationMode): string {
  let t = text.replace(/\r/g, '')
  if (mode === 'dialogue') {
    const quotes = [...t.matchAll(/["“]([^"”]+)["”]/g)].map((m) => m[1].trim()).filter(Boolean)
    if (quotes.length) t = quotes.join(' … ')
  } else if (mode === 'skip-actions') {
    const stripped = t.replace(/\*[^*]+\*/g, ' ')
    if (stripped.trim()) t = stripped
  }
  return t
    .replace(/[*_~`#>]/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim()
}

export function audioKey(text: string, voice: VoiceSettings, modelId: string): string {
  return createHash('sha1')
    .update(JSON.stringify([text, voice.voiceId, modelId, voice.stability, voice.similarityBoost, voice.style, voice.speed]))
    .digest('hex')
    .slice(0, 16)
}

export async function synthesize(text: string, voice: VoiceSettings, modelId: string): Promise<Buffer> {
  const res = await fetch(`${BASE}/v1/text-to-speech/${encodeURIComponent(voice.voiceId)}?output_format=mp3_44100_128`, {
    method: 'POST',
    headers: { 'xi-api-key': await key(), 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
    body: JSON.stringify({
      text,
      model_id: modelId,
      voice_settings: {
        stability: voice.stability,
        similarity_boost: voice.similarityBoost,
        style: voice.style,
        speed: voice.speed,
        use_speaker_boost: true
      }
    })
  })
  if (!res.ok) throw await failure(res)
  // it cost credits: what is left of them is read again (the sidebar)
  balances.spent('eleven')
  return Buffer.from(await res.arrayBuffer())
}

export async function voices(): Promise<ElevenVoice[]> {
  const res = await fetch(`${BASE}/v1/voices`, { headers: { 'xi-api-key': await key() } })
  if (!res.ok) throw await failure(res)
  const j = (await res.json()) as {
    voices: { voice_id: string; name: string; category?: string; preview_url?: string; labels?: Record<string, string> }[]
  }
  return j.voices
    .map((v) => ({ id: v.voice_id, name: v.name, category: v.category, previewUrl: v.preview_url, labels: v.labels }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * A voice of the owner's account by its id or name (the whole name, or its beginning), with the
 * settings a card's voice starts from. For speaking where no card says how: the lab's test lines,
 * and a line of a video for a character without a voice.
 */
export async function voiceNamed(want: string): Promise<VoiceSettings> {
  const all = await voices()
  const lower = want.trim().toLowerCase()
  const found = all.find((v) => v.id === want.trim()) ?? all.find((v) => v.name.toLowerCase() === lower) ?? all.find((v) => v.name.toLowerCase().startsWith(lower))
  if (!found) throw new Error(`No ElevenLabs voice "${want}" on the owner's account. There are: ${all.slice(0, 40).map((v) => v.name).join(', ')}.`)
  return { voiceId: found.id, voiceName: found.name, stability: 0.5, similarityBoost: 0.75, style: 0, speed: 1 }
}

export async function models(): Promise<ElevenModel[]> {
  const res = await fetch(`${BASE}/v1/models`, { headers: { 'xi-api-key': await key() } })
  if (!res.ok) throw await failure(res)
  const j = (await res.json()) as { model_id: string; name: string; can_do_text_to_speech?: boolean }[]
  return j.filter((m) => m.can_do_text_to_speech !== false).map((m) => ({ id: m.model_id, name: m.name }))
}

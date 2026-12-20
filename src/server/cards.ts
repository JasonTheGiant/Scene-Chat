import { writeFile, mkdir } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { inflateSync } from 'node:zlib'
import type { Character } from '../shared/types'
import { blankCharacter, charDir, saveCharacter } from './store'

/** Reads tEXt / zTXt / iTXt chunks from a PNG. */
export function pngText(buf: Buffer): Record<string, string> {
  const out: Record<string, string> = {}
  if (buf.readUInt32BE(0) !== 0x89504e47) return out
  let p = 8
  while (p + 8 <= buf.length) {
    const len = buf.readUInt32BE(p)
    const type = buf.toString('latin1', p + 4, p + 8)
    const data = buf.subarray(p + 8, p + 8 + len)
    if (type === 'tEXt') {
      const z = data.indexOf(0)
      out[data.toString('latin1', 0, z)] = data.toString('latin1', z + 1)
    } else if (type === 'zTXt') {
      const z = data.indexOf(0)
      out[data.toString('latin1', 0, z)] = inflateSync(data.subarray(z + 2)).toString('latin1')
    } else if (type === 'iTXt') {
      const z = data.indexOf(0)
      const key = data.toString('latin1', 0, z)
      const compressed = data[z + 1] === 1
      let q = z + 3
      q = data.indexOf(0, q) + 1 // language tag
      q = data.indexOf(0, q) + 1 // translated keyword
      const body = data.subarray(q)
      out[key] = (compressed ? inflateSync(body) : body).toString('utf8')
    } else if (type === 'IEND') break
    p += 12 + len
  }
  return out
}

interface CardData {
  name?: string
  description?: string
  personality?: string
  scenario?: string
  first_mes?: string
  mes_example?: string
  system_prompt?: string
  post_history_instructions?: string
  creator_notes?: string
  tags?: string[]
}

function toCharacter(raw: unknown): Character {
  const r = raw as { data?: CardData } & CardData
  const d: CardData = r.data ?? r
  if (!d.name) throw new Error('Not a character card (no name field).')
  const c = blankCharacter()
  c.name = d.name
  // Tavern-style cards put appearance and personality together in "description".
  c.personality = [d.description, d.personality && `Personality: ${d.personality}`].filter(Boolean).join('\n\n')
  c.scenario = d.scenario ?? ''
  c.firstMessage = d.first_mes ?? ''
  c.exampleDialogue = d.mes_example ?? ''
  c.systemPrompt = [d.system_prompt, d.post_history_instructions].filter(Boolean).join('\n\n')
  c.tagline = (d.creator_notes ?? '').split('\n')[0].slice(0, 140)
  c.tags = Array.isArray(d.tags) ? d.tags.slice(0, 12) : []
  return c
}

/** Imports an uploaded card (PNG with an embedded chara/ccv3 chunk, or JSON). */
export async function importCard(buf: Buffer, filename: string): Promise<Character> {
  const isPng = buf.length > 8 && buf.readUInt32BE(0) === 0x89504e47
  if (!isPng && extname(filename).toLowerCase() === '.png') throw new Error('That file is not a valid PNG.')
  let c: Character
  if (isPng) {
    const text = pngText(buf)
    const payload = text.ccv3 ?? text.chara
    if (!payload) throw new Error('This PNG has no embedded character card.')
    c = toCharacter(JSON.parse(Buffer.from(payload, 'base64').toString('utf8')))
    await mkdir(charDir(c.id), { recursive: true })
    c.avatar = 'avatar.png'
    await writeFile(join(charDir(c.id), c.avatar), buf)
  } else {
    c = toCharacter(JSON.parse(buf.toString('utf8')))
  }
  return saveCharacter(c)
}

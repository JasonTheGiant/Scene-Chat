import type { Character, Persona } from './types'

/** Stands in for a character id in progress events about the default persona's own images. */
export const DEFAULT_PERSONA_ID = 'persona'

/** The persona in effect with one character. */
export interface ActivePersona extends Persona {
  /** The looks (appearance and reference image) are this character's own, not the default persona's. */
  own: boolean
}

/**
 * The user's persona with a character: each field the character leaves empty comes from the default
 * persona (Settings). The reference image belongs to the appearance, so a persona with its own
 * appearance never borrows the default persona's reference.
 */
export function personaFor(char: Pick<Character, 'persona'> | undefined, base: Persona): ActivePersona {
  const p = char?.persona
  const own = !!p?.appearance?.trim()
  const looks = own ? p! : base
  return {
    name: p?.name?.trim() || base.name || '',
    description: p?.description?.trim() || base.description || '',
    appearance: (looks.appearance ?? '').trim(),
    reference: looks.reference,
    referencePrompt: looks.referencePrompt,
    referenceSeed: looks.referenceSeed,
    own
  }
}

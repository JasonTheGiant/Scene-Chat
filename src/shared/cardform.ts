import type { ReviseField } from './types'

/**
 * The character form has a version. What the app asks a card to say changes as it is learned what
 * the models need (the first such finding: a skin colour alone does not hold a face from picture to
 * picture, a heritage does). A card written before a change still works, read as it stands; it only
 * lacks what the form has since come to ask for. So each card records the version of the form it was
 * written or last updated for (Character.formVersion), every change to the form is an entry here,
 * and a card behind the form is offered an update: one pass of the model per entry it is behind, in
 * order, each reviewed by the owner before it goes into the card.
 *
 * To change the form: add an entry with the next version number. The entry's instruction is what
 * the updating model is told the card must now say; keep the guidance the generator and the editor's
 * helpers follow (FIELD_GUIDE in server/prompts.ts) in step with it, so that a new card is written
 * the way an updated one ends up.
 */
export interface CardFormChange {
  version: number
  /** The day the form changed (YYYY-MM-DD). */
  date: string
  /** What changed, as a headline in plain words. */
  title: string
  /** What it does for the pictures or the story: why a card should be updated for it. */
  why: string
  /** The fields of a card the update may rewrite. */
  fields: ReviseField[]
  /** What the model that updates a card is told the card must now say. */
  instruction: string
}

/** The form as the app first had it: a card with no version recorded was written for this one. */
export const FIRST_FORM_VERSION = 1

export const CARD_FORM_CHANGES: CardFormChange[] = [
  {
    version: 2,
    date: '2026-12-07',
    title: 'The physical description names a heritage and the texture of the hair',
    why: 'A skin or hair colour alone lets a face drift from one picture to the next. Saying where the character is from, and what their hair is like, holds it.',
    fields: ['appearance', 'referencePrompt'],
    instruction: `The description of how the character looks names their heritage and the texture of their hair.
- Heritage: for a human character, say where they are from in the first sentence, as a plain word before the noun ("a Nigerian woman", "a Korean man", "a woman of Scottish and Punjabi parents"). Take it from the card where the card says or implies it: their name, their family, where they grew up, the setting. Where the card gives no hint, choose the heritage that best fits the looks the card describes. For a character who is not human, or in a world that has no such peoples, name their kind instead when the card gives one, and otherwise add nothing.
- Hair texture: next to the colour and length of the hair, say what the hair itself is like ("tightly coiled", "thick and wavy", "straight and fine"). A character without hair needs nothing.
A card that already says both needs no change.`
  }
]

/** The version of the form as it stands now. */
export const cardFormVersion = (): number => CARD_FORM_CHANGES.reduce((n, c) => Math.max(n, c.version), FIRST_FORM_VERSION)

/** The version of the form a card was written or last updated for. A card that records none is from before versions were kept. */
export function formVersionOf(card: { formVersion?: unknown }): number {
  const v = Math.floor(Number(card.formVersion))
  return Number.isFinite(v) && v >= FIRST_FORM_VERSION ? Math.min(v, cardFormVersion()) : FIRST_FORM_VERSION
}

/** The changes to the form a card has not been updated for, oldest first: one update pass each. */
export const pendingFormChanges = (card: { formVersion?: unknown }): CardFormChange[] =>
  CARD_FORM_CHANGES.filter((c) => c.version > formVersionOf(card)).sort((a, b) => a.version - b.version)

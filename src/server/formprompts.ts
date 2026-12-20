import type { CardFormChange } from '../shared/cardform'
import type { Character, ReviseField, Settings } from '../shared/types'
import type { ORMessage } from './openrouter'
import { cardDump, FIELD_GUIDE, REVISE_LABELS, reviseFieldText, withFrame } from './prompts'

/**
 * A form update (shared/cardform.ts) is a revision whose instruction the app gives and not the
 * author: the card is brought up to one change in what the form asks a card to say. It runs in the
 * two passes of "Revise" (the facts decided once for the whole card, then each field rewritten to
 * them), but it adds where Revise replaces, so it has wording of its own: nothing is to be removed,
 * and everything the change does not ask for stays word for word.
 */

/** Pass 1: what this card needs for the change, decided once, and which of the fields the change concerns have to be rewritten for it. */
export function formUpdatePlanMessages(char: Character, fields: ReviseField[], change: CardFormChange, settings: Settings): ORMessage[] {
  const rest = (Object.keys(FIELD_GUIDE) as ReviseField[]).filter((f) => !fields.includes(f))
  return [
    {
      role: 'system',
      content: withFrame(
        settings,
        'You bring a character card of an AI roleplay app up to date. The app has changed what it asks a card to say, and this card was written before that. Decide what this card needs for the change, once, so that every field agrees. Respond with ONLY a JSON object: {"plan": string, "impacted": [{"field": string, "reason": string}]}.'
      )
    },
    {
      role: 'user',
      content: `# Character: ${char.name || '(unnamed)'}

# The fields this change concerns
${cardDump(char, fields)}

# The rest of the card (context: what it says or implies about the character)
${cardDump(char, rest) || '(nothing else)'}

# What a card must now say
${change.instruction}

# Task
1. "plan": the facts this change adds for THIS character, stated once and concretely, in the words the fields will use (e.g. "She is Nigerian, of an Igbo family; her hair is tightly coiled."). Take them from the card where it says or implies them; where it does not, choose what fits the character best. When the fields above already say everything the change asks for, "plan" is "" and "impacted" is [].
2. "impacted": those of the fields above (use the field keys shown after ##) that do not yet say it and have to be rewritten, each with a one-sentence reason. Leave out a field that already says it. Never list a field that is not shown above.`
    }
  ]
}

/** Pass 2: one field rewritten so that it says what the change asks, with the decided facts, and nothing else touched. */
export function formUpdateFieldMessages(char: Character, field: ReviseField, change: CardFormChange, plan: string, settings: Settings): ORMessage[] {
  const guide = field === 'referencePrompt' ? undefined : FIELD_GUIDE[field]
  return [
    {
      role: 'system',
      content: withFrame(
        settings,
        'You rewrite ONE field of a character card so that it says what the app now asks of a card. Output only the new field text: no heading, no quotes around it, no commentary. Keep {{char}} and {{user}} placeholders as placeholders.'
      )
    },
    {
      role: 'user',
      content: `# Field: ${REVISE_LABELS[field]}
${
  guide
    ? `Purpose: ${guide.purpose}\nConventions: ${guide.format}${guide.rules ? `\nRules: ${guide.rules}` : ''}`
    : 'This caption is copied word for word into every scene image prompt to keep the character looking the same. Keep its structure, its sentence order and every other phrase exactly as they are.'
}

# Current text
"""
${reviseFieldText(char, field).trim()}
"""

# What a card must now say
${change.instruction}

# Decided for this character (use exactly these facts, in these words)
${plan.trim()}

# Task
Add what is missing to the text, in the place the instruction names, and change nothing else: every other sentence stays word for word and in its order, with its size words, its tone and its length. Add nothing the instruction does not ask for, and remove nothing.`
    }
  ]
}

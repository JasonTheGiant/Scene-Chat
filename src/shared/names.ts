import type { Character } from './types'

/**
 * A character has two names: the card name (gallery, chat list, editor — e.g. "Hypno Emmie") and the
 * name used inside chats and stories ("Emmie"). The chat name falls back to the card name.
 */
export const chatNameOf = (c: Pick<Character, 'name' | 'chatName'> | undefined): string => c?.chatName?.trim() || c?.name || ''

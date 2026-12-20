import type { SceneState } from './types'

/**
 * How the character currently differs from their card's physical description in this chat
 * (an outfit change, wet hair, an injury). Empty = exactly as the card describes them.
 *
 * The card is always the live base, so editing the character applies to every chat immediately;
 * only what changed during the story is stored with the scene.
 *
 * Older chats stored a full copy of the description instead: that copy counts as a change only
 * if it differs from the current card.
 */
export function chatLook(scene: SceneState | undefined, cardAppearance: string): string {
  if (!scene) return ''
  if (scene.look !== undefined) return scene.look.trim()
  const legacy = scene.appearance?.trim() ?? ''
  return legacy && legacy !== cardAppearance.trim() ? legacy : ''
}

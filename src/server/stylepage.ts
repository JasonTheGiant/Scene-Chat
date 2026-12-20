import { DEFAULT_STYLE, styleIdFor, type Style } from '../shared/styles'
import type { PictureNumbers } from '../shared/types'
import type { StyleMadeWith, StyleOverview, StylesOverview } from '../shared/stylepage'
import { PICTURE_NUMBER_KEYS } from '../shared/types'
import * as packs from './packs'
import { getChat, listCharacters, listChats, savedSettings, getSettings } from './store'
import * as styles from './styles'
import * as stylemodels from './stylemodels'
import { withStyle } from './stylescope'
import * as videos from './video'

/**
 * What the Styles page lists (slice 5 of styles, docs/styles.md): every style with what it is made with,
 * in the words of its packs and families, the values it is made with as a turn in it reads them, how many
 * chats are in it and how many characters start a new chat in it, and which one is the app's default.
 * Nothing is written.
 */

export type { StyleMadeWith, StyleOverview }

const named = (p: { id: string; name: string } | undefined): { id: string; name: string } | undefined => (p ? { id: p.id, name: p.name } : undefined)
function familyOf(packId: string | undefined): { id: string; name: string } | undefined {
  const f = packs.familyOf(packId)
  return f ? { id: f.id, name: packs.families(f.kind).find((x) => x.id === f.id)?.name ?? f.id } : undefined
}

/** One style's picture and video, as a turn in it has them. */
async function madeWith(s: Style): Promise<Pick<StyleOverview, 'picture' | 'video'>> {
  const settings = await withStyle(s, () => getSettings())
  const c = settings.comfy
  const picture = packs.ofPicture(settings)
  const v = videos.profileOf(videos.cleanVideoSettings(settings.video), 'standard')
  const video = packs.ofWorkflow(v.workflow)
  const numbers = Object.fromEntries(PICTURE_NUMBER_KEYS.map((k) => [k, structuredClone(c[k])])) as unknown as PictureNumbers
  return {
    picture: { workflow: c.workflow ?? '', ...(picture ? { pack: named(picture) } : {}), ...(familyOf(picture?.id) ? { family: familyOf(picture?.id) } : {}), values: { ...numbers, workflow: c.workflow ?? '' } },
    video: {
      workflow: v.workflow ?? '',
      ...(video ? { pack: named(video) } : {}),
      ...(familyOf(video?.id) ? { family: familyOf(video?.id) } : {}),
      values: { workflow: v.workflow ?? '', seconds: v.seconds, fps: v.fps, megapixels: v.megapixels, frameStep: v.frameStep, negative: v.negative, endWorkflow: v.endWorkflow, extendWorkflow: v.extendWorkflow }
    }
  }
}

/** Every style, the default one first, with what it is made with and who is in it. */
export async function overview(): Promise<StylesOverview> {
  const list = styles.list()
  const saved = await savedSettings()
  const appDefault = styleIdFor(list, [saved.style])
  const cards = await listCharacters()
  const cardStyle = new Map(cards.map((c) => [c.id, c.style]))
  const chats = (await Promise.all((await listChats()).map((x) => getChat(x.id).catch(() => undefined)))).filter((c): c is NonNullable<typeof c> => !!c)
  const out: StyleOverview[] = []
  for (const s of list) {
    out.push({
      style: s,
      appDefault: s.id === appDefault,
      chats: chats.filter((c) => styleIdFor(list, [c.style, cardStyle.get(c.characterId), saved.style]) === s.id).length,
      ownChats: chats.filter((c) => c.style === s.id).length,
      cards: cards.filter((c) => styleIdFor(list, [c.style, saved.style]) === s.id).length,
      ownCards: cards.filter((c) => c.style === s.id).length,
      ...(await madeWith(s)),
      // what it is made with in one answer (rule isolation, slice C): its two checkpoints, and per condition the add-ons or workflow of the same pack
      models: await stylemodels.modelsOf(s.id)
    })
  }
  return { styles: out, appDefault: appDefault || DEFAULT_STYLE }
}

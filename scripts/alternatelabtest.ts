/**
 * The lab makes, changes and removes alternates (shared/alternates.ts) with tools of their own, and
 * sets what each routes: alternate_set makes one with its condition and extras and changes one field
 * while leaving the others; a call that lost its arguments is refused in words; ruleset_tag and
 * ruleset_tag_remove send an alternate to its own tools; set_app_settings writes the standard path's
 * negative and an alternate's own, and refuses one for an alternate that does not exist; set_video
 * takes the alternate's name as a slot; alternate_remove waits for a ruleset of it to go first; and the
 * alternates guide comes with the tools. Checked on a scratch data folder with made-up alternates and
 * no model called.
 * Run: SCENECHAT_DATA=<an empty scratch folder> npx tsx scripts/alternatelabtest.ts
 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import * as store from '../src/server/store'
import * as rulesets from '../src/server/rulesets'
import { alternates } from '../src/server/prompts'
import { callTool, type Run } from '../src/lab/tools'
import { GUIDES, guideOf } from '../src/lab/guides'
import { loadConfig } from '../src/lab/config'

const DATA = process.env.SCENECHAT_DATA ?? ''
if (!DATA || !/scratchpad/i.test(DATA)) throw new Error('Run this on a scratch data folder (SCENECHAT_DATA).')

let failed = 0
const check = (what: string, ok: boolean, detail?: unknown): void => {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok || detail === undefined ? '' : `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 900)}`}`)
}

async function main(): Promise<void> {
  mkdirSync(join(DATA, 'library'), { recursive: true })
  const run = { id: 'test-run', dir: join(DATA, 'lab-run'), config: await loadConfig(), model: 'test', signal: new AbortController().signal, images: new Map(), renders: 0 } as unknown as Run
  const call = async (name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const r = (await callTool(name, JSON.stringify(args), run, true)) as Record<string, unknown>
    return typeof r?.error === 'string' ? { threw: r.error } : r
  }

  check('the tools bring the alternates guide, which says what an alternate is for and what it does not route', guideOf('alternate_set') === 'alternates' && guideOf('alternate_remove') === 'alternates' && /does not reach a model/.test(GUIDES.alternates.text) && /not the story/.test(GUIDES.alternates.text))

  let r = await call('alternate_set', { name: 'night' })
  check('a call with the name alone is refused in words, and nothing is made', String(r.threw).includes('NOTHING WAS SAVED') && !alternates().length, r)
  r = await call('alternate_set', {})
  check('a call without the name is refused in words', String(r.threw).includes('did not arrive'), r)
  r = await call('alternate_set', { name: 'night', about: 'Moonlit scenes' })
  check('a new one without its condition is refused', String(r.threw).includes('condition') && !alternates().length, r)

  r = await call('alternate_set', { name: 'night', about: 'Moonlit scenes', when: 'The scene is lit only by moonlight.', otherwise: 'No lamp or daylight comes on.', check: 'Is it lit only by moonlight?', private: true })
  const night = alternates().find((a) => a.name === 'night')
  check('alternate_set makes one with its condition and extras', !!night && night.when === 'The scene is lit only by moonlight.' && night.otherwise === 'No lamp or daylight comes on.' && night.private === true && night.check === 'Is it lit only by moonlight?' && /made/.test(String(r.done)), r)
  check('and says what it routes and that the story is not routed', typeof r.routes === 'object' && /story text is not routed/.test(String(r.notRouted)), r)

  r = await call('alternate_set', { name: 'sketch', about: 'Pencil drawings', when: 'The picture is drawn as a pencil sketch.' })
  check('a second one is made after the first, in the library order', alternates().map((a) => a.name).join() === 'night,sketch', alternates())

  r = await call('alternate_set', { name: 'night', private: false, otherwise: '-' })
  const night2 = alternates().find((a) => a.name === 'night')
  check('a change sets what it names, "-" takes a text away, and the rest stays', !!night2 && night2.private !== true && !night2.otherwise && night2.when === 'The scene is lit only by moonlight.' && night2.check === 'Is it lit only by moonlight?' && /changed/.test(String(r.done)), night2)

  await call('ruleset_tag', { name: 'calm', about: 'Calm stories', kind: 'always-on' })
  r = await call('alternate_set', { name: 'calm', about: 'x', when: 'y' })
  check('a tag of another kind does not become an alternate', String(r.threw).includes('another kind') && !alternates().some((a) => a.name === 'calm'), r)
  r = await call('ruleset_tag', { name: 'night', about: 'Changed here' })
  check('ruleset_tag sends an alternate to alternate_set', String(r.threw).includes('alternate_set') && rulesets.library().tags.find((t) => t.name === 'night')?.about === 'Moonlit scenes', r)
  r = await call('ruleset_tag', { name: 'dusk', about: 'x', kind: 'alternate', when: 'y' })
  check('and does not make one either', String(r.threw).includes('alternate_set') && !alternates().some((a) => a.name === 'dusk'), r)

  r = await call('set_app_settings', { style: 'default', standardNegative: 'blurry', alternateNegatives: { night: 'daylight, lamp' } })
  let s = await store.getSettings()
  check('set_app_settings writes the standard path\'s negative and an alternate\'s own', s.comfy.standardNegative === 'blurry' && s.comfy.alternateNegatives?.night === 'daylight, lamp', { r, comfy: { standardNegative: s.comfy.standardNegative, alternateNegatives: s.comfy.alternateNegatives } })
  r = await call('set_app_settings', { style: 'default', alternateNegatives: { sketch: 'colour' } })
  s = await store.getSettings()
  check('naming one alternate leaves the others as they are', s.comfy.alternateNegatives?.night === 'daylight, lamp' && s.comfy.alternateNegatives?.sketch === 'colour', s.comfy.alternateNegatives)
  r = await call('set_app_settings', { style: 'default', alternateNegatives: { night: '' } })
  s = await store.getSettings()
  check('"" clears one', !s.comfy.alternateNegatives?.night && s.comfy.alternateNegatives?.sketch === 'colour', s.comfy.alternateNegatives)
  r = await call('set_app_settings', { style: 'default', alternateNegatives: { dusk: 'x' } })
  check('an alternate that does not exist is refused, and nothing is set', String(r.threw).includes('no such alternate') && !(await store.getSettings()).comfy.alternateNegatives?.dusk, r)

  r = await call('set_video', { style: 'default', slot: 'dusk', workflow: '' })
  check('set_video refuses a slot that is no alternate, and names the ones there are', String(r.threw).includes('night') && String(r.threw).includes('sketch'), r)

  await call('ruleset_create', { tags: ['night'], about: 'Its add-ons (made-up)' })
  r = await call('alternate_remove', { name: 'night' })
  check('alternate_remove waits for a ruleset of it to be removed first', String(r.threw).includes('Remove') && alternates().some((a) => a.name === 'night'), r)
  r = await call('ruleset_tag_remove', { name: 'night' })
  check('ruleset_tag_remove sends an alternate to alternate_remove', String(r.threw).includes('alternate_remove'), r)
  await call('ruleset_remove', { tags: ['night'] })
  r = await call('alternate_remove', { name: 'night' })
  check('then it is removed, and the other stays', !alternates().some((a) => a.name === 'night') && alternates().some((a) => a.name === 'sketch'), r)
  r = await call('alternate_remove', { name: 'calm' })
  check('a tag that is no alternate is not removed by it', String(r.threw).includes('no alternate') && rulesets.library().tags.some((t) => t.name === 'calm'), r)

  console.log(failed ? `\n${failed} FAILED` : '\nall passed')
  process.exit(failed ? 1 : 0)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

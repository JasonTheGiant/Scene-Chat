/**
 * High quality is a length, not a workflow: a video asked for in high quality is so many times as
 * long as its workflow is set to (settings.video.highLength), whichever workflow makes it. Checked
 * here: the profiles as a high quality video sees them, the job of a video made by the profile's own
 * workflow, by a ruleset's (with and without a length of its own), by the ruleset of the built-in
 * tag "high-quality" and by a workflow someone tries; the move of the two high quality profiles of
 * before 2026-12-13 (server/legacy.ts); and the lab's tools called for a profile that is gone.
 * Made-up data on a scratch data folder; no ComfyUI and no model is called.
 * Run: SCENECHAT_DATA=<an empty scratch folder> npx tsx scripts/highlengthtest.ts
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as store from '../src/server/store'
import * as videos from '../src/server/video'
import * as rulesets from '../src/server/rulesets'
import * as legacy from '../src/server/legacy'
import * as pipeline from '../src/server/pipeline'
import { callTool, type Run } from '../src/lab/tools'
import { loadConfig } from '../src/lab/config'
import { rulesetOf } from '../src/shared/rulesets'
import { hasFirstLast, hasHighQuality, highLengthOf, videoProfileFor, type Chat, type VideoProfile, type VideoSettings } from '../src/shared/types'

if (!process.env.SCENECHAT_DATA || !/scratchpad/i.test(process.env.SCENECHAT_DATA)) throw new Error('Run this on a scratch data folder (SCENECHAT_DATA).')

let failed = 0
const check = (what: string, ok: boolean, detail?: unknown): void => {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok || detail === undefined ? '' : `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 900)}`}`)
}

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

// a graph as ComfyUI's API format has it, of a made-up model that is handed no spoken line
const graph = (model: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  '1': { class_type: 'UNETLoader', inputs: { unet_name: model } },
  '2': { class_type: 'LoadImage', inputs: { image: '{{image}}' } },
  '3': { class_type: 'CLIPTextEncode', inputs: { text: '{{prompt}}', clip: ['9', 0] } },
  '9': { class_type: 'CLIPLoader', inputs: { clip_name: 'some-text-encoder.safetensors' } },
  '4': { class_type: 'SaveVideo', inputs: { video: ['1', 0], fps: '{{fps}}', seed: '{{seed}}', frames: '{{frames}}' } },
  ...extra
})
const adopt = (name: string, model: string, extra?: Record<string, unknown>): Promise<unknown> => videos.adoptVideoWorkflow({ name, description: `test workflow ${name}`, graph: graph(model, extra) })

/** The frames of a clip of so many seconds at 25 a second on a grid of 8: what a job of these tests comes to. */
const frames = (seconds: number): number => Math.round((seconds * 25) / 8) * 8 + 1

async function main(): Promise<void> {
  mkdirSync(store.libraryDir(), { recursive: true })
  for (const [name, model] of [['wf-a', 'alpha.safetensors'], ['wf-b', 'beta.safetensors'], ['wf-r', 'alpha.safetensors'], ['wf-n', 'alpha.safetensors'], ['wf-h', 'gamma.safetensors'], ['wf-hn', 'delta.safetensors'], ['wf-try', 'alpha.safetensors']])
    await adopt(name, model)
  await adopt('wf-a-end', 'alpha.safetensors', { '5': { class_type: 'LoadImage', inputs: { image: '{{lastImage}}' } } })
  // a made-up alternate, whose videos have a profile of their own
  rulesets.saveTag({ name: 'night', about: 'Moonlit scenes', kind: 'alternate', when: 'The scene is lit only by moonlight.' }, 'test')

  // ---- the settings as a high quality video sees them
  const base = videos.cleanVideoSettings((await store.getSettings()).video)
  check('a fresh installation: high quality is twice as long, and there are no high profiles', base.highLength === 2 && base.high === undefined && videos.slotsOf(base).join() === 'standard', base)
  check('with no video workflow set nothing offers high quality', !hasHighQuality(base))
  const profile = (workflow: string, seconds: number, more: Partial<VideoProfile> = {}): VideoProfile => ({ ...videos.profileOf(base, 'standard'), workflow, seconds, fps: 25, frameStep: 8, megapixels: 0.75, timeoutMinutes: 10, ...more })
  let v: VideoSettings = videos.cleanVideoSettings({ ...base, ...profile('wf-a', 4.8, { endWorkflow: 'wf-a-end' }), byAlternate: { night: profile('wf-b', 5, { timeoutMinutes: 30 }) } })
  await store.saveSettings({ video: v })
  const high = videos.videoSettingsFor(v, 'high')
  check('high quality: both profiles are twice as long and are waited for twice as long', high.seconds === 9.6 && high.timeoutMinutes === 20 && high.byAlternate.night.seconds === 10 && high.byAlternate.night.timeoutMinutes === 60, { seconds: high.seconds, timeout: high.timeoutMinutes, night: high.byAlternate.night?.seconds })
  check('and everything else of them is what it was: the workflows, the frame size, the rate', high.workflow === 'wf-a' && high.endWorkflow === 'wf-a-end' && high.byAlternate.night.workflow === 'wf-b' && high.megapixels === 0.75 && high.fps === 25 && high.parts === v.parts)
  check('standard quality: the settings as they are', JSON.stringify(videos.videoSettingsFor(v)) === JSON.stringify(v) && JSON.stringify(videos.videoSettingsFor(v, 'standard')) === JSON.stringify(v))
  check('the saved settings are not touched by it', v.seconds === 4.8 && v.byAlternate.night.seconds === 5)
  check('the pages read the same lengths', videoProfileFor(v, undefined, 'high').seconds === 9.6 && videoProfileFor(v, 'night', 'high').seconds === 10 && videoProfileFor(v, undefined).seconds === 4.8 && videoProfileFor(v, 'night', 'standard').workflow === 'wf-b')
  // 2026-12-16: a clip made longer is held to MAX_CLIP_SECONDS (120), not to the 20 s a model's own clip length is, so that high quality doubles a long one-render video too
  check('a clip is never longer than one clip can be, nor waited for longer', videos.videoSettingsFor({ ...v, seconds: 12, timeoutMinutes: 200 }, 'high').seconds === 24 && videos.videoSettingsFor({ ...v, seconds: 12, timeoutMinutes: 200 }, 'high').timeoutMinutes === 240 && videos.videoSettingsFor({ ...v, seconds: 20, parts: 6, highLength: 4 }, 'high').seconds === 120)
  check('the length is a number from 1 to 4 in quarters, 2 when nothing is said', [undefined, 0, 1, 1.6, 2.1, 3, 9, Number.NaN].map((n) => highLengthOf({ highLength: n as number })).join() === '2,1,1,1.5,2,3,4,2')
  check('three times as long', videos.videoSettingsFor({ ...v, highLength: 3 }, 'high').seconds === 14.4)
  check('a length of 1 switches high quality off', !hasHighQuality({ ...v, highLength: 1 }) && hasHighQuality(v) && videos.videoSettingsFor({ ...v, highLength: 1 }, 'high').seconds === 4.8)
  check('a video from a first picture to a last one needs the end workflow, whatever the quality', hasFirstLast(v) && !hasFirstLast({ ...v, endWorkflow: '' }))

  // ---- rulesets that name a video workflow
  rulesets.saveTag({ name: 'duel', about: 'a fight', kind: 'conditional', when: 'two people fight' }, 'test')
  rulesets.saveTag({ name: 'chase', about: 'a chase', kind: 'conditional', when: 'someone runs after someone' }, 'test')
  rulesets.createRuleset(['duel'], 'fights', 'test')
  rulesets.createRuleset(['chase'], 'chases', 'test')
  await rulesets.writeUses(['duel'], { video: { workflow: 'wf-r', seconds: 4, timeoutMinutes: 6 } }, 'test')
  await rulesets.writeUses(['chase'], { video: { workflow: 'wf-n' } }, 'test')

  const char = await store.saveCharacter({ ...store.blankCharacter(), name: 'Still life' })
  const chat = {
    id: store.uid(),
    characterId: char.id,
    title: 'test',
    initialScene: store.emptyScene(),
    tags: [],
    createdAt: 1,
    updatedAt: 2,
    messages: [
      { id: 'u1', role: 'user', sel: 0, createdAt: 1, swipes: [{ id: 's-u1', content: 'I put the apple on the table.', status: 'done', createdAt: 1 }] },
      { id: 'a1', role: 'assistant', sel: 0, createdAt: 2, swipes: [{ id: 's-a1', content: 'A red apple sits on the table beside a cup.', status: 'done', createdAt: 2, image: { id: 'i-a1', file: 'i1.png', prompt: 'A red apple on a wooden table beside a white cup.', negative: '', seed: 1, width: 512, height: 512, status: 'done' } }] }
    ]
  } as unknown as Chat
  mkdirSync(store.chatDir(chat.id), { recursive: true })
  writeFileSync(join(store.chatDir(chat.id), 'i1.png'), PNG)
  await store.saveChat(chat)

  // a job as the lab's chat_video builds it, which is how the chat builds one: the prompt is given, so no model is asked
  type Changes = Parameters<typeof pipeline.videoJobFor>[2]
  const job = async (changes: Changes): Promise<{ workflow?: string; frames?: number; timeout?: number; threw?: string; notApplied?: string[] }> => {
    try {
      const made = await pipeline.videoJobFor(chat.id, 'a1', { prompts: ['The apple rolls to the cup.'], tags: [], ...changes })
      return { workflow: made.job.workflow, frames: made.job.frames, timeout: made.job.timeoutMinutes, ...(made.notApplied ? { notApplied: made.notApplied } : {}) }
    } catch (e) {
      return { threw: e instanceof Error ? e.message : String(e) }
    }
  }
  const is = (got: Awaited<ReturnType<typeof job>>, workflow: string, seconds: number, timeout?: number): boolean => got.workflow === workflow && got.frames === frames(seconds) && (timeout === undefined || got.timeout === timeout)

  let got = await job({})
  check("the profile's own workflow, standard: 4.8 s", is(got, 'wf-a', 4.8, 10), got)
  got = await job({ quality: 'high' })
  check("the profile's own workflow, high quality: 9.6 s, waited for twice as long", is(got, 'wf-a', 9.6, 20), got)

  got = await job({ tags: ['duel'] })
  check("a ruleset's workflow with a length of its own, standard: its 4 s and its time limit", is(got, 'wf-r', 4, 6), got)
  got = await job({ tags: ['duel'], quality: 'high' })
  check('the same ruleset in high quality: 8 s, with no second ruleset for it', is(got, 'wf-r', 8, 12), got)

  got = await job({ tags: ['chase'] })
  check("a ruleset's workflow with no length of its own, standard: the profile's 4.8 s", is(got, 'wf-n', 4.8, 10), got)
  got = await job({ tags: ['chase'], quality: 'high' })
  check('the same ruleset in high quality: 9.6 s', is(got, 'wf-n', 9.6, 20), got)

  got = await job({ variant: 'wf-r', quality: 'high' })
  check("a ruleset's workflow forced by name, in high quality: 8 s", is(got, 'wf-r', 8, 12), got)
  got = await job({ before: ['The apple rolls.'], continues: 'wf-r', quality: 'high', prompts: ['It rolls on.'] })
  check('a part added to a high quality video of that ruleset is as long: 8 s', is(got, 'wf-r', 8, 12), got)
  got = await job({ before: ['The apple rolls.'], continues: 'wf-r', prompts: ['It rolls on.'] })
  check('and to a standard one: 4 s', is(got, 'wf-r', 4, 6), got)

  got = await job({ workflow: 'wf-try', quality: 'high' })
  check('a workflow someone tries, in high quality: twice the length of the profile', is(got, 'wf-try', 9.6), got)
  got = await job({ workflow: 'wf-try', quality: 'high', numbers: { seconds: 3 } })
  check('numbers given for one video are that video’s, as said', is(got, 'wf-try', 3), got)

  // the built-in tag still chooses a workflow of its own for high quality videos, for whoever wants one
  rulesets.createRuleset(['high-quality'], 'high quality videos', 'test')
  await rulesets.writeUses(['high-quality'], { video: { workflow: 'wf-h' } }, 'test')
  got = await job({})
  check('with a ruleset of "high-quality": a standard video is not made by its workflow', is(got, 'wf-a', 4.8), got)
  got = await job({ quality: 'high' })
  // rule isolation, slice C: wf-h is of another model than the profile's wf-a, so it is not swapped in (before: it made the video); said in words
  check('a high quality video is not made by it either, being of another model: the profile\'s at twice the length, and said', is(got, 'wf-a', 9.6, 20) && (got.notApplied ?? []).some((x) => /wf-h/.test(x) && /not applied/.test(x)), got)
  got = await job({ tags: ['duel'], quality: 'high' })
  check('of two rulesets with one tag each the one made first names the workflow, lengthened like any', is(got, 'wf-r', 8, 12), got)
  await rulesets.writeUses(['high-quality'], { video: null }, 'test')

  await store.saveSettings({ video: { ...v, highLength: 1 } })
  got = await job({ quality: 'high' })
  check('high quality switched off: asking for it is refused in words', /switched off/.test(got.threw ?? '') && /Settings → Video/.test(got.threw ?? ''), got)
  await store.saveSettings({ video: { ...v, highLength: 2 } })

  // ---- the two high quality profiles of before: moved once
  const old = (workflow: string, seconds: number, more: Partial<VideoProfile> = {}): VideoProfile => profile(workflow, seconds, { timeoutMinutes: 90, ...more })
  // (a) the same workflow at another length, as the owner had it: only the number is left of it
  await store.saveSettings({ video: { ...v, highLength: 3, high: old('wf-a', 10) } })
  check('a high profile that names a workflow is something to move', legacy.hasLegacy(await store.getSettings()))
  let moved = await legacy.move()
  let now = (await store.getSettings()).video
  check('a high profile with the workflow of the standard one becomes the length alone: 10 s beside 4.8 s is twice', now.highLength === 2 && !now.high?.workflow && !rulesetOf(rulesets.library(), ['high-quality'])?.uses?.video, { moved, highLength: now.highLength })
  check('the profiles themselves are as they were', now.workflow === 'wf-a' && now.seconds === 4.8 && now.byAlternate.night.workflow === 'wf-b' && now.byAlternate.night.seconds === 5 && now.endWorkflow === 'wf-a-end')
  check('it is said in words, and nothing is left to move', moved.some((m) => /high quality: 2 times/.test(m)) && !legacy.hasLegacy(await store.getSettings()) && (await legacy.move()).length === 0, moved)
  got = await job({ quality: 'high' })
  check('a high quality video afterwards: the standard workflow at 9.6 s', is(got, 'wf-a', 9.6, 20), got)

  // (b) a workflow of its own: it becomes what the ruleset of the built-in tag uses
  // (the second high profile of before, for marked pictures, is no longer moved: that behaviour was removed with alternates)
  await store.saveSettings({ video: { ...now, high: old('wf-h', 10, { megapixels: 0.9 }) } })
  moved = await legacy.move()
  now = (await store.getSettings()).video
  const ofHigh = rulesetOf(rulesets.library(), ['high-quality'])?.uses?.video
  check('a high profile with a workflow of its own: the ruleset of "high-quality" names it, with the values that differed', ofHigh?.workflow === 'wf-h' && ofHigh.megapixels === 0.9 && ofHigh.timeoutMinutes === 45 && ofHigh.seconds === undefined && ofHigh.fps === undefined, { ofHigh, moved })
  check('the length is theirs divided by the standard one, and the profile is left without a workflow', now.highLength === 2 && !now.high?.workflow && !legacy.hasLegacy(await store.getSettings()), now.highLength)
  got = await job({ quality: 'high' })
  // rule isolation, slice C: the moved workflow is of another model than the profile's, so it is kept in the ruleset and not applied (before: it made the video)
  check('a high quality video afterwards is made by the profile\'s workflow, the moved one of another model being kept and not applied', is(got, 'wf-a', 9.6, 20) && (got.notApplied ?? []).some((x) => /wf-h/.test(x)), got)
  got = await job({})
  check('and a standard one by the standard workflow', is(got, 'wf-a', 4.8, 10), got)
  // (c) moved a second time (a preset from before, applied again): what is there stays
  await store.saveSettings({ video: { ...now, high: old('wf-h', 15) } })
  moved = await legacy.move()
  check(
    'moved again: the ruleset keeps the workflow it names, and the length follows the profile (15 s beside 4.8 s, in quarters: 3.25 times)',
    (await store.getSettings()).video.highLength === 3.25 && rulesetOf(rulesets.library(), ['high-quality'])?.uses?.video?.megapixels === 0.9 && moved.some((m) => /names a video workflow already/.test(m)),
    { moved, highLength: (await store.getSettings()).video.highLength }
  )
  await rulesets.writeUses(['high-quality'], { video: null }, 'test')
  await store.saveSettings({ video: { ...(await store.getSettings()).video, highLength: 2 } })

  // ---- the lab's tools
  const run = { id: 'test-run', dir: join(process.env.SCENECHAT_DATA!, 'lab-run'), config: await loadConfig(), model: 'test', signal: new AbortController().signal, images: new Map(), renders: 0 } as unknown as Run
  const call = async (name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
    try {
      return (await callTool(name, JSON.stringify(args), run, true)) as Record<string, unknown>
    } catch (e) {
      return { threw: e instanceof Error ? e.message : String(e) }
    }
  }
  const said = (r: Record<string, unknown>): string => String(r.threw ?? r.error ?? '')
  const beforeCall = JSON.stringify((await store.getSettings()).video)
  let r = await call('set_video', { style: 'default', slot: 'high', seconds: 10 })
  check('set_video for the high profile is refused in words that say what high quality is now, and sets nothing', /no high quality profile any more/.test(said(r)) && /highLength/.test(said(r)) && JSON.stringify((await store.getSettings()).video) === beforeCall, r)
  r = await call('set_video', { style: 'default', slot: 'highNudity', workflow: 'wf-hn' })
  check('and for highNudity', /no high quality profile any more/.test(said(r)) && JSON.stringify((await store.getSettings()).video) === beforeCall, r)
  r = await call('pack_use', { pack: 'whatever', slot: 'high' })
  check('pack_use for the high profile likewise', /no high quality profile any more/.test(said(r)) && JSON.stringify((await store.getSettings()).video) === beforeCall, r)
  r = await call('set_video', { style: 'default', highLength: 3 })
  check('set_video sets the length of high quality', (await store.getSettings()).video.highLength === 3 && JSON.stringify(r.changed) === JSON.stringify({ highLength: { from: 2, to: 3 } }), r.changed ?? r)
  const view = JSON.stringify(r.now ?? {})
  check('what it answers with says the length, and has no high profiles', /3 times as long/.test(view) && /14\.4 s/.test(view) && !/"high":/.test(view) && !/"highNudity":/.test(view), view.slice(0, 700))
  r = await call('set_video', { style: 'default', highLength: 1 })
  check('a length of 1 is said as off', /off: highLength is 1/.test(JSON.stringify(r.now ?? {})), r.now ?? r)

  console.log(failed ? `\n${failed} FAILED` : '\nall passed')
  process.exit(failed ? 1 : 0)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

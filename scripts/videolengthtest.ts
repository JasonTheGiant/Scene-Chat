/**
 * A longer video in one render or in parts (settings.video.split, 2026-12-16). The length slider says
 * how long a new video is in clip lengths (parts). With split off (the default) the model is asked
 * for that whole length in one render, with one prompt; with split on the video is made in that many
 * parts of the model's clip length, as before. High quality is twice (highLength) whatever that comes
 * to. Checked here: the shared helpers the pages read, the settings as a video sees them
 * (videoSettingsFor, clipTimes), a turn's own length, a part added to a video, a ruleset's workflow
 * with a length of its own, the jobs the lab's chat_video builds, videoNow, the saved setting, and the
 * longest clip a workflow makes refusing a render too long for the card.
 * Made-up data on a scratch data folder; no ComfyUI and no model is called.
 * Run: SCENECHAT_DATA=<an empty scratch folder> node --import tsx scripts/videolengthtest.ts
 */
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as store from '../src/server/store'
import * as videos from '../src/server/video'
import * as rulesets from '../src/server/rulesets'
import * as pipeline from '../src/server/pipeline'
import { videoLengthOf, videoMaking, videoProfileFor, type Chat, type Swipe, type VideoProfile, type VideoSettings } from '../src/shared/types'

if (!process.env.SCENECHAT_DATA || !/scratchpad/i.test(process.env.SCENECHAT_DATA)) throw new Error('Run this on a scratch data folder (SCENECHAT_DATA under a scratchpad path).')
if (existsSync(process.env.SCENECHAT_DATA) && readdirSync(process.env.SCENECHAT_DATA).length) throw new Error('SCENECHAT_DATA has to be an empty folder.')

let failed = 0
let passed = 0
const check = (what: string, ok: boolean, detail?: unknown): void => {
  if (ok) passed++
  else failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok || detail === undefined ? '' : `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 900)}`}`)
}

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
const graph = (model: string): Record<string, unknown> => ({
  '1': { class_type: 'UNETLoader', inputs: { unet_name: model } },
  '2': { class_type: 'LoadImage', inputs: { image: '{{image}}' } },
  '3': { class_type: 'CLIPTextEncode', inputs: { text: '{{prompt}}', clip: ['9', 0] } },
  '9': { class_type: 'CLIPLoader', inputs: { clip_name: 'some-text-encoder.safetensors' } },
  '4': { class_type: 'SaveVideo', inputs: { video: ['1', 0], fps: '{{fps}}', seed: '{{seed}}', frames: '{{frames}}' } }
})

/** The frames of a clip of so many seconds at 16 a second on a grid of 4. */
const frames = (seconds: number): number => Math.round((seconds * 16) / 4) * 4 + 1

async function main(): Promise<void> {
  mkdirSync(store.libraryDir(), { recursive: true })
  for (const name of ['wf-a', 'wf-r']) await videos.adoptVideoWorkflow({ name, description: `test workflow ${name}`, graph: graph('alpha.safetensors') })

  // ---- the saved setting
  const base = videos.cleanVideoSettings((await store.getSettings()).video)
  check('a fresh installation makes a longer video in one render (split off)', base.split === false && base.parts === 1, { split: base.split, parts: base.parts })
  check('split is kept as it is saved, and only true is on', videos.cleanVideoSettings({ ...base, split: true }).split === true && videos.cleanVideoSettings({ ...base, split: 'yes' as unknown as boolean }).split === false)

  const profile = (workflow: string, more: Partial<VideoProfile> = {}): VideoProfile => ({ ...videos.profileOf(base, 'standard'), workflow, seconds: 5, fps: 16, frameStep: 4, timeoutMinutes: 10, ...more })
  const one: VideoSettings = videos.cleanVideoSettings({ ...base, ...profile('wf-a'), parts: 3, split: false, highLength: 2 })
  const split: VideoSettings = { ...one, split: true }

  // ---- the shared helpers the pages read
  check('one render: one clip three times as long', JSON.stringify(videoMaking(one)) === JSON.stringify({ times: 3, parts: 1 }) && videoProfileFor(one, undefined).seconds === 15 && videoLengthOf(one, undefined).seconds === 15 && videoLengthOf(one, undefined).parts === 1)
  check('one render in high quality: twice that, 30 s in one clip', videoLengthOf(one, undefined, 'high').seconds === 30 && videoLengthOf(one, undefined, 'high').parts === 1)
  check('split: three parts of 5 s, 15 s', JSON.stringify(videoMaking(split)) === JSON.stringify({ times: 1, parts: 3 }) && videoProfileFor(split, undefined).seconds === 5 && videoLengthOf(split, undefined).seconds === 15 && videoLengthOf(split, undefined).parts === 3)
  check('split in high quality: three parts of 10 s, 30 s (twice the length, as before)', videoLengthOf(split, undefined, 'high').seconds === 30 && videoLengthOf(split, undefined, 'high').parts === 3)
  check("a turn's own length wins over the setting", videoLengthOf(one, undefined, undefined, 2).seconds === 10 && videoLengthOf(split, undefined, undefined, 2).parts === 2)
  check('a video that ends on a picture: the whole length in one render; one clip when split', videoLengthOf(one, undefined, undefined, undefined, true).seconds === 15 && videoLengthOf(split, undefined, undefined, undefined, true).seconds === 5 && videoLengthOf(split, undefined, 'high', undefined, true).seconds === 10)
  check('a length of one clip is the same either way', videoLengthOf({ ...one, parts: 1 }, undefined).seconds === 5 && videoLengthOf({ ...split, parts: 1 }, undefined).seconds === 5)

  // ---- the settings as a video sees them
  const s1 = videos.videoSettingsFor(one)
  check('one render: the profiles are three times as long, waited for three times as long, and the video is one part', s1.seconds === 15 && s1.timeoutMinutes === 30 && s1.parts === 1, { seconds: s1.seconds, timeout: s1.timeoutMinutes, parts: s1.parts })
  const h1 = videos.videoSettingsFor(one, 'high')
  check('one render in high quality: 30 s, one part', h1.seconds === 30 && h1.parts === 1 && h1.timeoutMinutes === 60)
  check('read again, nothing is lengthened twice', JSON.stringify(videos.videoSettingsFor(s1)) === JSON.stringify(s1) && JSON.stringify(videos.videoSettingsFor(h1)) === JSON.stringify(h1))
  const sp = videos.videoSettingsFor(split)
  check('split: the profiles as they are, in three parts', sp.seconds === 5 && sp.parts === 3 && sp.timeoutMinutes === 10)
  const hp = videos.videoSettingsFor(split, 'high')
  check('split in high quality: parts of 10 s, three of them', hp.seconds === 10 && hp.parts === 3)
  check("a turn's own length (parts given) in place of the setting", videos.videoSettingsFor(one, undefined, 2).seconds === 10 && videos.videoSettingsFor(split, undefined, 2).parts === 2)
  check('a part added to a video (parts 1) is one clip, in either mode', videos.videoSettingsFor(one, undefined, 1).seconds === 5 && videos.videoSettingsFor(split, 'high', 1).seconds === 10 && videos.videoSettingsFor(one, 'high', 1).seconds === 10)
  check("clipTimes: what a ruleset's own seconds are lengthened by", videos.clipTimes(one) === 3 && videos.clipTimes(one, 'high') === 6 && videos.clipTimes(split, 'high') === 2 && videos.clipTimes(one, undefined, 1) === 1)
  check('the saved settings are not touched by any of it', one.seconds === 5 && one.parts === 3 && split.parts === 3)

  // ---- jobs as the lab's chat_video builds them (the prompts given, so no model is asked)
  await store.saveSettings({ video: one })
  rulesets.saveTag({ name: 'duel', about: 'a fight', kind: 'conditional', when: 'two people fight' }, 'test')
  rulesets.createRuleset(['duel'], 'fights', 'test')
  await rulesets.writeUses(['duel'], { video: { workflow: 'wf-r', seconds: 4, timeoutMinutes: 6 } }, 'test')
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
      { id: 'a1', role: 'assistant', sel: 0, createdAt: 2, swipes: [{ id: 's-a1', content: 'A red apple sits on the table beside a cup.', status: 'done', createdAt: 2, tags: [], image: { id: 'i-a1', file: 'i1.png', prompt: 'A red apple on a wooden table beside a white cup.', negative: '', seed: 1, width: 512, height: 512, status: 'done' } }] }
    ]
  } as unknown as Chat
  mkdirSync(store.chatDir(chat.id), { recursive: true })
  writeFileSync(join(store.chatDir(chat.id), 'i1.png'), PNG)
  await store.saveChat(chat)

  type Changes = Parameters<typeof pipeline.videoJobFor>[2]
  const job = async (changes: Changes): Promise<{ workflow?: string; frames?: number; timeout?: number; threw?: string }> => {
    try {
      const made = await pipeline.videoJobFor(chat.id, 'a1', { prompts: ['The apple rolls to the cup.'], tags: [], ...changes })
      return { workflow: made.job.workflow, frames: made.job.frames, timeout: made.job.timeoutMinutes }
    } catch (e) {
      return { threw: e instanceof Error ? e.message : String(e) }
    }
  }
  let got = await job({})
  check('one render: the job is one clip of 15 s', got.workflow === 'wf-a' && got.frames === frames(15) && got.timeout === 30, got)
  got = await job({ quality: 'high' })
  check('one render in high quality: one clip of 30 s', got.frames === frames(30) && got.timeout === 60, got)
  got = await job({ parts: 2 })
  check('one render, a length of two clips asked for: 10 s', got.frames === frames(10), got)
  got = await job({ tags: ['duel'] })
  check("a ruleset's workflow with a clip of its own (4 s): 12 s in one render", got.workflow === 'wf-r' && got.frames === frames(12) && got.timeout === 18, got)
  got = await job({ tags: ['duel'], quality: 'high' })
  check('and in high quality: 24 s', got.workflow === 'wf-r' && got.frames === frames(24), got)
  got = await job({ before: ['The apple rolls.'], prompts: ['It rolls on.'] })
  check('a part added to a video is one clip of 5 s', got.frames === frames(5), got)
  got = await job({ prompts: ['The apple rolls.', 'It stops at the cup.', 'The cup tips.'] })
  check('prompts written for three parts, replayed while Settings make one render: still three parts of 5 s', got.frames === frames(5), got)

  const swipe = chat.messages[1].swipes[0] as Swipe
  const picture = { width: 512, height: 512 }
  let now = await pipeline.videoNow(swipe, picture)
  check('videoNow, one render: one part of 15 s', now.parts === 1 && now.frames === frames(15), { parts: now.parts, frames: now.frames })

  await store.saveSettings({ video: split })
  got = await job({ prompts: ['The apple rolls.', 'It stops at the cup.', 'The cup tips.'] })
  check('split: each part is one clip of 5 s', got.frames === frames(5), got)
  got = await job({ quality: 'high', prompts: ['a', 'b', 'c'] })
  check('split in high quality: parts of 10 s', got.frames === frames(10), got)
  now = await pipeline.videoNow(swipe, picture)
  check('videoNow, split: three parts of 5 s', now.parts === 3 && now.frames === frames(5), { parts: now.parts, frames: now.frames })
  now = await pipeline.videoNow(swipe, picture, { quality: 'high' })
  check('videoNow, split in high quality: three parts of 10 s', now.parts === 3 && now.frames === frames(10), { parts: now.parts, frames: now.frames })

  // ---- a clip too long for the card is refused in words, before anything is written
  await store.saveSettings({ video: one })
  await videos.setLongest('wf-a', frames(15))
  got = await job({})
  check('one render at the longest clip the workflow makes: made', got.frames === frames(15) && !got.threw, got)
  got = await job({ quality: 'high' })
  check('one render longer than that: refused in words', !!got.threw && /frames/.test(got.threw), got)
  await store.saveSettings({ video: split })
  got = await job({ quality: 'high', prompts: ['a', 'b', 'c'] })
  check('the same length split into clips of 10 s: made', got.frames === frames(10) && !got.threw, got)

  console.log(`\n${passed} passed, ${failed} failed`)
  process.exit(failed ? 1 : 0)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

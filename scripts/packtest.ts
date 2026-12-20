/**
 * A check of the model packs on a scratch data folder: no ComfyUI, no text model, no live server.
 * Run: SCENECHAT_DATA=<an empty scratch folder> npx tsx scripts/packtest.ts
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as store from '../src/server/store'
import * as videos from '../src/server/video'
import * as rulesets from '../src/server/rulesets'
import * as rules from '../src/server/rules'
import * as packs from '../src/server/packs'
import { videoChangesMessages } from '../src/server/prompts'
import { callTool, approvalNeeded, type Run } from '../src/lab/tools'
import { loadConfig } from '../src/lab/config'

if (!process.env.SCENECHAT_DATA || !/scratchpad/i.test(process.env.SCENECHAT_DATA)) throw new Error('Run this on a scratch data folder (SCENECHAT_DATA).')

let failed = 0
const check = (what: string, ok: boolean, detail?: unknown): void => {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok || detail === undefined ? '' : `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 600)}`}`)
}

// graphs as ComfyUI's API format has them, of two made-up models
const start = (loader: Record<string, unknown>, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  '1': loader,
  '2': { class_type: 'LoadImage', inputs: { image: '{{image}}' } },
  '3': { class_type: 'CLIPTextEncode', inputs: { text: '{{prompt}}', clip: ['9', 0] } },
  '9': { class_type: 'CLIPLoader', inputs: { clip_name: 'some-text-encoder.safetensors' } },
  '4': { class_type: 'SaveVideo', inputs: { video: ['1', 0], fps: '{{fps}}', seed: '{{seed}}' } },
  ...extra
})
const A = { class_type: 'UNETLoader', inputs: { unet_name: 'video/model-alpha-v2.safetensors' } }
const B = { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'Model_Beta.safetensors' } }
const adopt = (name: string, graph: Record<string, unknown>): Promise<unknown> => videos.adoptVideoWorkflow({ name, description: `test workflow ${name}`, graph })

const messagesFor = (settings: Awaited<ReturnType<typeof store.getSettings>>, pack: string | undefined, tags?: string[]): string =>
  JSON.stringify(
    videoChangesMessages({ settings, caption: 'A woman stands at a window, one hand on the frame.', brief: 'She turns from the window.', moment: 'She turns and smiles.', seconds: 5, pov: 'third', tags, pack } as Parameters<typeof videoChangesMessages>[0])
  )

async function main(): Promise<void> {
  mkdirSync(store.libraryDir(), { recursive: true })
  await adopt('wf-a', start(A))
  await adopt('wf-a-end', start(A, { '5': { class_type: 'LoadImage', inputs: { image: '{{lastImage}}' } } }))
  await adopt('wf-a-ext', start(A, { '6': { class_type: 'LoadVideo', inputs: { file: '{{previous}}' } } }))
  await adopt('wf-a-lora', start(A, { '7': { class_type: 'LoraLoaderModelOnly', inputs: { lora_name: 'some-motion.safetensors', strength_model: 0.8, model: ['1', 0] } } }))
  await adopt('wf-b', start(B))
  await adopt('wf-loose', start({ class_type: 'UNETLoader', inputs: { unet_name: 'gamma.safetensors' } }))

  const base = videos.cleanVideoSettings((await store.getSettings()).video)
  let v = videos.withProfile(base, 'standard', { ...videos.profileOf(base, 'standard'), workflow: 'wf-a', endWorkflow: 'wf-a-end', extendWorkflow: 'wf-a-ext', extendContext: 9, extendOverlap: 9, seconds: 5, fps: 24, frameStep: 4 })
  rulesets.saveTag({ name: 'night', about: 'Moonlit scenes', kind: 'alternate', when: 'The scene is lit only by moonlight.' }, 'test')
  v = videos.withProfile(v, 'night', { ...videos.profileOf(v, 'night'), workflow: 'wf-b', seconds: 4, fps: 25, frameStep: 8 })
  let settings = await store.saveSettings({ video: videos.cleanVideoSettings(v) })
  await videos.rememberNumbers(settings.video)
  check('a workflow keeps the numbers of the profile that runs it (5 s: high quality is a length laid over it, not numbers of its own)', (await videos.loadVideoWorkflow('wf-a')).numbers?.seconds === 5, (await videos.loadVideoWorkflow('wf-a')).numbers)

  rulesets.saveTag({ name: 'duel', about: 'a fight', kind: 'conditional', when: 'two people fight' }, 'test')
  rulesets.createRuleset(['duel'], 'fights', 'test')
  await rulesets.writeUses(['duel'], { video: { workflow: 'wf-a-lora' } }, 'test')
  rulesets.writePart(['duel'], 'video', '- GENERAL DUEL TEXT: a timed shot list.', true, 'test', 'test')

  // ---- before there are packs
  const before = messagesFor(settings, undefined)
  const beforeDuel = messagesFor(settings, undefined, ['duel'])
  check('no packs yet', packs.library().length === 0)

  // ---- a pack for every model that has a job
  const made = await packs.ensure(settings, rulesets.library())
  const lib = packs.library()
  const a = packs.ofWorkflow('wf-a')
  const b = packs.ofWorkflow('wf-b')
  console.log('     ' + made.join('\n     '))
  check('two packs were made, named after their model files', lib.length === 2 && a?.id === 'model-alpha-v2' && b?.id === 'model-beta', lib.map((p) => p.id))
  check("the end and extension workflows joined their profile's pack, with what the extension needs", a?.video.endWorkflow === 'wf-a-end' && a?.video.extendWorkflow === 'wf-a-ext' && a?.video.extendContext === 9, a?.video)
  check("a ruleset's workflow of the same model joined that pack as a further workflow", packs.ofWorkflow('wf-a-lora')?.id === a?.id && a?.video.more?.[0] === 'wf-a-lora', a?.video)
  check('a workflow without a job is in no pack', !packs.ofWorkflow('wf-loose'))
  check('doing it again changes nothing', (await packs.ensure(settings, rulesets.library())).length === 0 && JSON.stringify(packs.library()) === JSON.stringify(lib))

  // ---- nothing is worded yet: every prompt is put together as before
  check('with packs and no wording, the writer is sent exactly what it was sent before (pack A)', messagesFor(settings, a!.id) === before)
  check('the same for pack B', messagesFor(settings, b!.id) === before)
  check('the same for a turn with a ruleset open', messagesFor(settings, a!.id, ['duel']) === beforeDuel)

  // ---- a pack's own version of a block
  packs.writeText(a!.id, 'video.rules', '- ALPHA RULES: one flowing paragraph, present tense.', { origin: 'author', link: 'https://example.com/alpha' }, 'test', 'test')
  const forA = messagesFor(settings, a!.id)
  check("pack A's videos are told by its own video.rules", forA.includes('ALPHA RULES') && forA !== before)
  check("the shared video.rules is not in pack A's instructions any more", !forA.includes(rules.sharedText('video.rules').trim().slice(0, 60).replace(/"/g, '\\"')))
  check("pack B's videos are told as before", messagesFor(settings, b!.id) === before)
  check('a video of no pack is told as before', messagesFor(settings, undefined) === before)
  packs.writeText(b!.id, 'video.default', '- BETA DEFAULT SHAPE: three beats.', { origin: 'tested' }, 'test')
  check("pack B has its own video.default, and still the shared video.rules", messagesFor(settings, b!.id).includes('BETA DEFAULT SHAPE') && !messagesFor(settings, a!.id).includes('BETA DEFAULT SHAPE'))

  // ---- a ruleset's video part as it is worded for one model
  rulesets.writePart(['duel'], 'video', '- DUEL FOR ALPHA: keyframes at 0s, 2s, 4s.', undefined, 'test', 'test', a!.id)
  const duelA = messagesFor(settings, a!.id, ['duel'])
  const duelB = messagesFor(settings, b!.id, ['duel'])
  check('a duel made by pack A goes by the text worded for it', duelA.includes('DUEL FOR ALPHA') && !duelA.includes('GENERAL DUEL TEXT'))
  // rule isolation: the general text of a generator part is archive, told to no model
  check('a duel made by pack B is told no video part of the duel (rule isolation: the general text is archive)', !duelB.includes('GENERAL DUEL TEXT') && !duelB.includes('DUEL FOR ALPHA'))
  check('the text for one model took over the replace mark of the general text', rulesets.getRuleset(['duel']).videoFor?.[a!.id]?.replace === true)
  check('the wording for a pack survives a read of the library from disk', rulesets.getRuleset(['duel']).videoFor?.[a!.id]?.text.includes('DUEL FOR ALPHA') === true)
  rulesets.clearPart(['duel'], 'video', 'test', a!.id)
  check('cleared, pack A is told no video part of the duel (rule isolation)', !messagesFor(settings, a!.id, ['duel']).includes('GENERAL DUEL TEXT') && !messagesFor(settings, a!.id, ['duel']).includes('DUEL FOR ALPHA'))

  // ---- the Rules list and reading
  const listed = rules.listRules().find((r) => r.id === 'video.rules')
  check('rules list says which packs have their own video.rules', listed?.model === 'video' && listed.packs?.length === 1 && listed.packs[0].id === a!.id, listed?.packs)
  const view = await packs.list(settings, rulesets.library(), rules.sharedText)
  check('the pack list shows jobs: standard and the ruleset for A, the alternate night for B', view.packs[0].jobs.length === 4 && view.packs[1].jobs.length === 1 && view.loose.length === 1 && view.loose[0].name === 'wf-loose', view.packs.map((p) => p.jobs.map((j) => `${j.where}:${j.workflow}`)))

  // ---- a file edited by hand, or made by someone else
  const hostile = packs.clean({
    packs: [
      { id: '../../x', kind: 'video', name: 'bad id', video: { workflow: 'wf-a' }, wording: {}, facts: [] },
      { id: 'ok', kind: 'picture', name: 'unknown kind' },
      { id: 'fine', kind: 'video', name: 'Fine', video: { workflow: '../etc', more: ['wf-b', 'wf-b', 7] }, wording: { 'caption.rules': { text: 'x' }, 'video.rules': { text: 'kept', origin: 'nonsense', link: 'javascript:alert(1)' } }, facts: [{ about: 'S', says: 'y', origin: 'made-up' }, { about: 'Sampler', says: 'euler', origin: 'author', link: 'http://plain' }] },
      { id: 'fine', kind: 'video', name: 'twice' },
      { id: 'second', kind: 'video', name: 'Second', video: { workflow: 'wf-b' } }
    ]
  })
  check('a pack file is read defensively', hostile.length === 3 && hostile[0].id === 'x' && hostile[1].video.workflow === '' && hostile[1].video.more?.join() === 'wf-b' && Object.keys(hostile[1].wording).join() === 'video.rules' && hostile[1].wording['video.rules'].origin === 'carried' && !hostile[1].wording['video.rules'].link && hostile[1].facts.length === 1 && !hostile[1].facts[0].link && hostile[2].video.workflow === '', hostile)

  // ---- the lab's tools, as a model calls them: also with the main argument left out
  const run = { id: 'test-run', dir: join(process.env.SCENECHAT_DATA!, 'lab-run'), config: await loadConfig(), model: 'test', signal: new AbortController().signal, images: new Map(), renders: 0 } as unknown as Run
  const call = async (name: string, args: Record<string, unknown>, approved = false): Promise<Record<string, unknown>> => {
    try {
      return (await callTool(name, JSON.stringify(args), run, approved)) as Record<string, unknown>
    } catch (e) {
      return { threw: e instanceof Error ? e.message : String(e) }
    }
  }
  const refused = (r: Record<string, unknown>): string => String(r.threw ?? r.error ?? '')
  const all = await call('packs', {})
  check('packs lists both', Array.isArray(all.packs) && (all.packs as unknown[]).length === 2, all)
  let r = await call('pack_write', { pack: a!.id, block: 'video.rules', origin: 'community', reason: 'x' })
  check('pack_write without its text is refused in words and writes nothing', /NOTHING WAS WRITTEN/.test(refused(r)) && packs.get(a!.id).wording['video.rules'].text.includes('ALPHA RULES'), r)
  r = await call('pack_write', { pack: a!.id, block: 'caption.rules', text: 'x', origin: 'community', reason: 'x' })
  check('pack_write to a block that is not worded per model is refused', /not a block/.test(refused(r)), r)
  // rule isolation: a write of a model's rules names its proof, a finished trial of this session that tried the key
  mkdirSync(run.dir, { recursive: true })
  writeFileSync(
    join(run.dir, 'trl-001.json'),
    JSON.stringify({ id: 'trl-001', at: '2026-12-15T00:00:00.000Z', key: 'trl-001', call: { base: { prompt: 'a made-up base' }, changes: [{ name: 'v', what: `rule:video.rules@${a!.id}`, text: 'x' }], make: 'prompt', blind: false, baseline: true, repeats: 1 }, seed: 1, results: {}, answer: { done: true } })
  )
  r = await call('pack_write', { pack: a!.id, block: 'video.rules', text: 'new text', reason: 'x' })
  check('pack_write without its proof is refused (rule isolation)', /NOTHING WAS WRITTEN/.test(refused(r)) && /trial/.test(refused(r)) && packs.get(a!.id).wording['video.rules'].text.includes('ALPHA RULES'), r)
  r = await call('pack_write', { pack: a!.id, block: 'video.rules', text: 'new text', reason: 'x', trial: 'trl-001' })
  check('pack_write without an origin is refused', /origin/.test(refused(r)) && packs.get(a!.id).wording['video.rules'].text.includes('ALPHA RULES'), r)
  r = await call('pack_write', { pack: 'nope', block: 'video.rules', text: 'new text', origin: 'tested', reason: 'x' })
  check('pack_write to a pack that is not there names the packs', /There is no pack/.test(refused(r)) && refused(r).includes(a!.id), r)
  r = await call('pack_write', { pack: a!.id, block: 'video.rules', text: '- ALPHA RULES v2', origin: 'tested', note: 'shortened', reason: 'test', trial: 'trl-001' })
  check('pack_write writes', r.charactersNow === 16 && packs.get(a!.id).wording['video.rules'].origin === 'tested', r)
  r = await call('pack_fact', { pack: a!.id, about: 'Sampler', origin: 'author' })
  check('pack_fact without what is said is refused', /NOTHING WAS RECORDED/.test(refused(r)) && packs.get(a!.id).facts.length === 0, r)
  await call('pack_fact', { pack: a!.id, about: 'Sampler', says: 'LCM, simple schedule, 8 steps', origin: 'author', link: 'https://example.com/alpha' })
  await call('pack_fact', { pack: a!.id, about: 'sampler', says: 'euler held faces better over 5 s here', origin: 'tested' })
  r = await call('pack_fact', { pack: a!.id, about: 'sampler', says: 'LCM, simple schedule, 6 steps', origin: 'author' })
  check('what the author says and what was tested stand side by side, and a new statement replaces the same origin', packs.get(a!.id).facts.length === 2 && !!r.replaced, packs.get(a!.id).facts)
  r = await call('pack_read', {})
  check('pack_read without a pack is refused in words', /did not arrive/.test(refused(r)), r)
  r = await call('pack_read', { pack: a!.id })
  check('pack_read shows the wording, the facts and how to read them', typeof r.readAs === 'string' && JSON.stringify(r.wording).includes('ALPHA RULES v2') && (r.facts as unknown[]).length === 2, r)
  r = await call('pack_create', { about: 'x' })
  check('pack_create without name and workflow is refused', /NOTHING WAS MADE/.test(refused(r)), r)
  r = await call('pack_create', { name: 'Alpha again', workflow: 'wf-a', about: 'x' })
  check('pack_create around a workflow that has a pack is refused', /already/.test(refused(r)), r)
  r = await call('pack_create', { name: 'Gamma', workflow: 'wf-loose', about: 'A third model.', family: 'G' })
  check('pack_create makes a pack', r.made === 'gamma' && packs.ofWorkflow('wf-loose')?.id === 'gamma', r)
  r = await call('pack_workflow', { pack: 'gamma', workflow: 'wf-a-end', role: 'main' })
  check('a workflow with an end picture cannot be a main workflow', /role is end/.test(refused(r)), r)
  r = await call('pack_workflow', { pack: 'gamma', workflow: 'wf-a-lora', role: 'more' })
  check('pack_workflow moves a workflow and says where from', /model-alpha-v2/.test(String(r.movedFrom)) && packs.ofWorkflow('wf-a-lora')?.id === 'gamma', r)
  r = await call('pack_workflow', { pack: 'gamma', workflow: 'wf-a-lora' })
  check('pack_workflow without a role is refused', /needs pack, workflow and role/.test(refused(r)), r)
  await call('pack_workflow', { pack: a!.id, workflow: 'wf-a-lora', role: 'more' })
  r = await call('pack_use', { pack: 'gamma' })
  check('pack_use without a slot is refused', /needs pack and slot/.test(refused(r)), r)
  // rule isolation, slice D: pack_use names the style it writes, as set_video does ("default" is Settings, as these checks were written for)
  r = await call('pack_use', { pack: b!.id, slot: 'standard', style: 'default' })
  settings = await store.getSettings()
  const std = videos.profileOf(videos.cleanVideoSettings(settings.video), 'standard')
  check("pack_use puts the pack's workflow and its numbers on the profile, and drops the other model's end and extension workflows", std.workflow === 'wf-b' && std.seconds === 4 && std.fps === 25 && std.frameStep === 8 && std.endWorkflow === '' && std.extendWorkflow === '', { std, r: r.changed })
  r = await call('pack_use', { pack: a!.id, slot: 'standard', style: 'default' })
  settings = await store.getSettings()
  const back = videos.profileOf(videos.cleanVideoSettings(settings.video), 'standard')
  check('and back: pack A returns with its own numbers and all three workflows', back.workflow === 'wf-a' && back.seconds === 5 && back.fps === 24 && back.endWorkflow === 'wf-a-end' && back.extendWorkflow === 'wf-a-ext' && back.extendContext === 9, back)
  r = await call('ruleset_write', { tags: ['duel'], part: 'writer', text: 'x', reason: 'x', pack: a!.id })
  check('ruleset_write with a pack on a part that is not video is refused', /Only the video part/.test(refused(r)), r)
  r = await call('ruleset_write', { tags: ['duel'], part: 'video', text: '- DUEL FOR ALPHA again', reason: 'x', pack: 'nope' })
  check('ruleset_write with a pack that is not there is refused', /There is no pack/.test(refused(r)), r)
  r = await call('ruleset_write', { tags: ['duel'], part: 'video', text: '- DUEL FOR ALPHA again', reason: 'x', pack: a!.id })
  check('ruleset_write with a pack writes the text for that model and leaves the general text', /the pack model-alpha-v2/.test(String(r.wordedFor)) && rulesets.getRuleset(['duel']).parts.video?.text.includes('GENERAL DUEL TEXT') === true, r)
  r = await call('rules_read', { id: 'video.rules' })
  check('rules_read says a block is the archive (rule isolation) and which packs have their own', /archive/.test(String(r.wordedPerModel)) && String(r.wordedPerModel).includes(a!.id), r.wordedPerModel)
  r = await call('pack_remove', { pack: 'gamma', reason: 'test' })
  check('pack_remove does not run without the owner having said yes', /only after they have said yes/.test(refused(r)) && !!packs.library().find((p) => p.id === 'gamma'), r)
  const asked = await approvalNeeded('pack_remove', JSON.stringify({ pack: a!.id, reason: 'a test' }), run)
  console.log('     the owner would be asked:\n       ' + String('question' in asked ? asked.question : JSON.stringify(asked)).replace(/\n/g, '\n       '))
  check('the question to the owner says what goes and what stays', 'question' in asked && /keep their jobs/.test(asked.question) && /No model file/.test(asked.question))
  r = await call('pack_remove', { pack: 'gamma', reason: 'test' }, true)
  check('with the yes it is removed, and its workflow is in no pack', r.removed === 'gamma' && !packs.ofWorkflow('wf-loose'), r)

  console.log(failed ? `\n${failed} FAILED` : '\nall passed')
  process.exit(failed ? 1 : 0)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

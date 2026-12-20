/**
 * A check of rule isolation (docs/rule-isolation.md, slice A) on a scratch data folder: no ComfyUI, no
 * text model, no live server. Every text is a made-up marker word, so a check reads which marker a
 * lookup gives and never what any wording says. The picture pack is that of picturefixtures.ts's made-up
 * picture workflow, adopted and set (the app has no built-in graph).
 *
 * Run: SCENECHAT_DATA=<an empty scratch folder> npx tsx scripts/isolationtest.ts
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as store from '../src/server/store'
import * as videos from '../src/server/video'
import * as rulesets from '../src/server/rulesets'
import * as rules from '../src/server/rules'
import * as packs from '../src/server/packs'
import * as savedtrials from '../src/lab/savedtrials'
import { withTrialInputs } from '../src/server/trialinputs'
import { stackOf } from '../src/shared/rulesets'
import { LEGACY_VIDEO_WORDING, videoDirectionMessages } from '../src/server/prompts'
import { callTool, type Run } from '../src/lab/tools'
import { loadConfig } from '../src/lab/config'
import { adoptPictureFixtures, fixtureComfy } from './picturefixtures'
import { migrate } from './isolationmigrate'

if (!process.env.SCENECHAT_DATA || !/scratchpad/i.test(process.env.SCENECHAT_DATA)) throw new Error('Run this on a scratch data folder (SCENECHAT_DATA).')

let failed = 0
let passed = 0
const check = (what: string, ok: boolean, detail?: unknown): void => {
  if (ok) passed++
  else failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok || detail === undefined ? '' : `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 600)}`}`)
}

const graph = (unet: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  '1': { class_type: 'UNETLoader', inputs: { unet_name: unet } },
  '2': { class_type: 'LoadImage', inputs: { image: '{{image}}' } },
  '3': { class_type: 'CLIPTextEncode', inputs: { text: '{{prompt}}', clip: ['9', 0] } },
  '9': { class_type: 'CLIPLoader', inputs: { clip_name: 'some-text-encoder.safetensors' } },
  '4': { class_type: 'SaveVideo', inputs: { video: ['1', 0], fps: '{{fps}}', seed: '{{seed}}' } },
  ...extra
})
const adopt = (name: string, g: Record<string, unknown>): Promise<unknown> => videos.adoptVideoWorkflow({ name, description: `test workflow ${name}`, graph: g })

async function main(): Promise<void> {
  mkdirSync(store.libraryDir(), { recursive: true })
  // settings of this folder: a ComfyUI that cannot answer, read back before anything starts
  writeFileSync(join(store.libraryDir(), 'settings.json'), JSON.stringify({ comfy: { url: 'http://127.0.0.1:9' } }))
  const comfyUrl = (await store.getSettings()).comfy.url
  if (comfyUrl !== 'http://127.0.0.1:9') throw new Error(`The scratch settings were not read back (ComfyUI at ${comfyUrl}): stopping before anything starts.`)

  await adopt('wf-a', graph('video/model-alpha.safetensors'))
  await adopt('wf-a-end', graph('video/model-alpha.safetensors', { '5': { class_type: 'LoadImage', inputs: { image: '{{lastImage}}' } } }))
  await adopt('wf-a-ext', graph('video/model-alpha.safetensors', { '6': { class_type: 'LoadVideo', inputs: { file: '{{previous}}' } } }))
  await adopt('wf-b', graph('video/model-beta.safetensors'))
  const base = videos.cleanVideoSettings((await store.getSettings()).video)
  let v = videos.withProfile(base, 'standard', { ...videos.profileOf(base, 'standard'), workflow: 'wf-a', endWorkflow: 'wf-a-end', extendWorkflow: 'wf-a-ext', seconds: 5, fps: 24 })
  rulesets.saveTag({ name: 'night', about: 'Moonlit scenes', kind: 'alternate', when: 'The scene is lit only by moonlight.' }, 'test')
  v = videos.withProfile(v, 'night', { ...videos.profileOf(v, 'night'), workflow: 'wf-b', seconds: 4, fps: 25 })
  // the app has no built-in picture graph: the picture pack is the made-up picture workflow's
  adoptPictureFixtures(await import('../src/server/pictures'))
  const settings = await store.saveSettings({ video: videos.cleanVideoSettings(v), comfy: { ...(await store.getSettings()).comfy, ...fixtureComfy() } })
  await videos.rememberNumbers(settings.video)

  // the shared (archive) text and a family text of video.rules, written as they were before isolation
  rules.setRule('video.rules', 'MARKER-SHARED-VIDEO', 'test', 'test')
  rules.setRule('director.extra', 'MARKER-STORY-EXTRA', 'test', 'test')
  await packs.ensure(settings, rulesets.library())
  packs.ensurePictures()
  const a = packs.ofWorkflow('wf-a')!
  const b = packs.ofWorkflow('wf-b')!
  const pic = packs.ofPicture(settings)!
  check('scratch packs: two video packs and the picture pack', !!a && !!b && !!pic && a.id !== b.id, packs.library().map((p) => p.id))
  packs.describe(a.id, { family: 'fam-x' }, 'test')
  packs.describe(b.id, { family: 'fam-x' }, 'test')
  packs.writeFamilyText('fam-x', 'video.rules', 'MARKER-FAMILY-VIDEO', 'in place', 'test', 'test')

  // a pack's own text that stood in place of the levels before isolation (the migration keeps it, with the advice that left the code added)
  packs.writeText(b.id, 'video.rules', 'MARKER-B-OWN', { origin: 'tested', tested: true }, 'test', 'test')

  // ---- migration, dry run first: counts only, nothing written
  const before = JSON.stringify(packs.library())
  const dry = await migrate({ apply: false })
  check('migration dry run counts what it would write, by block', dry.texts.write > 0 && (dry.byBlock['video.rules'] ?? 0) >= 2, dry)
  check('migration dry run writes nothing', JSON.stringify(packs.library()) === before && !dry.written)
  const applied = await migrate({ apply: true })
  // written lists the texts written and the own texts the advice was added to (legacy)
  check('migration apply writes what the dry run counted', applied.texts.write === dry.texts.write && applied.texts.legacy === dry.texts.legacy && dry.texts.legacy === 1 && (applied.written?.length ?? 0) === dry.texts.write + dry.texts.legacy, { dry: dry.texts, applied: applied.texts })
  const bOwn = packs.get(b.id).wording['video.rules']
  check("migration: a pack's own text in place is kept, with the advice that left the code added after it, its origin as it was", bOwn?.text === `MARKER-B-OWN\n${LEGACY_VIDEO_WORDING.trim()}` && bOwn.origin === 'tested' && !bOwn.untested, bOwn && { origin: bOwn.origin, n: bOwn.text.length })
  // Before isolation the motion writer was also given advice from the code beside any video.rules text; it left the
  // code when the prompt came to be put together (slice B, prompts.ts LEGACY_VIDEO_WORDING), so the migration adds it
  // after the text it carries over, once: what the model was told before is the family's text and then that advice.
  const toldBefore = `MARKER-FAMILY-VIDEO\n${LEGACY_VIDEO_WORDING.trim()}`
  const timesLegacy = (s: string | undefined): number => (s ?? '').split(LEGACY_VIDEO_WORDING.trim()).length - 1
  const aText = packs.get(a.id).wording['video.rules']
  check("migration: a video pack's own text is what it was told before (its family's text, in place, then the advice that left the code)", aText?.text === toldBefore, aText?.text.length)
  check('migration: the text is marked copied from the archive and untested', aText?.origin === 'copied' && aText.copiedFrom === 'archive' && aText.untested === true, aText)
  check('migration: the end and extend input types got their own text, the same as the main one', packs.get(a.id).wording['video.rules#end']?.text === toldBefore && packs.get(a.id).wording['video.rules#extend']?.text === toldBefore, Object.keys(packs.get(a.id).wording))
  // since slice B, video.opening and video.dialogue are defined blocks with shipped templates: each input type of a pack in use gets them as its own
  check('migration: the shipped templates of video.opening and video.dialogue are each input type\'s own, copied from the archive', ['video.opening', 'video.dialogue'].every((blk) => ['', '#end', '#extend'].every((s) => { const t = packs.get(a.id).wording[`${blk}${s}`]; return !!t && t.text === rules.sharedText(blk).trim() && t.copiedFrom === 'archive' && t.untested === true })), Object.keys(packs.get(a.id).wording))
  const again = await migrate({ apply: true })
  check('migration applied twice writes nothing more', again.texts.write === 0 && again.texts.legacy === 0 && again.texts.kept >= applied.texts.write, again.texts)
  check('migration applied twice: the advice that left the code is in each video.rules text once', ['video.rules', 'video.rules#end', 'video.rules#extend'].every((k) => timesLegacy(packs.get(a.id).wording[k]?.text) === 1 && timesLegacy(packs.get(b.id).wording[k]?.text) <= 1) && timesLegacy(packs.get(b.id).wording['video.rules']?.text) === 1)

  // ---- the lookup: a pack's own text for its input type, nothing else
  for (const input of ['main', 'end', 'extend']) packs.clearText(a.id, 'video.rules', 'test', input)
  for (const input of ['main', 'end', 'extend']) packs.clearText(b.id, 'video.rules', 'test', input)
  check('no pack: a generator block is told nothing', rules.wordingFor('video.rules') === '' && rules.wordingFor('video.rules', undefined, 'end') === '')
  check('a pack without a text of the block is told nothing (no shared, no family)', rules.wordingFor('video.rules', a.id) === '', rules.wordingFor('video.rules', a.id))
  packs.writeText(a.id, 'video.rules', 'MARKER-A-MAIN', { origin: 'tested', input: 'main', tested: true }, 'test', 'test')
  packs.writeText(a.id, 'video.rules', 'MARKER-A-END', { origin: 'tested', input: 'end', tested: true }, 'test', 'test')
  check('main input type: the pack\'s main text alone', rules.wordingFor('video.rules', a.id) === 'MARKER-A-MAIN' && rules.wordingFor('video.rules', a.id, 'main') === 'MARKER-A-MAIN')
  check('end input type: the pack\'s end text alone', rules.wordingFor('video.rules', a.id, 'end') === 'MARKER-A-END')
  check('extend input type without a text: nothing (no fallback to main)', rules.wordingFor('video.rules', a.id, 'extend') === '')
  check('another pack of the same family is told nothing of this one or the family', rules.wordingFor('video.rules', b.id).includes('MARKER-A') === false && !rules.wordingFor('video.rules', b.id).includes('MARKER-FAMILY'))
  check('a story block is unchanged: its shared text, whatever the pack', rules.wordingFor('director.extra') === 'MARKER-STORY-EXTRA' && rules.wordingFor('director.extra', a.id) === 'MARKER-STORY-EXTRA')
  const parts = rules.wordingParts('video.rules', a.id)
  check('the levels of a generator block: shared and family marked archive, the pack part told', parts.filter((p) => p.archive).length >= 1 && parts.some((p) => !p.archive && p.text === 'MARKER-A-MAIN'), parts.map((p) => ({ level: p.level, archive: p.archive, n: p.text.length })))
  check('the director sheets are generator blocks with nothing by default', rules.perModel('director.picture') && rules.perModel('director.video') && rules.wordingFor('director.video', a.id) === '' && rules.wordingFor('director.picture', pic.id) === '')
  packs.writeText(a.id, 'director.video', 'MARKER-A-SHEET', { origin: 'tested', tested: true }, 'test', 'test')
  check("a video pack's sheet is its own", rules.wordingFor('director.video', a.id) === 'MARKER-A-SHEET' && rules.wordingFor('director.video', b.id) === '')

  const directing = (pack?: string): string => JSON.stringify(videoDirectionMessages({ settings, picture: 'data:image/png;base64,AAAA', caption: 'A made-up caption.', moment: 'A made-up reply.', seconds: 5, pov: 'third', videoPack: pack } as Parameters<typeof videoDirectionMessages>[0]))
  check("directing a video from a picture: the video pack's sheet is told", directing(a.id).includes('MARKER-A-SHEET'))
  check('directing a video from a picture: a pack without a sheet is told none, and nothing is added', !directing(b.id).includes('MARKER') && directing(b.id) === directing(undefined))

  // ---- trials by key
  await withTrialInputs({ label: 'test', rules: { [`video.rules@${a.id}`]: 'MARKER-TRIAL-MAIN', [`video.rules#extend@${a.id}`]: 'MARKER-TRIAL-EXT', 'video.rules': 'MARKER-TRIAL-SHARED' } }, async () => {
    check('a trial of rule:<block>@<pack> is the main text in the trial', rules.wordingFor('video.rules', a.id) === 'MARKER-TRIAL-MAIN')
    check('a trial of rule:<block>#extend@<pack> is that input type\'s text in the trial', rules.wordingFor('video.rules', a.id, 'extend') === 'MARKER-TRIAL-EXT')
    check('the end input type is not touched by those trials', rules.wordingFor('video.rules', a.id, 'end') === 'MARKER-A-END')
    check('a trial of the shared text of a generator block is told to no model', !rules.wordingFor('video.rules', b.id).includes('MARKER-TRIAL-SHARED') && rules.wordingFor('video.rules') === '')
  })

  // ---- unguided
  check('unguided names the blocks a model has no text of', JSON.stringify(rules.unguided(['video.rules', 'video.default', 'director.extra'], a.id)) === JSON.stringify(['video.default']), rules.unguided(['video.rules', 'video.default', 'director.extra'], a.id))
  check('unguided: with no pack every generator block is unguided', rules.unguided(['caption.rules', 'caption.standard']).length === 2)

  // ---- rulesets: a generator part is told only as worded for the pack
  rulesets.saveTag({ name: 'duel', about: 'a fight', kind: 'conditional', when: 'two people fight' }, 'test')
  rulesets.createRuleset(['duel'], 'fights', 'test')
  rulesets.writePart(['duel'], 'video', 'MARKER-GENERAL-PART', false, 'test', 'test')
  rulesets.writePart(['duel'], 'video', 'MARKER-PART-A', false, 'test', 'test', a.id)
  rulesets.writePart(['duel'], 'line', 'MARKER-LINE-PART', false, 'test', 'test')
  const lib = rulesets.library()
  const told = (pack?: string): string => stackOf(lib, ['duel'], 'video', '', pack).text
  check("a ruleset's video part: the pack's own text, never the general one", told(a.id).includes('MARKER-PART-A') && !told(a.id).includes('MARKER-GENERAL-PART'), told(a.id))
  check("a ruleset's video part: a pack without its own text is told nothing of it", !told(b.id).includes('MARKER') && !told().includes('MARKER'), [told(b.id), told()])
  check("a ruleset's story part is told as before", stackOf(lib, ['duel'], 'line').text.includes('MARKER-LINE-PART'))

  // ---- the lab's tools
  const run = { id: 'test-run', dir: join(process.env.SCENECHAT_DATA!, 'lab-run'), config: await loadConfig(), model: 'test', signal: new AbortController().signal, images: new Map(), renders: 0 } as unknown as Run
  mkdirSync(run.dir, { recursive: true })
  const call = async (name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
    try {
      return (await callTool(name, JSON.stringify(args), run, false)) as Record<string, unknown>
    } catch (e) {
      return { threw: e instanceof Error ? e.message : String(e) }
    }
  }
  const refused = (r: Record<string, unknown>): string => String(r.threw ?? r.error ?? '')

  let r = await call('rules_write', { id: 'video.rules', text: 'MARKER-NEW-SHARED', reason: 'x' })
  check('rules_write refuses a generator block, naming pack_copy and the trial', /NOTHING WAS WRITTEN/.test(refused(r)) && /pack_copy/.test(refused(r)) && /trial/.test(refused(r)), r)
  check('…and writes nothing', rules.sharedText('video.rules') === 'MARKER-SHARED-VIDEO')
  r = await call('rules_write', { id: 'director.extra', text: '- MARKER-STORY-EXTRA-2', reason: 'x' })
  check('rules_write still writes a story block', !refused(r) && rules.wordingFor('director.extra') === '- MARKER-STORY-EXTRA-2', r)
  r = await call('family_write', { family: 'fam-x', block: 'video.rules', text: 'MARKER-FAM-2', reason: 'x' })
  check('family_write is refused in words and writes nothing', /NOTHING WAS WRITTEN/.test(refused(r)) && packs.familyNamed('fam-x')?.wording['video.rules']?.text === 'MARKER-FAMILY-VIDEO', r)
  r = await call('family_clear', { family: 'fam-x', block: 'video.rules' })
  check('family_clear is refused in words and clears nothing', !!refused(r) && packs.familyNamed('fam-x')?.wording['video.rules']?.text === 'MARKER-FAMILY-VIDEO', r)
  r = await call('family_write', {})
  check('family_write without arguments is refused in words', !!refused(r), r)

  r = await call('rules_archive', { block: 'video.rules' })
  check('rules_archive lists the shared and the family text, told to no turn', Array.isArray(r.texts) && (r.texts as unknown[]).length === 2 && /no turn/.test(String(r.told)), r)
  r = await call('rules_archive', {})
  check('rules_archive without a block is refused in words', !!refused(r), r)

  // ---- copy and untested
  // Since slice B, video.opening and video.dialogue are defined blocks with shipped templates, so the migration above
  // gave b its own text of them. A copy of every block from the archive is refused over them (checked below), so b
  // is first made a pack with no text of its own, as a model that has no rules yet.
  for (const blk of ['video.opening', 'video.dialogue']) packs.clearText(b.id, blk, 'test', 'main')
  check('b has no text of its own before the copy', Object.keys(packs.get(b.id).wording).length === 0, Object.keys(packs.get(b.id).wording))
  r = await call('pack_copy', { from: 'archive', to: b.id, input: 'main' })
  const bText = packs.get(b.id).wording['video.rules']
  check('pack_copy from the archive: the shared text with the advice that left the code added once (as the migration does), marked copied and untested', !refused(r) && bText?.text === `MARKER-SHARED-VIDEO\n${LEGACY_VIDEO_WORDING.trim()}` && bText.origin === 'copied' && bText.copiedFrom === 'archive' && bText.untested === true, { r, bText })
  check('pack_copy from the archive copies the shipped templates of video.opening and video.dialogue too', ['video.opening', 'video.dialogue'].every((blk) => packs.get(b.id).wording[blk]?.text === rules.sharedText(blk).trim() && packs.get(b.id).wording[blk]?.copiedFrom === 'archive'), Object.keys(packs.get(b.id).wording))
  r = await call('pack_copy', { from: 'archive', to: b.id, input: 'main' })
  check('pack_copy over a text the pack has is refused unless asked', /overwrite/i.test(refused(r)) && packs.get(b.id).wording['video.rules']?.text === `MARKER-SHARED-VIDEO\n${LEGACY_VIDEO_WORDING.trim()}`, r)
  r = await call('pack_copy', { from: 'archive:family:fam-x', to: b.id, input: 'main', blocks: ['video.rules'], overwrite: true })
  check('pack_copy from a family archive with overwrite', !refused(r) && packs.get(b.id).wording['video.rules']?.text === 'MARKER-FAMILY-VIDEO' && packs.get(b.id).wording['video.rules']?.copiedFrom === 'archive:family:fam-x', r)
  r = await call('pack_copy', { from: a.id, to: b.id, input: 'end', blocks: ['video.rules'] })
  check('pack_copy from another pack, input type by input type', !refused(r) && packs.get(b.id).wording['video.rules#end']?.text === 'MARKER-A-END' && packs.get(b.id).wording['video.rules#end']?.copiedFrom === a.id, r)
  packs.writeText(a.id, 'video.rules', 'MARKER-A-MAIN-2', { origin: 'tested', tested: true }, 'test', 'test')
  check('after a copy the two are separate', packs.get(b.id).wording['video.rules#end']?.text === 'MARKER-A-END' && rules.wordingFor('video.rules', b.id) === 'MARKER-FAMILY-VIDEO')
  r = await call('pack_copy', { to: b.id })
  check('pack_copy without from and input is refused in words, copies nothing', /NOTHING WAS COPIED/.test(refused(r)), r)

  // ---- proof
  const keep = (id: string, o: { what: string; making?: boolean; bases?: string[]; blind?: boolean; answer?: boolean }): void => {
    const bases = o.bases ?? ['MARKER-BASE-ONE']
    const t = {
      id,
      at: '2026-12-15T00:00:00.000Z',
      key: id,
      ...(o.making ? { making: true } : {}),
      call: { base: { prompt: bases[0] }, bases: bases.map((p, i) => ({ name: `b${i}`, base: { prompt: p } })), changes: [{ name: 'v1', what: o.what, text: 'MARKER-VARIANT' }], make: 'prompt', blind: !!o.blind, baseline: true, repeats: 1 },
      seed: 1,
      results: {},
      ...(o.answer === false ? {} : { answer: { done: true } })
    }
    writeFileSync(join(run.dir, `${id}.json`), JSON.stringify(t))
  }
  keep('trl-001', { what: `rule:video.rules@${b.id}` })
  keep('trl-002', { what: `rule:video.rules@${b.id}`, making: true })
  keep('trl-003', { what: `rule:video.rules@${a.id}` })
  keep('trl-004', { what: `rule:video.rules#end@${b.id}`, bases: ['MARKER-BASE-ONE', 'MARKER-BASE-TWO'] })
  keep('trl-005', { what: `rule:video.rules@${b.id}`, blind: true })
  const write = (trial?: string, input = 'main', text = 'MARKER-PROVEN'): Promise<Record<string, unknown>> => call('pack_write', { pack: b.id, block: 'video.rules', input, text, origin: 'tested', reason: 'x', ...(trial ? { trial } : {}) })
  const was = packs.get(b.id).wording['video.rules']?.text
  r = await write()
  check('pack_write without a trial is refused in words', /NOTHING WAS WRITTEN/.test(refused(r)) && /trial/.test(refused(r)), r)
  r = await write('trl-099')
  check('pack_write with a trial that is not there is refused', /NOTHING WAS WRITTEN/.test(refused(r)) && /no trial/.test(refused(r)), r)
  r = await write('trl-002')
  check('pack_write with an unfinished trial is refused', /NOTHING WAS WRITTEN/.test(refused(r)) && /being made/.test(refused(r)), r)
  r = await write('trl-003')
  check('pack_write with a trial that did not try the key is refused', /NOTHING WAS WRITTEN/.test(refused(r)) && /did not try/.test(refused(r)), r)
  r = await write('trl-005')
  check('pack_write with a blind trial whose labels are not back is refused', /NOTHING WAS WRITTEN/.test(refused(r)) && /blind/.test(refused(r)), r)
  check('…and none of them wrote anything', packs.get(b.id).wording['video.rules']?.text === was)
  r = await write('trl-001')
  const proven = packs.get(b.id).wording['video.rules']
  check('pack_write with its proof writes, clears untested and says how the length changed', !refused(r) && proven?.text === 'MARKER-PROVEN' && !proven.untested && proven.origin === 'tested' && typeof r.lengthChange === 'string' && /trl-001/.test(String(r.proof)), { r, proven })

  // the regression set: a saved trial of fixed bases that every proof of the input type includes
  await savedtrials.save({ name: 'iso-regression', trial: { bases: [{ name: 'one', prompt: 'MARKER-BASE-ONE' }, { name: 'two', prompt: 'MARKER-BASE-TWO' }], make: 'prompt' } }, { dir: run.dir, by: 'test' })
  r = await call('pack_regression', { pack: b.id, input: 'end', trial: 'no-such-trial' })
  check('pack_regression with a saved trial that is not there is refused', !!refused(r) && !packs.get(b.id).regression?.end, r)
  r = await call('pack_regression', { pack: b.id, input: 'end', trial: 'iso-regression' })
  check('pack_regression sets the saved trial for the input type', !refused(r) && packs.get(b.id).regression?.end === 'iso-regression', r)
  keep('trl-006', { what: `rule:video.rules#end@${b.id}` })
  r = await write('trl-006', 'end', 'MARKER-PROVEN-END')
  check('pack_write with a trial that left out bases of the regression set is refused', /NOTHING WAS WRITTEN/.test(refused(r)) && /regression/.test(refused(r)) && packs.get(b.id).wording['video.rules#end']?.text === 'MARKER-A-END', r)
  r = await write('trl-004', 'end', 'MARKER-PROVEN-END')
  check('pack_write with a trial on the regression set writes, and says so', !refused(r) && packs.get(b.id).wording['video.rules#end']?.text === 'MARKER-PROVEN-END' && /iso-regression/.test(String(r.proof)) && !packs.get(b.id).wording['video.rules#end']?.untested, r)
  r = await call('pack_write', { pack: b.id, block: 'video.rules', origin: 'tested', trial: 'trl-001', reason: 'x' })
  check('pack_write without its text is refused in words', /NOTHING WAS WRITTEN/.test(refused(r)), r)

  // ---- what the lab reads of a pack
  r = await call('pack_read', { pack: b.id })
  const wording = r.wording as Record<string, unknown> | undefined
  check('pack_read shows the texts per input type and the regression set', !!wording?.['video.rules'] && !!wording?.['video.rules#end'] && JSON.stringify(r.regression).includes('iso-regression'), Object.keys(wording ?? {}))

  // ---- pack files carry the new fields, and not the regression set (a saved trial of this PC)
  await call('pack_copy', { from: 'archive', to: b.id, input: 'extend', blocks: ['video.rules'] })
  const { exportBundle } = await import('../src/server/packfile')
  const bundle = await exportBundle(b.id, 'test')
  check('a pack file is of version 3 and carries texts per input type and where a copy is from, not the regression set', bundle.version === 3 && !!bundle.pack.wording['video.rules#end'] && bundle.pack.wording['video.rules#extend']?.copiedFrom === 'archive' && bundle.pack.wording['video.rules#extend']?.untested === true && !bundle.pack.regression, { v: bundle.version, keys: Object.keys(bundle.pack.wording) })

  console.log(`\n${passed} passed, ${failed} failed`)
  if (failed) process.exitCode = 1
}

main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})

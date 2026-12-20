/**
 * A check of rule isolation's switch at the start of the app (src/server/isolationmigrate.ts
 * migrateAtStart) on a scratch data folder: no ComfyUI, no text model, no live server. Every text is a
 * made-up marker word.
 *
 * Run: SCENECHAT_DATA=<an empty scratch folder> npx tsx scripts/isolationstarttest.ts
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as store from '../src/server/store'
import * as videos from '../src/server/video'
import * as rulesets from '../src/server/rulesets'
import * as rules from '../src/server/rules'
import * as packs from '../src/server/packs'
import { wordingFor } from '../src/server/rules'
import '../src/server/prompts' // the rule blocks are declared where they are used
import { migrateAtStart, migrationRecord } from '../src/server/isolationmigrate'

if (!process.env.SCENECHAT_DATA || !/scratchpad/i.test(process.env.SCENECHAT_DATA)) throw new Error('Run this on a scratch data folder (SCENECHAT_DATA).')

let failed = 0
let passed = 0
const check = (what: string, ok: boolean, detail?: unknown): void => {
  if (ok) passed++
  else failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok || detail === undefined ? '' : `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 600)}`}`)
}

const graph = (unet: string): Record<string, unknown> => ({
  '1': { class_type: 'UNETLoader', inputs: { unet_name: unet } },
  '2': { class_type: 'LoadImage', inputs: { image: '{{image}}' } },
  '3': { class_type: 'CLIPTextEncode', inputs: { text: '{{prompt}}', clip: ['9', 0] } },
  '9': { class_type: 'CLIPLoader', inputs: { clip_name: 'some-text-encoder.safetensors' } },
  '4': { class_type: 'SaveVideo', inputs: { video: ['1', 0], fps: '{{fps}}', seed: '{{seed}}' } }
})

async function main(): Promise<void> {
  const lib = store.libraryDir()
  mkdirSync(lib, { recursive: true })
  writeFileSync(join(lib, 'settings.json'), JSON.stringify({ comfy: { url: 'http://127.0.0.1:9' } }))
  const comfyUrl = (await store.getSettings()).comfy.url
  if (comfyUrl !== 'http://127.0.0.1:9') throw new Error(`The scratch settings were not read back (ComfyUI at ${comfyUrl}): stopping before anything starts.`)

  // a library from before isolation: one video model whose rules came from the shared text
  await videos.adoptVideoWorkflow({ name: 'wf-a', description: 'test workflow wf-a', graph: graph('video/model-alpha.safetensors') })
  const base = videos.cleanVideoSettings((await store.getSettings()).video)
  const settings = await store.saveSettings({ video: videos.cleanVideoSettings(videos.withProfile(base, 'standard', { ...videos.profileOf(base, 'standard'), workflow: 'wf-a', seconds: 5, fps: 24 })) })
  await videos.rememberNumbers(settings.video)
  rules.setRule('video.rules', 'MARKER-SHARED-VIDEO', 'test', 'test')
  await packs.ensure(settings, rulesets.library())
  packs.ensurePictures()
  const a = packs.ofWorkflow('wf-a')!
  check('scratch library: a video pack with no text of its own', !!a && !a.wording['video.rules'], a?.wording)
  check('before the switch the model has no rules of its own (what a start without the migration would tell it)', !wordingFor('video.rules', a.id).trim())
  check('no record before the first start', (await migrationRecord()) === undefined)
  const packsBefore = readFileSync(join(lib, 'packs.json'), 'utf8')

  // ---- the first start
  const first = await migrateAtStart()
  check('the first start runs the switch', first.ran === true, first)
  const rec = await migrationRecord()
  check('it leaves a record with counts, and the backup it made', !!rec && rec.report.apply === true && rec.report.texts.write > 0 && rec.backup.files.includes('packs.json'), rec)
  check('the backup is packs.json as it was before the switch, byte for byte', readFileSync(join(lib, 'before-isolation', 'packs.json'), 'utf8') === packsBefore)
  check('the model is told its own text now: the shared text it was told before', wordingFor('video.rules', a.id).startsWith('MARKER-SHARED-VIDEO'), wordingFor('video.rules', a.id).slice(0, 40))
  check('the record holds no text', !JSON.stringify(rec).includes('MARKER'))

  // ---- a later start: nothing touched again, even after the shared text and the pack changed
  rules.setRule('video.rules', 'MARKER-SHARED-LATER', 'test', 'test')
  packs.writeText(a.id, 'video.rules', 'MARKER-OWN-LATER', { origin: 'tested', tested: true }, 'test', 'test')
  const packsAfter = readFileSync(join(lib, 'packs.json'), 'utf8')
  const second = await migrateAtStart()
  check('a second start does not run it again', second.ran === false)
  check('and writes nothing: the pack and the backup are as they were', readFileSync(join(lib, 'packs.json'), 'utf8') === packsAfter && readFileSync(join(lib, 'before-isolation', 'packs.json'), 'utf8') === packsBefore)

  // ---- a new library (no packs, no rulesets): the record and nothing else
  const fresh = join(process.env.SCENECHAT_DATA!, 'fresh')
  process.env.SCENECHAT_DATA = fresh
  mkdirSync(store.libraryDir(), { recursive: true })
  if (!store.libraryDir().startsWith(fresh)) throw new Error('The data folder did not follow SCENECHAT_DATA: stopping.')
  const r3 = await migrateAtStart()
  check('a new library: it runs, backs up nothing and writes its record', r3.ran === true && r3.record.backup.files.length === 0 && existsSync(join(store.libraryDir(), 'isolation-migration.json')), r3)

  console.log(`\n${passed} passed, ${failed} failed`)
  if (failed) process.exitCode = 1
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

/**
 * A check of "@expect" lines in the caption blocks (server/rules.ts): a caption that has none of the
 * words of such a line is written once more, shown the rule again, and the better of the two is used.
 * On a scratch data folder, with a made-up caption model that says what the script hands it and a
 * made-up ComfyUI, on a still-life chat.
 * Pictures go through picturefixtures.ts's made-up picture workflow, adopted and set (the app has no built-in graph).
 * Run: SCENECHAT_DATA=<an empty scratch folder> SCENECHAT_OPENROUTER_BASE=http://127.0.0.1:5298 npx tsx scripts/captionchecktest.ts
 */
import { createServer } from 'node:http'
import { adoptPictureFixtures, fixtureComfy } from './picturefixtures'
import { mkdirSync } from 'node:fs'
import * as store from '../src/server/store'
import * as rules from '../src/server/rules'
import { recaption, rerenderImage, turnFlow } from '../src/server/pipeline'
import type { Chat } from '../src/shared/types'

if (!process.env.SCENECHAT_DATA || !/scratchpad/i.test(process.env.SCENECHAT_DATA)) throw new Error('Run this on a scratch data folder (SCENECHAT_DATA).')
if (!/127\.0\.0\.1:5298/.test(process.env.SCENECHAT_OPENROUTER_BASE ?? '')) throw new Error('Point SCENECHAT_OPENROUTER_BASE at the made-up caption model of this script.')

let failed = 0
const check = (what: string, ok: boolean, detail?: unknown): void => {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok || detail === undefined ? '' : `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 1200)}`}`)
}

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

// ---- a ComfyUI that "renders" at once
let rendered = 0
const comfy = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x')
  const json = (v: unknown): void => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(v))
  }
  req.on('data', () => undefined)
  req.on('end', () => {
    if (url.pathname === '/system_stats') return json({ devices: [{ name: 'test', vram_free: 1, vram_total: 2 }], system: { argv: [] } })
    if (url.pathname === '/queue') return json({ queue_running: [], queue_pending: [] })
    if (url.pathname.startsWith('/object_info/')) {
      const node = url.pathname.split('/')[2]
      const lists: Record<string, Record<string, unknown>> = {
        UNETLoader: { unet_name: [['model-a.safetensors'], {}] },
        CLIPLoader: { clip_name: [['clip.safetensors'], {}] },
        VAELoader: { vae_name: [['vae.safetensors'], {}] },
        KSampler: { sampler_name: [['euler', 'res_multistep'], {}], scheduler: [['simple', 'normal'], {}] }
      }
      return json(lists[node] ? { [node]: { input: { required: lists[node] } } } : {})
    }
    if (url.pathname === '/internal/logs/raw') return json({ entries: [] })
    if (url.pathname === '/prompt' && req.method === 'POST') return json({ prompt_id: `p${++rendered}` })
    if (url.pathname.startsWith('/history/')) {
      const id = url.pathname.split('/')[2]
      return json({ [id]: { status: { completed: true, status_str: 'success' }, outputs: { '9': { images: [{ filename: `${id}.png`, subfolder: '', type: 'temp' }] } } } })
    }
    if (url.pathname === '/view') {
      res.writeHead(200, { 'content-type': 'image/png' })
      return res.end(PNG)
    }
    res.writeHead(404)
    res.end()
  })
})

// ---- a caption model that says the next line of the script; '' is a call that comes back empty
let script: string[] = []
interface Asked {
  system: string
  user: string
}
let asked: Asked[] = []
const model = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x')
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', () => {
    const json = (v: unknown): void => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(v))
    }
    if (url.pathname.endsWith('/models')) return json({ data: [{ id: 'fake/caption', name: 'Caption', context_length: 200000, architecture: { input_modalities: ['text'] }, supported_parameters: [], pricing: { prompt: '0', completion: '0' } }] })
    if (url.pathname.endsWith('/chat/completions')) {
      const messages = (JSON.parse(body) as { messages: { role: string; content: unknown }[] }).messages
      const text = (role: string): string => messages.filter((m) => m.role === role).map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n')
      // only the caption writer is played; anything else the app asks a text model on the way gets an empty answer
      if (!/You write the image caption/.test(text('system'))) return json({ choices: [{ message: { role: 'assistant', content: '{}' }, finish_reason: 'stop' }] })
      asked.push({ system: text('system'), user: text('user') })
      return json({ choices: [{ message: { role: 'assistant', content: script.shift() ?? 'THE SCRIPT RAN OUT' }, finish_reason: 'stop' }] })
    }
    res.writeHead(404)
    res.end()
  })
})

const BESIDE = 'A red apple on a wooden table beside a white cup.'
const LEFT = 'A red apple on a wooden table. A white cup stands to the left of the apple.'
const LEFT_SAUCER = 'A red apple on a wooden table. A white cup stands to the left of the apple, on a saucer.'
const RULE = '- Say on which side of the apple the cup stands.'

async function main(): Promise<void> {
  await new Promise<void>((r) => comfy.listen(5297, '127.0.0.1', r))
  await new Promise<void>((r) => model.listen(5298, '127.0.0.1', r))
  mkdirSync(store.libraryDir(), { recursive: true })
  await store.setKey('openrouter', 'a-test-key')
  const first = await store.getSettings()
  adoptPictureFixtures(await import('../src/server/pictures'))
  await store.saveSettings({
    comfy: { ...first.comfy, ...fixtureComfy(), url: 'http://127.0.0.1:5297', unet: 'model-a.safetensors', clip: 'clip.safetensors', vae: 'vae.safetensors' },
    openrouter: { ...first.openrouter, directorModel: 'fake/caption', imagePromptModel: 'fake/caption' }
  })

  const char = await store.saveCharacter({ ...store.blankCharacter(), name: 'Still life' })
  const direction = (brief: string): unknown => ({
    scene: store.emptyScene(),
    memory: [],
    scene_changed: false,
    look: '',
    look_changed: false,
    outfit: [],
    beat: '',
    guidance: '',
    image: { generate: true, aspect: 'square', prompt: '', brief, character: false, figures: [] }
  })
  const reply = (id: string, brief: string): unknown => ({ id, role: 'assistant', sel: 0, createdAt: 2, swipes: [{ id: `s-${id}`, content: 'The table, as it stands.', status: 'done', createdAt: 2, director: direction(brief) }] })
  const chat = {
    id: store.uid(),
    characterId: char.id,
    title: 'test',
    initialScene: store.emptyScene(),
    tags: [],
    messages: [
      { id: 'user0001', role: 'user', sel: 0, createdAt: 1, swipes: [{ id: 's0', content: 'Look at the table.', status: 'done', createdAt: 1 }] },
      reply('turn0001', 'A red apple and a white cup on a wooden table.'),
      reply('turn0002', 'A red apple alone on a wooden table.'),
      reply('turn0003', 'A red apple and a white cup on a wooden table, seen from above.')
    ],
    createdAt: 1,
    updatedAt: 2
  } as unknown as Chat
  mkdirSync(store.chatDir(chat.id), { recursive: true })
  await store.saveChat(chat)

  const refused = (id: string, text: string): string => {
    try {
      rules.setRule(id, text, 'test', '', true)
      return ''
    } catch (e) {
      return e instanceof Error ? e.message : String(e)
    }
  }
  const again = async (message: string, says: string[]): Promise<{ r: Record<string, unknown>; calls: Asked[]; left: number }> => {
    script = [...says]
    asked = []
    const r = await recaption(chat.id, message)
    return { r, calls: asked, left: script.length }
  }
  type Outcome = { lacked: string[]; outcome: string; stillLacking?: string[]; firstCaption?: string }
  const outcome = (r: Record<string, unknown>): Outcome | undefined => r.writtenAgainForExpect as Outcome | undefined
  const inForce = (r: Record<string, unknown>): { rule: string; oneOf: string[]; inCaption: boolean }[] => (r.expected as never) ?? []

  // ---- what can be written
  // director.extra takes @expect lines since T-0041 (scripts/directionchecktest.ts); picture.check is selected per turn but what it
  // says is not a step's writing that is checked (there is no blocking step any more, whose layout.extra this was before)
  check('an @expect line in a block whose step is not checked is refused', /NOTHING WAS WRITTEN/.test(refused('picture.check', `- The cup is inside the frame.\n@expect "cup"`)) && /not checked/.test(refused('picture.check', `- The cup is inside the frame.\n@expect "cup"`)))
  check('words without double quotes are refused', /cannot be read/.test(refused('caption.extra', `${RULE}\n@expect left of`)))
  check('an @expect line with nothing after it is refused', /nothing follows @expect/.test(refused('caption.extra', `${RULE}\n@expect`)))
  check('an @expect line with no rule line above it in its run is refused', /no rule line stands above it/.test(refused('caption.extra', `${RULE}\n@when "cup"\n@expect "left of"`)))
  check('nothing was written by any of those', rules.getRule('caption.extra').text === '' && rules.getRule('picture.check').text === '')
  // rule isolation: caption.extra is told as the picture pack's own text; the test writes it there too (and as the archived shared text, whose checks it reads)
  const packsMod = await import('../src/server/packs')
  packsMod.ensurePictures('test')
  const picPack = packsMod.ofPicture(await store.getSettings())!.id
  const setCaptionExtra = (text: string): ReturnType<typeof rules.setRule> => {
    const view = rules.setRule('caption.extra', text, 'test', '', true)
    if (text.trim()) packsMod.writeText(picPack, 'caption.extra', text, { origin: 'tested', tested: true }, 'test', 'test')
    else packsMod.clearText(picPack, 'caption.extra', 'test')
    return view
  }
  const resetCaptionExtra = (): void => {
    rules.resetRule('caption.extra', 'test')
    packsMod.clearText(picPack, 'caption.extra', 'test')
  }
  const written = setCaptionExtra(`@when "cup"\n${RULE}\n@expect "left of", "right of"`)
  check('a readable one is written, and the block says what it expects', JSON.stringify(written.sections) === JSON.stringify([{ when: '"cup"', characters: RULE.length, expects: ['@expect "left of", "right of"'] }]) && !written.problems, written)

  // ---- a caption that lacks the words is written once more
  let t = await again('turn0001', [BESIDE, LEFT])
  check('a caption with none of the words is written a second time', t.calls.length === 2 && t.left === 0, t.calls.length)
  check('the caption writer never sees the @ lines', t.calls.every((c) => !/@expect|@when/.test(c.system + c.user)) && t.calls[0].system.includes(RULE.slice(2)))
  check('the second call is shown the first caption, the rule line and the words', /CORRECTION/.test(t.calls[1].user) && t.calls[1].user.includes(BESIDE) && t.calls[1].user.includes(RULE) && /"left of", "right of"/.test(t.calls[1].user) && !/CORRECTION/.test(t.calls[0].user), t.calls[1].user.slice(-700))
  check('the second caption has the words, and is the answer', String(t.r.caption).startsWith(LEFT) && /second caption has all of it/.test(outcome(t.r)?.outcome ?? '') && outcome(t.r)?.firstCaption === BESIDE && outcome(t.r)?.lacked.length === 1, t.r)
  check('the answer says which @expect lines were in force and that the caption has their words', inForce(t.r).length === 1 && inForce(t.r)[0].inCaption && inForce(t.r)[0].rule === `caption.extra: ${RULE}`, t.r.expected)

  // ---- a caption that has the words costs nothing more
  t = await again('turn0001', [LEFT])
  check('a caption that has the words is not written again', t.calls.length === 1 && !outcome(t.r) && inForce(t.r)[0]?.inCaption === true, t.r)

  // ---- the second caption is no better: the first stands, and there is no third
  t = await again('turn0001', [BESIDE, 'A white cup beside a red apple on a wooden table.', LEFT])
  check('when the second caption lacks as much, the first stands and nothing is written a third time', t.calls.length === 2 && t.left === 1 && String(t.r.caption).startsWith(BESIDE) && /first caption/.test(outcome(t.r)?.outcome ?? '') && outcome(t.r)?.stillLacking?.length === 1 && inForce(t.r)[0].inCaption === false, t.r)

  // ---- the second call fails: the first stands
  t = await again('turn0001', [BESIDE, ''])
  check('when the second call comes back empty, the first caption stands', t.calls.length === 2 && String(t.r.caption).startsWith(BESIDE) && /second call failed/.test(outcome(t.r)?.outcome ?? ''), t.r)

  // ---- a turn the lines are not for
  t = await again('turn0002', ['A red apple alone on a wooden table.'])
  check('a turn its @when line does not select is not checked, and its caption gets nothing added', t.calls.length === 1 && !outcome(t.r) && t.r.expected === undefined && !t.calls[0].system.includes(RULE.slice(2)) && String(t.r.caption).startsWith('A red apple alone'), t.r)

  // ---- several lines under one rule: all have to be met, and less lacking is better
  setCaptionExtra(`@when "cup"\n${RULE}\n@expect "left of", "right of"\n@expect "saucer"`)
  t = await again('turn0001', [BESIDE, LEFT])
  check('with two lines under one rule, a second caption that meets one more of them is used, and what it still lacks is said', t.calls.length === 2 && String(t.r.caption).startsWith(LEFT) && /still lacks some of it, but less/.test(outcome(t.r)?.outcome ?? '') && outcome(t.r)?.lacked.length === 2 && outcome(t.r)?.stillLacking?.length === 1 && /saucer/.test(outcome(t.r)?.stillLacking?.[0] ?? ''), t.r)
  check('the correction names the rule once, with both sets of words', (t.calls[1].user.match(/Say on which side/g) ?? []).length === 1 && /"left of", "right of"/.test(t.calls[1].user) && /"saucer"/.test(t.calls[1].user), t.calls[1].user.slice(-600))
  t = await again('turn0001', [LEFT, LEFT_SAUCER])
  check('a caption that meets one line and not the other is written again', t.calls.length === 2 && String(t.r.caption).startsWith(LEFT_SAUCER) && /has all of it/.test(outcome(t.r)?.outcome ?? '') && outcome(t.r)?.lacked.length === 1, t.r)

  // ---- lines for every turn
  setCaptionExtra(`- Name the material of the table.\n@expect "wooden", "marble"`)
  t = await again('turn0002', ['A red apple alone on a table.', 'A red apple alone on a wooden table.'])
  check('an @expect line outside any @when run holds every caption', t.calls.length === 2 && /wooden table/.test(String(t.r.caption)) && /has all of it/.test(outcome(t.r)?.outcome ?? ''), t.r)

  // ---- the caption of a turn made in a chat (the same check, kept with the turn)
  setCaptionExtra(`@when "cup"\n${RULE}\n@expect "left of", "right of"`)
  script = [BESIDE, LEFT]
  asked = []
  await rerenderImage(chat.id, 's-turn0003')
  let saved = await store.getChat(chat.id)
  let swipe = saved?.messages.find((m) => m.id === 'turn0003')?.swipes[0]
  let kept = swipe?.director?.image.rules?.caption?.expected
  check('a picture of a turn is rendered from the second caption', asked.length === 2 && String(swipe?.image?.prompt).startsWith(LEFT) && rendered >= 1, { asked: asked.length, prompt: swipe?.image?.prompt, rendered })
  check('the turn keeps what happened', kept?.retry === 'passed' && kept.kept === 'retry' && kept.lacked.length === 1 && /caption\.extra: - Say on which side.*@expect "left of", "right of"/.test(kept.lacked[0]), swipe?.director?.image.rules)
  const flow = await turnFlow(chat.id, 'turn0003')
  const step = flow.steps.find((s) => s.id === 'caption')
  check('and its flow says so on the caption step', /second caption has it/.test(step?.retried?.outcome ?? '') && step?.retried?.found.length === 1, step)

  // a caption that passes at once leaves no record
  const chat2 = { ...chat, id: store.uid(), messages: [chat.messages[0], reply('turn0004', 'A red apple and a white cup on a wooden table.')] } as unknown as Chat
  mkdirSync(store.chatDir(chat2.id), { recursive: true })
  await store.saveChat(chat2)
  script = [LEFT]
  asked = []
  await rerenderImage(chat2.id, 's-turn0004')
  saved = await store.getChat(chat2.id)
  swipe = saved?.messages.find((m) => m.id === 'turn0004')?.swipes[0]
  kept = swipe?.director?.image.rules?.caption?.expected
  check('a caption that has the words at once is written once and leaves no record', asked.length === 1 && kept === undefined && String(swipe?.image?.prompt).startsWith(LEFT), swipe?.director?.image.rules)

  resetCaptionExtra()
  console.log(failed ? `\n${failed} FAILED` : '\nall passed')
  process.exitCode = failed ? 1 : 0
  comfy.close()
  model.close()
  comfy.closeAllConnections()
  model.closeAllConnections()
}

void main().catch((e) => {
  console.error(e)
  process.exitCode = 1
  comfy.close()
  model.close()
  comfy.closeAllConnections()
  model.closeAllConnections()
})

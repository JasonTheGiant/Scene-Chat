/**
 * The motion prompt put together by the app (docs/rule-isolation.md, slice B): the opening (the first
 * frame, by the pack's video.opening template, from the caption word for word or converted by one
 * call), the changes (the one piece a model writes, with markers for the line), and the line (by the
 * pack's video.dialogue template at the markers). First the pure assembly (server/videoassembly.ts),
 * then pipeline.videoPrompt on a made-up chat with a made-up text model: caption and converted
 * openings, a first-and-last video with its last frame, markers filled, an empty dialogue template,
 * a line the changes have no marker for, a video in parts and an extension; then the pack's opening
 * source and the lab's pack_opening tool, refused in words without its arguments.
 * Run: SCENECHAT_DATA=<an empty scratch folder> SCENECHAT_OPENROUTER_BASE=http://127.0.0.1:5298 npx tsx scripts/videoassemblytest.ts
 */
import { createServer, type Server } from 'node:http'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Chat, VideoPromptPieces } from '../src/shared/types'

if (!process.env.SCENECHAT_DATA || !/scratchpad/i.test(process.env.SCENECHAT_DATA)) throw new Error('Run this on a scratch data folder (SCENECHAT_DATA).')
if (!/127\.0\.0\.1:5298/.test(process.env.SCENECHAT_OPENROUTER_BASE ?? '')) throw new Error('Point SCENECHAT_OPENROUTER_BASE at the made-up model of this script (http://127.0.0.1:5298).')

let failed = 0
let passed = 0
const check = (what: string, ok: boolean, detail?: unknown): void => {
  if (ok) passed++
  else failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok || detail === undefined ? '' : `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 1500)}`}`)
}

// ---- made-up wording: harmless still life
const CAPTION = 'A red apple on a wooden table beside a white cup, soft window light.'
const LAST = 'The apple rests against the white cup.'
const WORDS = 'Look at that.'

// ---- a made-up text model: each job answers from what the script sets
interface Asked {
  job: string
  system: string
  user: string
}
const asked: Asked[] = []
const answers = { changes: [] as string[], opening: 'Converted first frame of an apple and a cup.' }
const JOBS: [RegExp, string][] = [
  [/You rewrite the prompt a picture was made from into the form a video model takes/, 'opening'],
  [/You write the motion prompt/, 'changes'],
  [/You plan a short video/, 'beats']
]
const model = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x')
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', () => {
    const json = (v: unknown): void => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(v))
    }
    if (url.pathname.endsWith('/models'))
      return json({ data: ['fake/director', 'fake/caption', 'fake/writer'].map((id) => ({ id, name: id, context_length: 200000, architecture: { input_modalities: ['text'] }, supported_parameters: [], pricing: { prompt: '0', completion: '0' } })) })
    if (!url.pathname.endsWith('/chat/completions')) {
      res.writeHead(404)
      return res.end()
    }
    const sent = JSON.parse(body) as { stream?: boolean; messages: { role: string; content: unknown }[] }
    const text = (role: string): string => sent.messages.filter((m) => m.role === role).map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n')
    const system = text('system')
    const job = JOBS.find(([re]) => re.test(system))?.[1] ?? 'other'
    asked.push({ job, system, user: text('user') })
    const content = job === 'opening' ? answers.opening : job === 'changes' ? (answers.changes.shift() ?? 'The apple rolls a little.') : job === 'beats' ? JSON.stringify({ beats: ['The apple rolls.', 'The apple stops at the cup.'] }) : '{}'
    const usage = { prompt_tokens: 100, completion_tokens: 10 }
    if (sent.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`)
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage })}\n\n`)
      return void res.end('data: [DONE]\n\n')
    }
    json({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], usage })
  })
})
const listen = (s: Server, port: number): Promise<void> => new Promise((ok) => s.listen(port, '127.0.0.1', () => ok()))

async function pure(): Promise<void> {
  const { assembleVideoPrompt, fillOpening, fillTemplate, marker, openingParts, placesOf } = await import('../src/server/videoassembly')
  console.log('-- the assembly, on its own')
  // the opening
  const plain = fillOpening('{{first}}', CAPTION)
  check('caption opening: the caption word for word', plain.text === CAPTION && plain.firstSaid && !plain.lastSaid, plain)
  const ended = fillOpening('It starts as {{first}}{{#last}} It ends as {{last}}{{/last}}', CAPTION, LAST)
  check('first-and-last: both frames said by the template', ended.text === `It starts as ${CAPTION} It ends as ${LAST}` && ended.lastSaid, ended)
  const noLast = fillOpening('It starts as {{first}}{{#last}} It ends as {{last}}{{/last}}', CAPTION)
  check('no last frame: its section drops out', noLast.text === `It starts as ${CAPTION}` && !noLast.lastSaid, noLast)
  const lastless = fillOpening('{{first}}', CAPTION, LAST)
  check('a template without {{last}}: the last frame is not said, and that is known', lastless.text === CAPTION && !lastless.lastSaid, lastless)
  const split = openingParts('Begins: {{first}}\n---\nRewrite as sentences.\nKeep every element.')
  check('video.opening: the template, then the rules after a line "---"', split.template === 'Begins: {{first}}' && split.rules === 'Rewrite as sentences.\nKeep every element.', split)
  check('video.opening without "---": all template, no rules', openingParts('{{first}}').rules === '' && openingParts('{{first}}').template === '{{first}}')
  check('placesOf names placeholders and sections once', JSON.stringify(placesOf('{{first}} {{#last}}{{last}}{{/last}}')) === JSON.stringify(['first', 'last']), placesOf('{{first}} {{#last}}{{last}}{{/last}}'))
  check('a value with braces is put in as it is, not filled again', fillTemplate('{{words}}', { words: 'a {{who}} b', who: 'X' }) === 'a {{who}} b', fillTemplate('{{words}}', { words: 'a {{who}} b', who: 'X' }))
  check('marker(n)', marker(2) === '[[SAY 2]]')

  // the line at the markers
  const quoted = '"{{words}}"{{#voice}}, in {{voice}}{{/voice}}'
  const one = assembleVideoPrompt({ opening: CAPTION, changes: `The apple rolls. She says ${marker(1)} and smiles.`, pieces: [WORDS], dialogue: quoted })
  check('markers filled by the template', one.prompt === `${CAPTION} The apple rolls. She says "${WORDS}" and smiles.` && one.lines[0].at === 'marker' && one.markersRemoved === 0, one)
  const voiced = assembleVideoPrompt({ opening: CAPTION, changes: `She says ${marker(1)}.`, pieces: [WORDS], dialogue: quoted, voice: 'a low calm voice' })
  check('the voice section is said when the card has a voice', voiced.prompt.endsWith(`She says "${WORDS}", in a low calm voice.`), voiced.prompt)
  const who = assembleVideoPrompt({ opening: '', changes: `${marker(1)}`, pieces: [WORDS], dialogue: '{{who}}: {{words}}', who: 'Mara' })
  check('{{who}} is the chat name', who.prompt === `Mara: ${WORDS}`, who.prompt)
  const two = assembleVideoPrompt({ opening: CAPTION, changes: `First ${marker(2)} then ${marker(1)}.`, pieces: ['One.', 'Two.'], dialogue: '"{{words}}"' })
  check('two pieces, each at its own marker in the order the changes have them', two.prompt === `${CAPTION} First "Two." then "One.".` && two.lines.every((l) => l.at === 'marker'), two)
  const curly = assembleVideoPrompt({ opening: '', changes: `She says “${marker(1)}” softly.`, pieces: [WORDS], dialogue: '"{{words}}"' })
  check('a marker the writer put in quotes is not quoted twice', curly.prompt === `She says "${WORDS}" softly.`, curly.prompt)

  // the empty template
  const empty = assembleVideoPrompt({ opening: CAPTION, changes: `The apple rolls. She says ${marker(1)} quietly.`, pieces: [WORDS], dialogue: '' })
  check('empty template: markers taken out, the words not put in', empty.prompt === `${CAPTION} The apple rolls. She says quietly.` && !empty.prompt.includes(WORDS) && empty.lines[0].at === 'left out', empty)
  const emptyNoMarker = assembleVideoPrompt({ opening: CAPTION, changes: 'The apple rolls.', pieces: [WORDS], dialogue: '  ' })
  check('empty template and no marker: left out, nothing appended', emptyNoMarker.prompt === `${CAPTION} The apple rolls.` && emptyNoMarker.lines[0].at === 'left out', emptyNoMarker)

  // unplaced pieces, stray markers
  const unplaced = assembleVideoPrompt({ opening: CAPTION, changes: 'The apple rolls.', pieces: [WORDS], dialogue: '"{{words}}"' })
  check('a piece with no marker: appended after the changes by the template, recorded as end', unplaced.prompt === `${CAPTION} The apple rolls. "${WORDS}"` && unplaced.lines[0].at === 'end', unplaced)
  const halfPlaced = assembleVideoPrompt({ opening: '', changes: `She says ${marker(1)}.`, pieces: ['One.', 'Two.'], dialogue: '"{{words}}"' })
  check('one placed, one appended', halfPlaced.prompt === 'She says "One.". "Two."' && halfPlaced.lines[0].at === 'marker' && halfPlaced.lines[1].at === 'end', halfPlaced)
  const writtenOut = assembleVideoPrompt({ opening: '', changes: `She says "${WORDS}" and laughs.`, pieces: [WORDS], dialogue: '"{{words}}"' })
  check('words the writer wrote out anyway: not put in a second time, recorded', writtenOut.prompt === `She says "${WORDS}" and laughs.` && writtenOut.lines[0].at === 'in the changes', writtenOut)
  const stray = assembleVideoPrompt({ opening: '', changes: `A ${marker(1)} B ${marker(1)} C ${marker(3)}.`, pieces: [WORDS], dialogue: '"{{words}}"' })
  check('a repeated marker and one past the pieces: taken out and counted', stray.prompt === `A "${WORDS}" B C.` && stray.markersRemoved === 2, stray)
  const noLine = assembleVideoPrompt({ opening: CAPTION, changes: `It rolls ${marker(1)}.`, pieces: [], dialogue: '"{{words}}"' })
  check('no line at all: a marker is taken out', noLine.prompt === `${CAPTION} It rolls.` && noLine.markersRemoved === 1 && noLine.lines.length === 0, noLine)
  const same = assembleVideoPrompt({ opening: CAPTION, changes: `She says ${marker(1)}.`, pieces: [WORDS], dialogue: quoted })
  check('the same pieces put together twice: the same prompt (deterministic)', same.prompt === assembleVideoPrompt({ opening: CAPTION, changes: `She says ${marker(1)}.`, pieces: [WORDS], dialogue: quoted }).prompt)
}

async function main(): Promise<void> {
  await pure()
  await listen(model, 5298)
  const store = await import('../src/server/store')
  const videos = await import('../src/server/video')
  const packs = await import('../src/server/packs')
  const pipeline = await import('../src/server/pipeline')
  const { withTrialInputs } = await import('../src/server/trialinputs')
  const { encodePng } = await import('../src/server/decisions')
  const { callTool } = await import('../src/lab/tools')
  type Run = import('../src/lab/tools').Run

  mkdirSync(store.libraryDir(), { recursive: true })
  await store.setKey('openrouter', 'a-test-key')
  const first = await store.getSettings()
  // a ComfyUI address where nothing listens: nothing in this script renders
  await store.saveSettings({
    comfy: { ...first.comfy, url: 'http://127.0.0.1:5199', livePreview: false },
    openrouter: { ...first.openrouter, writerModel: 'fake/writer', directorModel: 'fake/director', imagePromptModel: 'fake/caption' }
  })
  const kept = JSON.parse(readFileSync(join(store.libraryDir(), 'settings.json'), 'utf8')) as { comfy?: { url?: string } }
  if (kept.comfy?.url !== 'http://127.0.0.1:5199') throw new Error(`The settings read back name ComfyUI at ${kept.comfy?.url}: not the made-up address. Stopped before anything ran.`)
  check('settings written in <data>/library/settings.json, the ComfyUI address read back', true)

  const videoGraph = (unet: string, end = false) => ({
    '1': { class_type: 'UNETLoader', inputs: { unet_name: unet } },
    '2': { class_type: 'LoadImage', inputs: { image: '{{image}}' } },
    ...(end ? { '6': { class_type: 'LoadImage', inputs: { image: '{{lastImage}}' } } } : {}),
    '3': { class_type: 'CLIPTextEncode', inputs: { text: '{{prompt}}' } },
    '7': { class_type: 'PrimitiveString', inputs: { value: '{{speechText}}' } },
    '5': { class_type: 'EmptyVideoLatent', inputs: { width: '{{width}}', height: '{{height}}', length: '{{frames}}' } },
    '4': { class_type: 'SaveVideo', inputs: { video: ['1', 0], fps: '{{fps}}', seed: '{{seed}}' } }
  })
  await videos.adoptVideoWorkflow({ name: 'wf-main', description: 'test', graph: videoGraph('model-alpha.safetensors') })
  await videos.adoptVideoWorkflow({ name: 'wf-end', description: 'test', graph: videoGraph('model-alpha.safetensors', true) })
  const vbase = videos.cleanVideoSettings((await store.getSettings()).video)
  await store.saveSettings({ video: videos.cleanVideoSettings({ ...videos.withProfile(vbase, 'standard', { ...videos.profileOf(vbase, 'standard'), workflow: 'wf-main', endWorkflow: 'wf-end', seconds: 5, fps: 24 }), parts: 1, split: true }) })
  const pack = await packs.create({ name: 'Test video model', workflow: 'wf-main' }, 'test')
  await packs.setWorkflow(pack.id, 'wf-end', 'end', 'test')
  check('a pack around the workflows', packs.ofWorkflow('wf-main')?.id === pack.id && packs.ofWorkflow('wf-end')?.id === pack.id)

  const char = await store.saveCharacter({ ...store.blankCharacter(), name: 'Still life' })
  const chat = {
    id: store.uid(),
    characterId: char.id,
    title: 'test',
    initialScene: store.emptyScene(),
    tags: [],
    messages: [
      { id: 'user0001', role: 'user', sel: 0, createdAt: 1, swipes: [{ id: 's0', content: 'Look at the table.', status: 'done', createdAt: 1 }] },
      {
        id: 'turn0001',
        role: 'assistant',
        sel: 0,
        createdAt: 2,
        swipes: [
          {
            id: 's1',
            content: `A red apple sits on the table beside a cup. "${WORDS}"`,
            status: 'done',
            createdAt: 2,
            tags: [],
            image: { id: 'i-rec', file: 'i1.png', prompt: CAPTION, negative: 'blurry', seed: 1, width: 512, height: 512, status: 'done', createdAt: 2, unet: 'model-alpha.safetensors', loras: [], mode: 't2i' },
            endImage: { id: 'i-end', file: 'i2.png', prompt: LAST, negative: 'blurry', seed: 2, width: 512, height: 512, status: 'done', createdAt: 2, unet: 'model-alpha.safetensors', loras: [], mode: 't2i' }
          }
        ]
      }
    ],
    createdAt: 1,
    updatedAt: 2
  } as unknown as Chat
  mkdirSync(store.chatDir(chat.id), { recursive: true })
  for (const f of ['i1.png', 'i2.png']) writeFileSync(join(store.chatDir(chat.id), f), encodePng(32, 32, new Uint8Array(32 * 32 * 3).fill(90)))
  await store.saveChat(chat)
  // the ruleset library is written on its first read, which a trial may not do
  ;(await import('../src/server/rulesets')).library()

  type Answer = { prompt: string; pieces?: (VideoPromptPieces | null)[]; unguided?: { blocks: string[] }; parts?: { prompt: string }[] }
  const base = { tags: [] as string[], happens: 'The apple rolls to the cup.', shots: 'take' as const, camera: 'still', speaks: 'text' as const, line: WORDS }
  const write = async (o: Record<string, unknown>, rules?: Record<string, string>): Promise<{ a: Answer; calls: Asked[] }> => {
    const from = asked.length
    const go = (): Promise<Record<string, unknown>> => pipeline.videoPrompt(chat.id, 'turn0001', undefined, { ...base, ...o } as Parameters<typeof pipeline.videoPrompt>[3])
    const a = (rules ? await withTrialInputs({ label: 'videoassemblytest', rules }, go) : await go()) as unknown as Answer
    return { a, calls: asked.slice(from) }
  }
  const P = pack.id
  // the pack's texts for this test are given as a trial's, for the main input type and for #end (the key slice A reads)
  const texts = (o: { opening?: string; dialogue?: string; end?: boolean }): Record<string, string> => {
    const out: Record<string, string> = {}
    for (const [block, t] of [['video.opening', o.opening], ['video.dialogue', o.dialogue]] as const)
      if (t !== undefined) {
        out[`${block}@${P}`] = t
        out[`${block}#end@${P}`] = t
        out[`${block}#extend@${P}`] = t
      }
    return out
  }
  const DIALOGUE = '"{{words}}"'

  console.log('-- caption opening')
  answers.changes.push(`The apple rolls toward the cup. Someone says ${'[[SAY 1]]'} off screen.`)
  const cap = await write({}, texts({ opening: '{{first}}', dialogue: DIALOGUE }))
  const capPieces = cap.a.pieces?.[0]
  check('the prompt starts with the caption word for word', cap.a.prompt.startsWith(CAPTION), cap.a.prompt)
  check('the line is put in at its marker by the dialogue template', cap.a.prompt === `${CAPTION} The apple rolls toward the cup. Someone says "${WORDS}" off screen.`, cap.a.prompt)
  check('pieces: input main, opening from the caption, the changes as written, the line at its marker', capPieces?.input === 'main' && capPieces.opening === CAPTION && capPieces.openingFrom === 'caption' && capPieces.changes.includes('[[SAY 1]]') && capPieces.lines?.[0]?.at === 'marker', capPieces)
  const capCall = cap.calls.find((c) => c.job === 'changes')
  check('one model call writes the changes, and no conversion is made', cap.calls.filter((c) => c.job === 'changes').length === 1 && !cap.calls.some((c) => c.job === 'opening'), cap.calls.map((c) => c.job))
  check('the writer is shown the opening and told the marker for the line', !!capCall && capCall.user.includes('# THE OPENING') && capCall.user.includes(CAPTION) && capCall.user.includes('[[SAY 1]]'), capCall?.user.slice(0, 600))
  check('the writer is told not to write the words', !!capCall && /DO NOT WRITE THE WORDS/.test(capCall.system), capCall?.system.slice(0, 300))
  check('the writer is not told how to quote speech (that is the dialogue template)', !!capCall && !/in double quotes/i.test(capCall.system.split('\n').filter((l) => !l.startsWith('- ')).join('\n')))
  // with slice A's lookup a pack without its own video.rules is told none and is unguided for it (no shared
  // default stands in); this pack has only the two templates, given as a trial's, so video.rules alone is named
  check('the templates are guided: only video.rules is unguided, which this pack has no text of', JSON.stringify(cap.a.unguided?.blocks) === '["video.rules"]', cap.a.unguided)

  console.log('-- converted opening')
  const before = packs.get(P).video.opening
  const set = packs.setOpening(P, 'converted', 'test')
  check('the pack opening source set to converted', set.pack.video.opening === 'converted' && before === undefined && set.was === 'caption')
  answers.changes.push(`The apple rolls. ${'[[SAY 1]]'}`)
  const conv = await write({}, texts({ opening: 'It begins with {{first}}\n---\nWrite the picture as two short sentences.', dialogue: DIALOGUE }))
  const convPieces = conv.a.pieces?.[0]
  const convCall = conv.calls.find((c) => c.job === 'opening')
  check('one conversion call, told the rules after "---" and given the caption', conv.calls.filter((c) => c.job === 'opening').length === 1 && !!convCall && convCall.system.includes('Write the picture as two short sentences.') && convCall.user.includes(CAPTION), conv.calls.map((c) => c.job))
  check('the conversion is not told the template', !!convCall && !convCall.system.includes('It begins with'))
  check('the opening is the template filled with the converted text', convPieces?.opening === `It begins with ${answers.opening}` && convPieces.openingFrom === 'converted', convPieces)
  check('the changes writer is shown the converted opening', !!conv.calls.find((c) => c.job === 'changes')?.user.includes(answers.opening))
  check('the prompt: opening, changes, line', conv.a.prompt === `It begins with ${answers.opening} The apple rolls. "${WORDS}"`, conv.a.prompt)
  answers.changes.push('The apple rolls.')
  const noRules = await write({ line: '' }, texts({ opening: 'It begins with {{first}}', dialogue: DIALOGUE }))
  check('converted with no rules: no call, the caption stands, and a note says so', !noRules.calls.some((c) => c.job === 'opening') && noRules.a.pieces?.[0]?.openingFrom === 'caption' && /no rules to convert by/.test(noRules.a.pieces?.[0]?.openingNote ?? ''), noRules.a.pieces?.[0])
  packs.setOpening(P, 'caption', 'test')
  check('back to caption: the field is gone from the pack', packs.get(P).video.opening === undefined)

  console.log('-- first and last')
  answers.changes.push(`The apple rolls and comes to rest. ${'[[SAY 1]]'}`)
  const end = await write({ end: true, workflow: 'wf-end' }, texts({ opening: 'From {{first}}{{#last}} to {{last}}{{/last}}', dialogue: DIALOGUE }))
  const endPieces = end.a.pieces?.[0]
  check('input end, and the opening says both frames', endPieces?.input === 'end' && endPieces.opening === `From ${CAPTION} to ${LAST}`, endPieces)
  check('the changes writer is told the last frame', !!end.calls.find((c) => c.job === 'changes')?.user.includes(LAST))
  answers.changes.push('The apple rolls.')
  const endNoLast = await write({ end: true, workflow: 'wf-end', line: '' }, texts({ opening: '{{first}}', dialogue: DIALOGUE }))
  check('a template without {{last}}: the last frame not said, and noted', endNoLast.a.pieces?.[0]?.opening === CAPTION && /no \{\{last\}\}/.test(endNoLast.a.pieces?.[0]?.openingNote ?? ''), endNoLast.a.pieces?.[0])

  console.log('-- empty dialogue template')
  answers.changes.push(`The apple rolls. Someone says ${'[[SAY 1]]'} quietly.`)
  const silent = await write({}, texts({ opening: '{{first}}', dialogue: '' }))
  check('the markers are taken out and the words are not in the prompt', silent.a.prompt === `${CAPTION} The apple rolls. Someone says quietly.` && !silent.a.prompt.includes(WORDS), silent.a.prompt)
  check('the line recorded as left out, and video.dialogue as unguided', silent.a.pieces?.[0]?.lines?.[0]?.at === 'left out' && !!silent.a.unguided?.blocks.includes('video.dialogue'), { pieces: silent.a.pieces, unguided: silent.a.unguided })

  console.log('-- a line with no marker')
  answers.changes.push('The apple rolls toward the cup.')
  const unplaced = await write({}, texts({ opening: '{{first}}', dialogue: DIALOGUE }))
  check('appended after the changes by the template, recorded as end', unplaced.a.prompt === `${CAPTION} The apple rolls toward the cup. "${WORDS}"` && unplaced.a.pieces?.[0]?.lines?.[0]?.at === 'end', unplaced.a)

  // a video split into parts (Settings → Video split, on in these settings since 2026-12-16, when one render became the default)
  console.log('-- a video in parts')
  answers.changes.push(`The apple starts to roll. ${'[[SAY 1]]'}`, 'The apple reaches the cup.')
  const parts = await write({ parts: 2 }, texts({ opening: '{{first}}', dialogue: DIALOGUE }))
  check('two prompts, two sets of pieces', parts.a.parts?.length === 2 && parts.a.pieces?.length === 2, parts.a)
  check('the first part opens on the picture; the later part has no opening', parts.a.pieces?.[0]?.opening === CAPTION && parts.a.pieces?.[1]?.opening === '' && parts.a.parts?.[1]?.prompt === 'The apple reaches the cup.', parts.a.pieces)
  check('both parts are the main input type', parts.a.pieces?.every((p) => p?.input === 'main'))

  console.log('-- an extension')
  answers.changes.push('The apple rolls back.')
  const ext = await write({ before: ['An earlier part.'] }, texts({ opening: '{{first}}', dialogue: DIALOGUE }))
  const extCall = ext.calls.find((c) => c.job === 'changes')
  check('input extend, no opening, nothing said', ext.a.pieces?.[0]?.input === 'extend' && ext.a.pieces[0].opening === '' && ext.a.prompt === 'The apple rolls back.', ext.a)
  check('the writer is given the picture the video started from and the video so far', !!extCall && extCall.user.includes('# THE PICTURE THE VIDEO STARTED FROM') && extCall.user.includes('An earlier part.'), extCall?.user.slice(0, 500))

  console.log('-- the opening source and pack_opening')
  const refused = (f: () => unknown, re: RegExp): boolean => {
    try {
      f()
      return false
    } catch (e) {
      return re.test((e as Error).message) && /Nothing was changed/.test((e as Error).message)
    }
  }
  check('staging is refused in words: not built', refused(() => packs.setOpening(P, 'staging', 'test'), /not built/))
  check('an unknown source is refused', refused(() => packs.setOpening(P, 'nonsense', 'test'), /nonsense/))
  check('an unknown pack is refused', refused(() => packs.setOpening('no-such-pack', 'converted', 'test'), /no-such-pack|no pack/i))
  check('nothing was changed by the refusals', packs.get(P).video.opening === undefined)
  const packsFile = join(store.libraryDir(), 'packs.json')
  const beforeFile = existsSync(packsFile) ? readFileSync(packsFile, 'utf8') : ''
  const run = { id: 'test-run', config: {}, renders: 0, signal: new AbortController().signal } as unknown as Run
  const without = (await callTool('pack_opening', JSON.stringify({ pack: P }), run).catch((e: Error) => ({ error: e.message }))) as { error?: string }
  check('pack_opening without source: refused in words, nothing written', /needs pack and source/.test(without.error ?? '') && (existsSync(packsFile) ? readFileSync(packsFile, 'utf8') : '') === beforeFile, without)
  const none = (await callTool('pack_opening', '{}', run).catch((e: Error) => ({ error: e.message }))) as { error?: string }
  check('pack_opening with no arguments: refused in words', /no arguments/.test(none.error ?? ''), none)
  const done = (await callTool('pack_opening', JSON.stringify({ pack: P, source: 'converted' }), run).catch((e: Error) => ({ error: e.message }))) as { opening?: string; was?: string }
  check('pack_opening with both: set', done.opening === 'converted' && done.was === 'caption' && packs.get(P).video.opening === 'converted', done)

  // ---- a template with a name the app has no value for is refused: it would be put in as nothing
  const { templateProblem } = await import('../src/server/videoassembly')
  const tried = (f: () => unknown): string => {
    try {
      f()
      return ''
    } catch (e) {
      return (e as Error).message
    }
  }
  const dialogueBefore = packs.get(P).wording['video.dialogue']?.text
  const wrongName = tried(() => packs.writeText(P, 'video.dialogue', 'They say: "{{line}}"', { origin: 'tested', tested: true }, 'test'))
  check('a dialogue template with {{line}} is refused, naming it and the names it can put in, and nothing is written', /\{\{line\}\}/.test(wrongName) && /\{\{words\}\}/.test(wrongName) && /Nothing was written/.test(wrongName) && packs.get(P).wording['video.dialogue']?.text === dialogueBefore, wrongName)
  const ownerWrong = tried(() => packs.writeOwnerText(P, 'video.opening', '{{opening}}', 'main', 'the owner'))
  check("the owner's write of an opening with {{opening}} is refused the same way", /\{\{opening\}\}/.test(ownerWrong) && /\{\{first\}\}/.test(ownerWrong), ownerWrong)
  check('a dialogue template of known names (sections too) is usable', templateProblem('video.dialogue', '{{#quoted}}"{{words}}"{{/quoted}}{{#voice}} in {{voice}}{{/voice}}, {{who}} ({{n}})') === undefined)
  check('an opening is read above its three dashes only: braces in its rules are words for a model', templateProblem('video.opening', 'Begins: {{first}} ends: {{last}}\n---\n- never write {{anything}} in braces') === undefined)
  check('another block is not read as a template', templateProblem('video.rules', 'say {{whatever}}') === undefined)
  const right = tried(() => packs.writeText(P, 'video.dialogue', 'They say: "{{words}}"', { origin: 'tested', tested: true }, 'test'))
  check('the same template with {{words}} is written', right === '' && packs.get(P).wording['video.dialogue']?.text === 'They say: "{{words}}"', right)

  console.log(`\n${passed} passed, ${failed} failed`)
  model.close()
  process.exit(failed ? 1 : 0)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

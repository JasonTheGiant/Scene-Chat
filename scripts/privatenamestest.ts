/**
 * A check of the -nsfw names becoming -private names (src/server/privatefiles.ts): the rename of the
 * data folder at the start (migrateNames, renameOldNames) and the readers that still find a thing
 * under its old name. On a scratch data folder, with made-up harmless JSON and lines; no server, no
 * model, no ComfyUI.
 *
 * Run: SCENECHAT_DATA=<an empty scratch folder> npx tsx scripts/privatenamestest.ts
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import * as privatefiles from '../src/server/privatefiles'

const data = process.env.SCENECHAT_DATA
if (!data || !/scratchpad/i.test(data)) throw new Error('Run this on a scratch data folder (SCENECHAT_DATA).')

let failed = 0
let passed = 0
const check = (what: string, ok: boolean, detail?: unknown): void => {
  if (ok) passed++
  else failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok || detail === undefined ? '' : `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 600)}`}`)
}
const put = (path: string, text: string): void => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text, 'utf8')
}
const read = (path: string): string => readFileSync(path, 'utf8')
const names = (dir: string): string => (existsSync(dir) ? readdirSync(dir).sort().join(',') : '')

async function main(): Promise<void> {
  // ---------------------------------------------------------------- the rename at the start
  const library = join(data!, 'library')
  put(join(library, 'rules.json'), '{"a": {"text": "plain"}}')
  put(join(library, 'rules-nsfw.json'), '{"split": 1, "entries": []}')
  put(join(library, 'chats', 'chat0001', 'chat-nsfw.json'), '{"id": "chat0001", "messages": []}')
  put(join(library, 'chats', 'chat0001', 'images', 'i1.png'), 'not a picture')
  // a folder with the suffix, and a file in it with the suffix: the file first, then the folder
  put(join(data!, 'lab', 'box-nsfw', 'notes-nsfw.md'), '- 2026-12-01 a line about a teapot\n')
  put(join(data!, 'lab', 'box-nsfw', 'brief.md'), 'a brief about a kettle\n')
  // a style file's name: the suffix before its last ending
  put(join(data!, 'styles', 'calm.style-nsfw.json'), '{"format": "scene-chat-style-file"}')
  // one whose -private name is taken: left as it is
  put(join(library, 'styles-nsfw.json'), '{"old": true}')
  put(join(library, 'styles-private.json'), '{"new": true}')
  // ones that do not end in -nsfw: never renamed
  put(join(library, 'nsfw-words.md'), 'x')
  put(join(library, 'rules-nsfw.json.123.tmp'), 'x')
  put(join(library, 'plain.json'), '{}')

  const first = privatefiles.migrateNames(data!, library)
  check('the start renames every -nsfw file and folder, deepest first, and skips one whose new name is taken', first.ran && first.renamed === 5 && first.skipped === 1 && first.failed === 0, first)
  check('a file of the library: rules-nsfw.json is rules-private.json, beside rules.json', names(library).split(',').includes('rules-private.json') && !names(library).split(',').includes('rules-nsfw.json') && existsSync(join(library, 'rules.json')) && read(join(library, 'rules-private.json')).includes('"split"'), names(library))
  check('a record in its folder: chat-nsfw.json is chat-private.json, and what is beside it stays', names(join(library, 'chats', 'chat0001')) === 'chat-private.json,images' && existsSync(join(library, 'chats', 'chat0001', 'images', 'i1.png')), names(join(library, 'chats', 'chat0001')))
  check('a folder and the file in it are both renamed, with what is in them', names(join(data!, 'lab')) === 'box-private' && names(join(data!, 'lab', 'box-private')) === 'brief.md,notes-private.md' && read(join(data!, 'lab', 'box-private', 'notes-private.md')).includes('teapot'), [names(join(data!, 'lab')), names(join(data!, 'lab', 'box-private'))])
  check('the suffix before the last ending: calm.style-nsfw.json is calm.style-private.json', names(join(data!, 'styles')) === 'calm.style-private.json', names(join(data!, 'styles')))
  check('one whose -private name is taken is left as it is, and the one there is not touched', read(join(library, 'styles-nsfw.json')).includes('old') && read(join(library, 'styles-private.json')).includes('new'))
  check('a name that does not end in -nsfw is never renamed', existsSync(join(library, 'nsfw-words.md')) && existsSync(join(library, 'rules-nsfw.json.123.tmp')) && existsSync(join(library, 'plain.json')))
  check('the answer holds counts only, no name', Object.keys(first).sort().join() === 'failed,ran,renamed,skipped', first)
  check('the run is recorded, with counts only', existsSync(join(library, 'private-names.json')) && JSON.parse(read(join(library, 'private-names.json'))).renamed === 5 && !/rules|chat|style|box|notes/.test(read(join(library, 'private-names.json'))), existsSync(join(library, 'private-names.json')) && read(join(library, 'private-names.json')))
  put(join(library, 'later-nsfw.json'), '{}')
  const second = privatefiles.migrateNames(data!, library)
  check('and once recorded it does not run again', !second.ran && second.renamed === 0 && existsSync(join(library, 'later-nsfw.json')), second)
  const direct = privatefiles.renameOldNames(library)
  check('renameOldNames by itself renames what it finds, and counts the one it skips again', direct.renamed === 1 && direct.skipped === 1 && existsSync(join(library, 'later-private.json')), direct)

  // ---------------------------------------------------------------- the readers find a thing under its old name
  const old = join(data!, 'old-names')
  // a record: only the -nsfw file is there
  put(join(old, 'card-nsfw.json'), '{"name": "a made-up card"}')
  check('a record that is only under its old name is found there', privatefiles.recordFile(join(old, 'card.json')) === join(old, 'card-nsfw.json'))
  check('a record under none of its names is not', privatefiles.recordFile(join(old, 'nothing.json')) === undefined)
  put(join(old, 'both.json'), '{"v": 1}')
  put(join(old, 'both-nsfw.json'), '{"v": 0}')
  check('a record with its plain name is read there, whatever is under the old name', privatefiles.recordFile(join(old, 'both.json')) === join(old, 'both.json'))
  // written again (no judge: it stays private), it moves to the new name and the old one is gone
  const written = await privatefiles.writeRecord('text', join(old, 'card.json'), 'a made-up card', async (file) => writeFileSync(file, '{"name": "a made-up card, again"}', 'utf8'))
  check('a record written again goes under its -private name, and its old name is gone', written === join(old, 'card-private.json') && names(old).split(',').filter((n) => n.startsWith('card')).join() === 'card-private.json' && read(written).includes('again'), names(old))

  // a store of entries: its other half only under the old name
  const store = join(old, 'blocks.json')
  put(store, JSON.stringify({ apple: { text: 'a plain block' } }))
  put(join(old, 'blocks-nsfw.json'), JSON.stringify({ split: 1, entries: [{ in: [], key: 'pear', value: { text: 'a block not rated yet' } }] }))
  const containers = [{ path: [] }]
  const whole = privatefiles.readSplit(store, containers) as Record<string, { text: string }>
  check('a store reads its entries from both halves, the other one under its old name', whole?.apple?.text === 'a plain block' && whole?.pear?.text === 'a block not rated yet', whole)
  const stampOld = privatefiles.stamp(store)
  check('and its stamp goes by that file', stampOld.split(':')[1] !== '0', stampOld)
  privatefiles.writeSplit(store, { ...whole, plum: { text: 'a new block' } }, containers)
  const again = privatefiles.readSplit(store, containers) as Record<string, { text: string }>
  check('written again, the other half is under its -private name and nothing is lost', existsSync(join(old, 'blocks-private.json')) && !existsSync(join(old, 'blocks-nsfw.json')) && again?.apple?.text === 'a plain block' && again?.pear?.text === 'a block not rated yet' && again?.plum?.text === 'a new block', { files: names(old), again })

  // lines: the other half under the old name
  const notes = join(old, 'notes.md')
  put(notes, '- 2026-12-02 a plain line\n')
  put(join(old, 'notes-nsfw.md'), '- 2026-12-01 an older line not rated yet\n')
  check('lines are read from both halves, the other one under its old name, in the order of their dates', privatefiles.readLines(notes) === '- 2026-12-01 an older line not rated yet\n- 2026-12-02 a plain line\n', privatefiles.readLines(notes))
  privatefiles.appendLine(notes, '- 2026-12-03 a new line')
  check('a line added (no judge: under the other name) moves the old half to the -private name first, and keeps every line', existsSync(join(old, 'notes-private.md')) && !existsSync(join(old, 'notes-nsfw.md')) && privatefiles.readLines(notes).split('\n').filter(Boolean).length === 3, { files: names(old), lines: privatefiles.readLines(notes) })

  console.log(`\n${passed} passed, ${failed} failed`)
  process.exit(failed ? 1 : 0)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

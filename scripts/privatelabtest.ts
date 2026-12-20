/**
 * The lab reads and sets what the owner counts as private (server/screencriteria.ts) with private_get
 * and private_set: private_get says the state and the wording; private_set runs only on the owner's yes
 * (its ask() is the question they are put), is refused in words when its arguments are lost or empty,
 * replaces the first set and keeps any further ones, and can say that nothing is private. The private
 * guide comes with the tools, and private_get runs from its short entry while private_set does not.
 * Checked on a scratch data folder with made-up wording and no model called.
 * Run: SCENECHAT_DATA=<an empty scratch folder> npx tsx scripts/privatelabtest.ts
 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import * as criteria from '../src/server/screencriteria'
import { approvalNeeded, callTool, needsReading, type Run } from '../src/lab/tools'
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
  const call = async (name: string, args: Record<string, unknown>, approved = true): Promise<Record<string, unknown>> => {
    const r = (await callTool(name, JSON.stringify(args), run, approved)) as Record<string, unknown>
    return typeof r?.error === 'string' ? { threw: r.error } : r
  }
  const verbs: unknown[] = []
  const asked = async (args: Record<string, unknown>): Promise<string> => {
    const r = await approvalNeeded('private_set', JSON.stringify(args), run)
    if ('error' in r) return `threw: ${r.error}`
    verbs.push(r.verb)
    return r.question
  }

  check('the tools bring the private guide', guideOf('private_get') === 'private' && guideOf('private_set') === 'private' && !!GUIDES.private)
  check('private_get runs from its short entry, private_set only once read', !needsReading('private_get') && needsReading('private_set'))

  let r = await call('private_get', {})
  check('at first nothing is said', r.state === 'unset' && Array.isArray(r.picture) && !(r.picture as unknown[]).length, r)

  r = await call('private_set', { picture: ['Is a red hat shown?'], reason: 'x' }, false)
  check('private_set does not run without the yes', String(r.threw).includes('said yes') && criteria.state() === 'unset', r)

  let q = await asked({ reason: 'The owner asked for it' })
  check('a call with no questions or terms is refused in words, before the owner is asked', q.startsWith('threw:') && q.includes('No questions or terms arrived'), q)
  q = await asked({ picture: ['  '], text: '', reason: 'x' })
  check('a call whose questions are all empty is refused', q.startsWith('threw:') && q.includes('empty'), q)
  q = await asked({ picture: ['Is a red hat shown?'] })
  check('a call without the reason is refused', q.startsWith('threw:') && q.includes('reason'), q)

  const args = { picture: ['Is a red hat shown?', 'Is it raining?'], text: 'Does the text mention a red hat?', terms: ['umbrella', 'drizzl*'], reason: 'The owner wants hats and rain kept private' }
  q = await asked(args)
  check('the owner is asked with the whole wording and the reason', q.includes('Is a red hat shown?') && q.includes('Is it raining?') && q.includes('Does the text mention a red hat?') && q.includes('umbrella') && q.includes('hats and rain'), q)

  check('the owner is asked to replace, not to delete', verbs.length > 0 && verbs.every((v) => v === 'replace'), verbs)
  r = await call('private_set', args)
  check('on the yes it is saved', r.state === 'set' && criteria.state() === 'set' && criteria.pictureAsks().length === 2 && criteria.termIn('A light drizzle fell'), r)
  r = await call('private_get', {})
  check('private_get gives it back', (r.picture as string[]).join('|') === 'Is a red hat shown?|Is it raining?' && r.text === 'Does the text mention a red hat?' && (r.terms as string[]).join() === 'umbrella,drizzl*', r)

  criteria.save({ sets: [...criteria.criteria().sets, { name: 'second', picture: ['Is a cat shown?'] }] })
  r = await call('private_set', { picture: ['Is a blue hat shown?'], reason: 'changed' })
  const sets = criteria.criteria().sets
  check('a change replaces the first set whole and keeps the others', sets.length === 2 && sets[0].picture?.join() === 'Is a blue hat shown?' && !sets[0].text && sets[1].name === 'second', sets)
  r = await call('private_get', {})
  check('private_get names the further sets', JSON.stringify(r.otherSets) === '["second"]', r)

  q = await asked({ everything: true, reason: 'The owner keeps nothing private' })
  check('nothing private is asked as such', q.includes('Count nothing as private'), q)
  r = await call('private_set', { everything: true, reason: 'x' })
  check('and saved as everything, the sets kept', r.state === 'everything' && criteria.criteria().sets.length === 2, r)

  console.log(failed ? `\n${failed} FAILED` : '\nall passed')
  process.exitCode = failed ? 1 : 0
}

void main()

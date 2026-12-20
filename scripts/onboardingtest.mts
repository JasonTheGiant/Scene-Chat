/**
 * Onboarding (docs/onboarding.md): the checklist's steps as read from the page's state, who counts as
 * new to what, the answers of the first start and "Reset hints" on the server, the first-times record
 * begun before the start writes the settings (so a new install is taken for a new one), the hint
 * cards' definitions, and the setup guides read in parts (folds) with links between them.
 * Run: SCENECHAT_DATA=<an empty scratch folder> npx tsx scripts/onboardingtest.mts
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

const DATA = process.env.SCENECHAT_DATA ?? ''
if (!DATA || !/scratchpad/i.test(DATA)) throw new Error('Run this on a scratch data folder (SCENECHAT_DATA).')
rmSync(DATA, { recursive: true, force: true })
mkdirSync(DATA, { recursive: true })

let failed = 0
const check = (what: string, ok: boolean, detail?: unknown): void => {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok || detail === undefined ? '' : `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 900)}`}`)
}

const ob = await import('../src/shared/onboarding')
const { HINTS } = await import('../src/shared/hints')
const md = await import('../src/renderer/src/markdown')

// ---------------------------------------------------------------- the checklist
const base = {
  keys: { openrouter: false },
  settings: { local: { url: '' }, openrouter: { writerModel: '', directorModel: '' }, comfy: { unet: '', clip: '', vae: '', workflow: '' } },
  comfyOnline: false,
  characters: 0
}
const done = (x: typeof base): string => ob.setupSteps(x).filter((s) => s.done).map((s) => s.id).join(',')
check('nothing set: no step done', done(base) === '')
check('a local model server counts as a text service', done({ ...base, settings: { ...base.settings, local: { url: 'http://127.0.0.1:1234' } } }) === 'text')
check('an OpenRouter key counts as a text service', done({ ...base, keys: { openrouter: true } }) === 'text')
check('a writer alone is not enough', done({ ...base, settings: { ...base.settings, openrouter: { writerModel: 'a/b', directorModel: ' ' } } }) === '')
check('writer and director', done({ ...base, settings: { ...base.settings, openrouter: { writerModel: 'a/b', directorModel: 'a/b' } } }) === 'writer')
// the app has no built-in picture graph: model files alone make no picture, only a picture workflow set up does
check('two of the three picture files are not enough', done({ ...base, settings: { ...base.settings, comfy: { unet: 'u', clip: 'c', vae: '', workflow: '' } } }) === '')
check('the three picture files without a picture workflow are not enough either', done({ ...base, settings: { ...base.settings, comfy: { unet: 'u', clip: 'c', vae: 'v', workflow: '' } } }) === '')
check('an adopted picture workflow', done({ ...base, settings: { ...base.settings, comfy: { unet: '', clip: '', vae: '', workflow: 'wf' } } }) === 'pictures')
check('ComfyUI answering, a character', done({ ...base, comfyOnline: true, characters: 2 }) === 'comfy,character')
check('the steps are in order', ob.setupSteps(base).map((s) => s.id).join() === 'text,comfy,writer,pictures,character')

// ---------------------------------------------------------------- who is new to what
const state = (o: Partial<import('../src/shared/onboarding').OnboardingState>): import('../src/shared/onboarding').OnboardingState => ({ startedAt: 1, existing: false, seen: {}, firsts: {}, ...o })
check('a new owner is asked the questions', ob.asksExperience(state({})))
check('an existing owner is not asked', !ob.asksExperience(state({ existing: true })))
check('an answered owner is not asked again', !ob.asksExperience(state({ experience: { chat: 'new', models: 'new', at: 1 } })))
check('a new owner sees the landing page first', ob.showsWelcome(state({})))
check('once, not after it was seen', !ob.showsWelcome(state({ seen: { welcome: 1 } })))
check('nor by an existing owner, nor once the questions were answered', !ob.showsWelcome(state({ existing: true })) && !ob.showsWelcome(state({ experience: { chat: 'new', models: 'new', at: 1 } })))
check('not answered yet: the defaults (has used chat apps, new to models)', !ob.newTo(state({}), 'chat') && ob.newTo(state({}), 'models'))
check('"a little" about models counts as new', ob.newTo(state({ experience: { chat: 'used', models: 'some', at: 1 } }), 'models'))
check('"I run ComfyUI" is not new', !ob.newTo(state({ experience: { chat: 'new', models: 'expert', at: 1 } }), 'models'))
check('new to chat', ob.newTo(state({ experience: { chat: 'new', models: 'expert', at: 1 } }), 'chat'))
check('an existing owner, never asked, is experienced', !ob.newTo(state({ existing: true }), 'chat') && !ob.newTo(state({ existing: true }), 'models'))
check('an existing owner who answered goes by the answers', ob.newTo(state({ existing: true, experience: { chat: 'new', models: 'new', at: 1 } }), 'chat'))
const open = ob.setupSteps(base)
const all = ob.setupSteps({ ...base, keys: { openrouter: true }, comfyOnline: true, characters: 1, settings: { ...base.settings, openrouter: { writerModel: 'a', directorModel: 'a' }, comfy: { unet: '', clip: '', vae: '', workflow: 'wf' } } })
check('the checklist shows to a new owner with something to do', ob.showsChecklist(state({}), open))
check('not when everything is done', !ob.showsChecklist(state({}), all))
check('not once hidden', !ob.showsChecklist(state({ seen: { 'setup.hidden': 1 } }), open))
check('not to an existing owner', !ob.showsChecklist(state({ existing: true }), open))

// ---------------------------------------------------------------- the hint cards
const ids = HINTS.map((h) => h.id)
check('hint ids are unique', new Set(ids).size === ids.length, ids)
const wanted = ['home', 'chats', 'chat', 'character', 'lab', 'models', 'rules', 'styles', 'alternates', ...['writing', 'models', 'private', 'persona', 'images', 'video', 'voice', 'presets', 'lab', 'connections', 'devices', 'notify'].map((x) => `settings.${x}`)]
check('every view has a hint card', wanted.every((w) => ids.includes(w)), wanted.filter((w) => !ids.includes(w)))
const guides = readdirSync(join(import.meta.dirname, '../docs/guides')).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3))
check('every guide a hint links exists', HINTS.every((h) => !h.guide || guides.includes(h.guide)), HINTS.filter((h) => h.guide && !guides.includes(h.guide)).map((h) => h.guide))
check('every hint has a title, a line and a paragraph', HINTS.every((h) => h.title && h.short && h.long))

// ---------------------------------------------------------------- the setup guides
const gp = md.guideParts('# Title\n\nWhy.\n\n1. One\n2. Two\n\n<details>\n<summary>More detail: things</summary>\n\nInside.\n\n<details>\n<summary>Deeper</summary>\n\nDeepest.\n\n</details>\n\nAfter the inner fold.\n\n</details>\n\nThe end.')
check('a guide: its title is taken out', gp.title === 'Title' && !JSON.stringify(gp.parts).includes('# Title'))
check('a guide: markdown, a fold, markdown', gp.parts.map((p) => p.kind).join() === 'md,fold,md', gp.parts)
const fold = gp.parts[1]
check('a fold: its summary, a fold inside it, the text after it', fold.kind === 'fold' && fold.summary === 'More detail: things' && fold.parts.map((p) => p.kind).join() === 'md,fold,md', fold)
check('a guide with no folds is one part', md.guideParts('Just text.').parts.length === 1 && md.guideParts('Just text.').title === undefined)
check('other HTML stays text', JSON.stringify(md.guideParts('<script>x</script>').parts) === JSON.stringify([{ kind: 'md', text: '<script>x</script>' }]))
const links = (text: string, allow?: (h: string) => boolean): string[] =>
  (allow ? md.parseInline(text, allow) : md.parseInline(text)).filter((x): x is Extract<typeof x, { kind: 'link' }> => x.kind === 'link').map((x) => x.href)
check('the lab keeps links to the web only', links('[a](other.md) [b](https://x.org)').join() === 'https://x.org')
check('links between guides are kept where allowed, inside bold too', md.parseInline('**[a](other.md)**', (h) => h.endsWith('.md'))[0].kind === 'strong')
check('a javascript: address is never a link', links('[a](javascript:alert(1))', (h) => /^https?:/.test(h) || /\.md$/.test(h)).length === 0)
for (const g of guides) {
  const text = readFileSync(join(import.meta.dirname, '../docs/guides', `${g}.md`), 'utf8')
  const parts = md.guideParts(text)
  const opens = (text.match(/^\s*<details\b/gim) ?? []).length
  const count = (ps: typeof parts.parts): number => ps.reduce((n, p) => n + (p.kind === 'fold' ? 1 + count(p.parts) : 0), 0)
  check(`guide ${g}: a title and every fold read`, !!parts.title && count(parts.parts) === opens, { title: parts.title, folds: count(parts.parts), opens })
  const local = [...text.matchAll(/\]\(((?:\.\.?\/)?[a-z0-9-]+\.md)(?:#[^)]*)?\)/gi)].map((m) => m[1].replace(/^\.\//, ''))
  const missing = local.filter((l) => !(l === '../recommendations.md' || guides.includes(l.replace(/\.md$/, '')) || l.toLowerCase() === 'readme.md'))
  check(`guide ${g}: its links to other guides lead somewhere`, missing.length === 0, missing)
}

// ---------------------------------------------------------------- the server's record
const store = await import('../src/server/store')
const onboarding = await import('../src/server/onboarding')
const first = await onboarding.state()
check('a new install: the record begins as new', first.existing === false && !first.experience)
// as the start does: the record first, then a save of the settings (firstpick)
await store.saveSettings({ openrouter: { ...(await store.savedSettings()).openrouter, writerModel: 'made-up/a', directorModel: 'made-up/a' } })
check('the settings were written', existsSync(join(store.libraryDir(), 'settings.json')))
check('the record still says new', (await onboarding.state()).existing === false)
let s = await onboarding.experience({ chat: 'new', models: 'some' })
check('answers are kept', s.experience?.chat === 'new' && s.experience.models === 'some' && !s.experience.skipped)
let refused = ''
await onboarding.experience({ chat: 'never', models: 'some' }).catch((e: Error) => (refused = e.message))
check('a wrong answer is refused', /character chat/.test(refused))
s = await onboarding.experience(undefined)
check('skipped: the defaults, marked', s.experience?.chat === 'used' && s.experience.models === 'new' && s.experience.skipped === true)
await onboarding.seen('hint.lab')
await onboarding.seen('setup.hidden')
await onboarding.seen('tour.other')
await onboarding.fire('models.picked', 'made up')
s = await onboarding.resetHints()
check('Reset hints forgets the hints and the hidden checklist', !s.seen['hint.lab'] && !s.seen['setup.hidden'])
check('…and keeps the rest: other marks, first-time questions, the answers', !!s.seen['tour.other'] && !!s.firsts['models.picked'] && !!s.experience)
const saved = JSON.parse(readFileSync(join(store.libraryDir(), 'onboarding.json'), 'utf8')) as { experience?: unknown }
check('the answers are on disk', !!saved.experience)

console.log(failed ? `\n${failed} failed` : '\nall passed')
process.exitCode = failed ? 1 : 0

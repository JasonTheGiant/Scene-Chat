import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

/**
 * Read-only access to the app's own source, so the orchestrator can see the mechanism behind what it
 * observes (how captions are built, how a turn becomes a render job, what the workflows contain) and
 * name the file and function in a change request.
 *
 * What is readable is the repository as git sees it: tracked files plus new files that are not
 * ignored. That leaves out node_modules, build output, .lab (tickets have their own tool) and .env
 * files. A path is only accepted when it is one of those files, so nothing outside the repository can
 * be named. Keys, settings, chats and lab sessions live in the data folder and are not reachable.
 */

const ROOT = resolve(__dirname, '../..')
// Also left out: what is written for a coding assistant that works on the app (CLAUDE.md, AGENTS.md, .claude). It is not about the lab.
const SKIP = /(^|\/)(node_modules|dist|out|\.git|\.lab|\.claude)\/|(^|\/)(CLAUDE(\.local)?|AGENTS)\.md$|(^|\/)\.env|\.(png|jpe?g|webp|gif|ico|mp3|wav|woff2?|ttf|safetensors|zip|exe|dll|pdf)$|^package-lock\.json$/i

let cache: { at: number; files: string[] } | undefined

async function files(): Promise<string[]> {
  if (cache && Date.now() - cache.at < 15_000) return cache.files
  const out = await new Promise<string>((done, fail) =>
    execFile('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: ROOT, maxBuffer: 16e6, windowsHide: true }, (e, stdout) =>
      e ? fail(new Error(`Could not list the repository (git): ${e.message}`)) : done(stdout)
    )
  )
  const list = [...new Set(out.split('\0').filter(Boolean).map((f) => f.replace(/\\/g, '/')))].filter((f) => !SKIP.test(f)).sort()
  cache = { at: Date.now(), files: list }
  return list
}

const norm = (path: string): string =>
  path
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.?\/+/, '')
    .replace(/\/+$/, '')

async function text(file: string): Promise<string | undefined> {
  try {
    const t = await readFile(join(ROOT, file), 'utf8')
    return t.includes('\0') ? undefined : t
  } catch {
    return undefined // listed by git but gone from disk
  }
}

/** Where to look first. Given with the file list. */
const GUIDE = [
  'docs/architecture.md: what the app is, how a picture is made, and what each size of change takes. Read this first.',
  'docs/recommendations.md: models that have worked well elsewhere. Offer them as that, never as the answer, and only after checking they fit this PC.',
  'src/server/prompts.ts: how the director, writer and image-caption instructions are built; the caption rules',
  'src/server/pipeline.ts: how a chat turn becomes a render job (model choice, reference images, negative prompts, alternates)',
  'src/server/pictures.ts: picture workflows: the values the app fills into one ({{prompt}}, {{reference}}, …), the slot for add-ons, adopted workflows',
  'src/server/comfy.ts: talking to ComfyUI: queueing a picture workflow, uploads, model lists',
  'src/server/video.ts: the video stage ("see a video"): the values the app fills into a video workflow, adopted workflows, frame size and frame count',
  'src/shared/types.ts: settings, scene, character and image data shapes',
  'src/lab/tools.ts: your own tools',
  'docs/using.md, docs/setup.md, docs/lab.md, docs/local-models.md, docs/reference.md: how the app behaves, in prose (README.md is the short overview)'
]

export async function listFiles(under?: string): Promise<unknown> {
  const prefix = under ? norm(under) : ''
  const all = await files()
  const shown = prefix ? all.filter((f) => f === prefix || f.startsWith(`${prefix}/`)) : all
  if (prefix && !shown.length) throw new Error(`Nothing under "${under}". Top level: ${[...new Set(all.map((f) => f.split('/')[0]))].join(', ')}`)
  const out = await Promise.all(shown.slice(0, 300).map(async (f) => ({ path: f, lines: (await text(f))?.split('\n').length ?? 0 })))
  return { files: out, more: shown.length > 300 ? shown.length - 300 : undefined, whereToLook: prefix ? undefined : GUIDE }
}

const MAX_CHARS = 20_000

/** Numbered lines of one file. Long files are read in pieces; the header says where to continue. */
export async function readLines(path: string, from?: number, lines?: number): Promise<string> {
  const file = norm(path)
  if (!(await files()).includes(file)) throw new Error(`No readable file "${path}". repo_files shows what there is; paths are relative to the repository, like src/server/comfy.ts.`)
  const body = await text(file)
  if (body === undefined) throw new Error(`${file} is not a text file`)
  const all = body.split(/\r?\n/)
  const start = Math.min(Math.max(Math.round(from ?? 1), 1), all.length)
  const want = Math.min(Math.max(Math.round(lines ?? 200), 1), 400)
  const out: string[] = []
  let chars = 0
  let n = start
  for (; n <= all.length && n < start + want; n++) {
    const line = `${String(n).padStart(5)}| ${all[n - 1]}`
    if (out.length && chars + line.length > MAX_CHARS) break
    out.push(line)
    chars += line.length + 1
  }
  const to = n - 1
  return `${file} · lines ${start}-${to} of ${all.length}${to < all.length ? ` · continue with from: ${to + 1}` : ''}\n${out.join('\n')}`
}

export async function search(query: string, opts: { regex?: boolean; under?: string; max?: number } = {}): Promise<unknown> {
  if (!query.trim()) throw new Error('query is required')
  let re: RegExp
  try {
    re = new RegExp(opts.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')
  } catch (e) {
    throw new Error(`Not a valid regular expression: ${e instanceof Error ? e.message : e}`)
  }
  const prefix = opts.under ? norm(opts.under) : ''
  const max = Math.min(Math.max(Math.round(opts.max ?? 40), 1), 100)
  const matches: string[] = []
  let total = 0
  let searched = 0
  for (const f of await files()) {
    if (prefix && f !== prefix && !f.startsWith(`${prefix}/`)) continue
    const body = await text(f)
    if (body === undefined) continue
    searched++
    body.split(/\r?\n/).forEach((line, i) => {
      if (!re.test(line.slice(0, 4000))) return
      total++
      if (matches.length < max) matches.push(`${f}:${i + 1}: ${line.trim().slice(0, 220)}`)
    })
  }
  return { matches, more: total > matches.length ? total - matches.length : undefined, filesSearched: searched }
}

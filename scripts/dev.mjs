// Live mode: the UI hot-reloads (Vite), and the API server restarts when a file it loads changes.
// Open the UI at http://localhost:5173 (or your LAN address on port 5173 from a phone).
//
// The server is restarted from here, not by `tsx watch`, because a restart ends whatever the server
// is doing (a render it waits for, a download, a lab turn), so it must happen only for a real edit:
//  - a file counts as changed only when its content differs from what the running server loaded.
//    A watcher that goes by file events and times restarts on events that change nothing: Windows
//    reports one when a file is read for the first time in an hour, and after a file copy such a
//    watcher can hold a time from the middle of the copy and take the next event for an edit.
//  - nothing typed in this window restarts the server (`tsx watch` reruns on Enter).
// Every restart, and every event that was looked at and changed nothing, goes into
// live-restarts.log beside package.json, with the time and the files.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, readFileSync, statSync, watch, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SRC = join(ROOT, 'src')
const ENTRY = join(SRC, 'server', 'index.ts')
const LOG = join(ROOT, 'live-restarts.log')
/** Events are collected for this long after the last one, so a change of many files is one restart. */
const SETTLE_MS = 150
/** A server that stops by itself is started again only if it had run at least this long. */
const MIN_UPTIME_MS = 10_000
/** Windows' exit code of a process ended by Ctrl+C or by closing its window. */
const CTRL_C_EXIT = 0xc000013a

// ---------------------------------------------------------------- the log

const pad = (n) => String(n).padStart(2, '0')
function stamp() {
  const d = new Date()
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}
function record(kind, text) {
  try {
    appendFileSync(LOG, `${stamp()}  ${kind.padEnd(8)} ${text}\n`)
  } catch {
    // the log is a convenience: live mode runs without it
  }
}
function say(text) {
  console.log(`${new Date().toLocaleTimeString()} [dev] ${text}`)
}
/** Keeps the newer half of a log that has grown past 1 MB. */
function trimLog() {
  try {
    if (statSync(LOG).size < 1_000_000) return
    const text = readFileSync(LOG, 'utf8')
    writeFileSync(LOG, text.slice(text.indexOf('\n', text.length / 2) + 1))
  } catch {
    // no log yet
  }
}

// ---------------------------------------------------------------- what the server loads

const key = (path) => (process.platform === 'win32' ? path.toLowerCase() : path)
const shown = (path) => relative(ROOT, path)
/** The content's fingerprint, or 'missing' for a file that cannot be read. */
function fingerprint(path) {
  try {
    return createHash('sha1').update(readFileSync(path)).digest('hex')
  } catch {
    return 'missing'
  }
}

// a relative import, export-from, dynamic import or require; `import type` loads nothing
const IMPORTS =
  /\b(?:import|export)\s+(?!type\s)(?:[^'"()]*?\sfrom\s*)?['"](\.{1,2}\/[^'"\n]+)['"]|\b(?:import|require)\s*\(\s*['"](\.{1,2}\/[^'"\n]+)['"]\s*\)/g
const ENDINGS = ['', '.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs', '.json']
const isFile = (path) => {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}
function resolveImport(from, specifier) {
  const base = resolve(dirname(from), specifier)
  for (const ending of ENDINGS) if (isFile(base + ending)) return { file: base + ending }
  for (const ending of ENDINGS.slice(1)) if (isFile(join(base, 'index' + ending))) return { file: join(base, 'index' + ending) }
  return { missing: base }
}

/**
 * The files the server loads, found by following the relative imports from its entry file, each
 * with the fingerprint of its content as read here; and the imports that lead to no file yet.
 * Read from the text, so it may hold a file more than the server loads (an import inside a
 * comment or a string): the cost is a restart when that file is edited, never a missed one.
 */
function serverFiles() {
  const files = new Map()
  const missing = new Set()
  const queue = [ENTRY]
  while (queue.length) {
    const path = queue.pop()
    if (files.has(key(path))) continue
    let text
    try {
      text = readFileSync(path)
    } catch {
      files.set(key(path), { path, print: 'missing' })
      continue
    }
    files.set(key(path), { path, print: createHash('sha1').update(text).digest('hex') })
    if (path.endsWith('.json')) continue
    for (const m of text.toString('utf8').matchAll(IMPORTS)) {
      const found = resolveImport(path, m[1] ?? m[2])
      if (found.missing) missing.add(key(found.missing))
      else if (!found.file.includes(`${sep}node_modules${sep}`)) queue.push(found.file)
    }
  }
  return { files, missing }
}

// ---------------------------------------------------------------- the two processes

let loaded = { files: new Map(), missing: new Set() }
let server = null
let startedAt = 0
let stopping = false
/** A restart is under way: changes seen meanwhile are looked at when it is done. */
let busy = false

function startServer() {
  loaded = serverFiles() // taken before the start: an edit made while the server loads is caught afterwards
  startedAt = Date.now()
  const child = spawn(process.execPath, ['--import', 'tsx', ENTRY], {
    cwd: ROOT,
    stdio: ['ignore', 'inherit', 'inherit'],
    // SCENECHAT_DEV marks live mode for the server: it serves the audit API (src/server/audit.ts) and the pages show the engineer's switches
    env: { ...process.env, SCENECHAT_UI_PORT: '5173', SCENECHAT_DEV: '1' }
  })
  server = child
  child.on('exit', (code, signal) => {
    if (server !== child) return // ended by a restart from here
    server = null
    if (stopping || signal === 'SIGINT' || code === CTRL_C_EXIT || code === CTRL_C_EXIT - 0x100000000) return
    const ran = Date.now() - startedAt
    const how = signal ? `signal ${signal}` : `code ${code}`
    if (ran < MIN_UPTIME_MS) {
      say(`the server stopped (${how}). It starts again when one of its files changes.`)
      record('stopped', `the server stopped by itself after ${Math.round(ran / 1000)} s (${how}); waiting for a change`)
      return
    }
    say(`the server stopped (${how}). Starting it again.`)
    record('restart', `the server stopped by itself after ${Math.round(ran / 60_000)} min (${how})`)
    setTimeout(() => {
      if (!stopping && !server && !busy) startServer()
    }, 1000)
  })
}

function stopServer() {
  const child = server
  server = null
  if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve()
  return new Promise((done) => {
    child.once('exit', done)
    child.kill()
  })
}

// ---------------------------------------------------------------- watching

/** Paths with an event not looked at yet; `everything` when the system could not say which. */
const touched = new Set()
let everything = false
let timer = null

function onEvent(_event, name) {
  if (name === null || name === undefined) everything = true
  else touched.add(join(SRC, String(name)))
  clearTimeout(timer)
  timer = setTimeout(() => void look(), SETTLE_MS)
}

/** True for a path an import was waiting for: the file itself, with any ending, or its index file. */
function wasMissing(path) {
  const k = key(path)
  for (const base of loaded.missing) if (k === base || k.startsWith(base + '.') || k.startsWith(base + sep)) return true
  return false
}

async function look() {
  if (busy || stopping) return
  const paths = everything ? [...loaded.files.values()].map((f) => f.path) : [...touched]
  const all = everything
  touched.clear()
  everything = false

  const changed = []
  const same = []
  for (const path of paths) {
    const known = loaded.files.get(key(path))
    if (known) (fingerprint(known.path) === known.print ? same : changed).push(known.path)
    else if (isFile(path) && wasMissing(path)) changed.push(path) // a file an import was waiting for
  }
  if (all && !changed.length && serverFiles().files.size !== loaded.files.size) changed.push(ENTRY)
  if (!changed.length) {
    if (same.length && !all) record('ignored', `touched, content unchanged: ${same.map(shown).join(', ')}`)
    return
  }

  const names = changed.map(shown)
  const list = names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', ')
  busy = true
  say(`change in ${list}: ${server ? 'restarting' : 'starting'} the server`)
  record('restart', `changed: ${names.join(', ')}`)
  await stopServer()
  busy = false
  if (stopping) return
  startServer()
  if (touched.size || everything) void look() // what arrived during the restart
}

// ---------------------------------------------------------------- start

// `node scripts/dev.mjs --files` lists the files whose edits restart the server, and starts nothing
if (process.argv.includes('--files')) {
  const { files, missing } = serverFiles()
  for (const name of [...files.values()].map((f) => shown(f.path)).sort()) console.log(name)
  for (const base of missing) console.log(`(no file yet for the import ${shown(base)})`)
  process.exit(0)
}

trimLog()
watch(SRC, { recursive: true }, onEvent).on('error', (e) => {
  say(`cannot watch ${shown(SRC)} (${e.message}): the server will not restart on edits`)
  record('error', `watching failed: ${e.message}`)
})
record('start', 'live mode started')
startServer()

// Vite's own script with this same Node, no shell and no npx: a boot task that runs before anyone signs
// in has no shell PATH where npx finds `vite` ("'vite' is not recognized"), and this works the same everywhere
const ui = spawn(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js')], { cwd: ROOT, stdio: 'inherit' })
function stop(code) {
  if (stopping) return
  stopping = true
  clearTimeout(timer)
  server?.kill()
  ui.kill()
  process.exit(code)
}
ui.on('exit', (code) => {
  if (code !== null && code !== 0) console.error(`[ui] exited with ${code}`)
  stop(code ?? 0)
})
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => stop(0))
if (!existsSync(ENTRY)) say(`${shown(ENTRY)} is missing`)

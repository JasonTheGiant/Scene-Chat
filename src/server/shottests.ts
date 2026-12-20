/**
 * The saved test videos of the shot library (docs/shot-library.md): what scripts/shotset.mjs made of
 * each test scene on a made-up character, kept so that a card can be looked at before and after a
 * change. They sit in the data folder under shottests/<run>/<scene>/ (test.json, video.mp4,
 * picture.png, sheet.jpg), and the owner's own verdict on one is verdict.json beside them: the
 * runner checks what a rule can check, and whether a video is good is for a person to say.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { dataDir } from './store'
import type { ShotTestView } from '../shared/types'
import { shotId } from '../shared/shots'

export const shotTestsDir = (): string => join(dataDir(), 'shottests')

const NAME = /^[A-Za-z0-9_-]+$/
/** A media path of a test: one of its three files and nothing else of its folder. */
export const SHOT_TEST_MEDIA = /^shottests\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\/(video\.mp4|picture\.png|sheet\.jpg|sheet\.png)$/

const json = (file: string): Record<string, unknown> | undefined => {
  try {
    const v: unknown = JSON.parse(readFileSync(file, 'utf8'))
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}
const folders = (dir: string): string[] => {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && NAME.test(e.name)).map((e) => e.name)
  } catch {
    return []
  }
}
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v : undefined)

/** Every saved test, newest run first. */
export function shotTests(): ShotTestView[] {
  const root = shotTestsDir()
  const out: ShotTestView[] = []
  for (const run of folders(root))
    for (const scene of folders(join(root, run))) {
      const dir = join(root, run, scene)
      const t = json(join(dir, 'test.json'))
      const card = t && shotId(t.card)
      if (!t || !card) continue
      const checks: Record<string, string> = {}
      if (t.checks && typeof t.checks === 'object') for (const [k, v] of Object.entries(t.checks)) if (typeof v === 'string') checks[k] = v
      const has = (f: string): string | undefined => (existsSync(join(dir, f)) ? `shottests/${run}/${scene}/${f}` : undefined)
      const verdict = json(join(dir, 'verdict.json'))?.verdict
      out.push({
        run,
        label: str(t.label) ?? run,
        at: typeof t.at === 'number' ? t.at : 0,
        scene,
        card,
        text: str(t.text),
        eye: str(t.eye),
        checks,
        byRule: Object.values(checks).includes('FAIL') ? 'fail' : 'pass',
        shot: str(t.shot),
        camera: str(t.camera),
        verdict: verdict === 'pass' || verdict === 'fail' ? verdict : undefined,
        video: has('video.mp4'),
        picture: has('picture.png'),
        // shotset.mjs makes the sheet with ffmpeg (a JPEG), the lab's run of the set from its own frames (a PNG)
        sheet: has('sheet.jpg') ?? has('sheet.png')
      })
    }
  return out.sort((a, b) => b.at - a.at || a.scene.localeCompare(b.scene))
}

const FILES = ['test.json', 'video.mp4', 'picture.png', 'sheet.jpg', 'sheet.png']

/**
 * Keeps one file of a test as the runner hands it over (PUT /api/upload/shottest): the runner works
 * through the server like any client, so the server is what writes its own data folder. Only the
 * four file names of a test, in a run and a scene with plain names; test.json has to name a card.
 */
export function saveShotTestFile(run: string, scene: string, name: string, body: Buffer): void {
  if (!NAME.test(run) || !NAME.test(scene) || !FILES.includes(name)) throw new Error('Not a file of a shot test.')
  if (name === 'test.json') {
    let t: unknown
    try {
      t = JSON.parse(body.toString('utf8'))
    } catch {
      throw new Error('test.json is not JSON.')
    }
    if (!t || typeof t !== 'object' || !shotId((t as { card?: unknown }).card)) throw new Error('test.json names no card.')
  }
  const dir = join(shotTestsDir(), run, scene)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, name), body)
}

/** The owner's verdict on one test video: pass, fail, or none again. Answers with the tests as they are then. */
export function judgeShotTest(run: string, scene: string, verdict: unknown): ShotTestView[] {
  if (!NAME.test(String(run)) || !NAME.test(String(scene))) throw new Error('No such test.')
  const dir = join(shotTestsDir(), run, scene)
  if (!existsSync(join(dir, 'test.json'))) throw new Error('No such test.')
  const file = join(dir, 'verdict.json')
  if (verdict === 'pass' || verdict === 'fail') writeFileSync(file, JSON.stringify({ verdict, at: Date.now() }))
  else rmSync(file, { force: true })
  return shotTests()
}

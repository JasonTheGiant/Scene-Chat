/**
 * A check of download_start's two lists (huggingface, civitai) and of what it says to a call it
 * cannot run, through callTool as the lab calls it, and of its schema: what a file of each site cannot
 * do without is required there, and a Hugging Face file has no versionId to fill.
 * The case that made it (2026-12-14): one list, files, whose entries required only an id; a model sent
 * {"files": [{"id": ..., "repo": ..., "versionId": 0}]} with no path and no dest, twelve times over
 * two turns. Each refusal here has to name what is missing or wrong, what the file came with, say
 * nothing was started, and show a whole call. Only refusals go through callTool (they come before
 * anything is asked of a site); the calls that are right are read by downloads.wantedOf, so nothing is
 * downloaded.
 * Run: SCENECHAT_DATA=<an empty scratch folder> node --import tsx scripts/downloadstarttest.ts
 */
import { existsSync, mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

if (!process.env.SCENECHAT_DATA || !/scratchpad/i.test(process.env.SCENECHAT_DATA)) throw new Error('Run this on a scratch data folder (SCENECHAT_DATA under a scratchpad path).')
if (existsSync(process.env.SCENECHAT_DATA) && readdirSync(process.env.SCENECHAT_DATA).length) throw new Error('SCENECHAT_DATA has to be an empty folder.')
mkdirSync(process.env.SCENECHAT_DATA, { recursive: true })

let failed = 0
let passed = 0
const check = (what: string, ok: boolean, detail?: unknown): void => {
  if (!ok) failed++
  else passed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok || detail === undefined ? '' : `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 2400)}`}`)
}

async function main(): Promise<void> {
  const { callTool, toolSpecs } = await import('../src/lab/tools')
  const downloads = await import('../src/lab/downloads')
  const { loadConfig } = await import('../src/lab/config')
  type Run = import('../src/lab/tools').Run
  const run = { id: 'test-run', dir: join(process.env.SCENECHAT_DATA!, 'lab-run'), config: await loadConfig(), model: 'test', signal: new AbortController().signal, images: new Map(), renders: 0, background: true } as unknown as Run

  const call = async (args: unknown): Promise<string> => {
    const r = (await callTool('download_start', JSON.stringify(args), run)) as { error?: string }
    return r && typeof r === 'object' && typeof r.error === 'string' ? r.error : `not refused: ${JSON.stringify(r).slice(0, 300)}`
  }
  const says = (text: string, ...parts: (string | RegExp)[]): boolean => parts.every((p) => (typeof p === 'string' ? text.includes(p) : p.test(text)))
  const common = (text: string): boolean => says(text, 'Nothing was started', 'refused the same way', '"huggingface": [{"id": "unet"', '"path": "<folder>/<file>.safetensors"', '"civitai": [{"id": "lora", "versionId": 123456}]')

  // ---- 1. the schema
  type Schema = { properties: Record<string, { items: { required: string[]; properties: Record<string, { enum?: string[] }> } }>; required: string[] }
  const schema = toolSpecs.find((t) => t.function.name === 'download_start')!.function.parameters as unknown as Schema
  const hfItem = schema.properties.huggingface?.items
  const cvItem = schema.properties.civitai?.items
  check('the schema has the two lists and no files', !!hfItem && !!cvItem && !('files' in schema.properties), Object.keys(schema.properties))
  check('a Hugging Face file requires id, repo, path and dest, and has no versionId', JSON.stringify(hfItem?.required) === '["id","repo","path","dest"]' && !('versionId' in (hfItem?.properties ?? {})), hfItem)
  check('its dest is one of the folders', Array.isArray(hfItem?.properties.dest?.enum) && hfItem!.properties.dest.enum!.includes('diffusion_models'))
  check('a Civitai file requires id and versionId, and has no repo or path', JSON.stringify(cvItem?.required) === '["id","versionId"]' && !('repo' in (cvItem?.properties ?? {})) && !('path' in (cvItem?.properties ?? {})), cvItem)

  // ---- 2. the calls of 2026-12-14, as they arrived
  const seen = await call({ files: [{ id: 'ovi-model', repo: 'Kijai/WanVideo_comfy_fp8_scaled', versionId: 0 }] })
  check('the old call is refused, naming the two lists and what it came with', says(seen, 'takes no files list any more', 'huggingface, each with id, repo, path and dest', 'civitai, each with id and versionId', 'came with files') && common(seen), seen)
  check('the same call gets the same answer (the loop net still counts it)', (await call({ files: [{ id: 'ovi-model', repo: 'Kijai/WanVideo_comfy_fp8_scaled', versionId: 0 }] })) === seen)
  const sameInNew = await call({ huggingface: [{ id: 'ovi-model', repo: 'Kijai/WanVideo_comfy_fp8_scaled', versionId: 0 }] })
  check('that file in the new list is told path and dest did not arrive and versionId has no place', says(sameInNew, '"ovi-model" (huggingface 1) came with id, repo, versionId', 'path did not arrive', 'dest did not arrive', 'versionId has no place here') && common(sameInNew), sameInNew)

  // ---- 3. other shapes a model may send
  const noDest = await call({ huggingface: [{ id: 'vae', repo: 'a/b', path: 'vae/x.safetensors' }] })
  check('a Hugging Face file without dest names dest alone', says(noDest, 'dest did not arrive') && !says(noDest, 'path did not arrive') && !says(noDest, 'repo did not arrive'), noDest)
  const badDest = await call({ huggingface: [{ id: 'vae', repo: 'a/b', path: 'vae/x.safetensors', dest: 'models' }] })
  check('a dest that is no folder is named with the folders there are', says(badDest, 'dest "models" is no folder', 'diffusion_models'), badDest)
  const noRepo = await call({ huggingface: [{ id: 'x', path: 'p.safetensors', dest: 'vae' }] })
  check('a Hugging Face file without repo names repo', says(noRepo, 'repo did not arrive'), noRepo)
  const noId = await call({ huggingface: [{ repo: 'a/b', path: 'p.safetensors', dest: 'vae' }] })
  check('a file without id is named by its place and told id did not arrive', says(noId, 'huggingface 1 came with repo, path, dest', 'id did not arrive'), noId)
  const zero = await call({ civitai: [{ id: 'x', versionId: 0 }] })
  check('a Civitai versionId of 0 is no version', says(zero, '"x" (civitai 1)', 'versionId 0 is not a Civitai version'), zero)
  const noVersion = await call({ civitai: [{ id: 'x', file: 'f.safetensors' }] })
  check('a Civitai file without versionId names it', says(noVersion, 'versionId did not arrive'), noVersion)
  const hfInCivitai = await call({ civitai: [{ id: 'x', repo: 'a/b', path: 'p.safetensors' }] })
  check('a Hugging Face file in the civitai list is pointed to the other list', says(hfInCivitai, 'versionId did not arrive', 'goes in the huggingface list'), hfInCivitai)
  const several = await call({ huggingface: [{ id: 'good', repo: 'a/b', path: 'p.safetensors', dest: 'vae' }, { id: 'bad-1', repo: 'a/b' }], civitai: [{ id: 'bad-2' }] })
  check('every problem of every file of both lists is named in one refusal', says(several, 'The problems', '"bad-1" (huggingface 2)', '"bad-2" (civitai 1)') && !says(several, '"good"'), several)
  const twice = await call({ huggingface: [{ id: 'same', repo: 'a/b', path: 'p.safetensors', dest: 'vae' }], civitai: [{ id: 'same', versionId: 5 }] })
  check('one id on two files is refused', says(twice, 'the id "same" is given to two files'), twice)
  const empty = await call({ huggingface: [], civitai: [] })
  check('empty lists are refused in words', says(empty, 'no file arrived', 'came with huggingface, civitai', 'its lists are empty') && common(empty), empty)
  const none = await call({})
  check('no arguments at all is refused in words', says(none, 'no file arrived', 'came with nothing'), none)
  const notList = await call({ huggingface: { id: 'x', repo: 'a/b', path: 'p.safetensors', dest: 'vae' } })
  check('a list given as an object is named as not a list', says(notList, 'huggingface is not a list'), notList)

  // ---- 4. what is right is read as before
  const wanted = downloads.wantedOf({
    huggingface: [
      { id: 'unet', repo: 'a/b', path: 'x/unet.safetensors', dest: 'diffusion_models', needs: ['vae', 'lora'] },
      { id: 'vae', repo: 'a/b', path: 'vae.safetensors', dest: 'vae', versionId: null }
    ],
    civitai: [
      { id: 'lora', versionId: 2941884, file: 'f.safetensors', needs: ['unet'] },
      { id: 'lora-2', versionId: '777', dest: 'loras' }
    ]
  })
  check(
    'a right call is read as before (Hugging Face with needs across the lists, a null versionId ignored, Civitai with a file, a version as text)',
    JSON.stringify(wanted) ===
      JSON.stringify([
        { label: 'unet', needs: ['vae', 'lora'], spec: { site: 'huggingface', repo: 'a/b', path: 'x/unet.safetensors', dest: 'diffusion_models' } },
        { label: 'vae', spec: { site: 'huggingface', repo: 'a/b', path: 'vae.safetensors', dest: 'vae' } },
        { label: 'lora', needs: ['unet'], spec: { site: 'civitai', versionId: 2941884, file: 'f.safetensors' } },
        { label: 'lora-2', spec: { site: 'civitai', versionId: 777, dest: 'loras' } }
      ]),
    wanted
  )
  check('one list alone is enough', downloads.wantedOf({ civitai: [{ id: 'c', versionId: 9 }] }).length === 1 && downloads.wantedOf({ huggingface: [{ id: 'h', repo: 'a/b', path: 'p.safetensors', dest: 'vae' }] }).length === 1)

  console.log(`\n${passed} passed, ${failed} failed`)
  process.exit(failed ? 1 : 0)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

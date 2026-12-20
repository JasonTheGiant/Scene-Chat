/**
 * Rule isolation's migration (src/server/isolationmigrate.ts), run by hand on a scratch data folder:
 * a dry run by default, counts only; --apply writes. The server runs it once at its own start.
 * Run: SCENECHAT_DATA=<the data folder> npx tsx scripts/isolationmigrate.ts [--apply]
 */
import { migrate } from '../src/server/isolationmigrate'

export { migrate, type MigrationReport } from '../src/server/isolationmigrate'

const isMain = /isolationmigrate\.ts$/.test(process.argv[1] ?? '')
if (isMain) {
  const apply = process.argv.includes('--apply')
  if (!process.env.SCENECHAT_DATA) {
    console.error('Name the data folder: SCENECHAT_DATA=<folder> npx tsx scripts/isolationmigrate.ts [--apply]')
    process.exit(1)
  }
  migrate({ apply })
    .then((r) => {
      // counts only: never a text, a pack's id or a model's name
      console.log(
        JSON.stringify(
          { apply: r.apply, packs: r.packs, packsToMake: r.packsToMake, texts: r.texts, byBlock: r.byBlock, rulesetParts: r.rulesetParts, note: r.apply ? 'Written.' : 'A dry run: nothing was written. --apply writes.' },
          null,
          1
        )
      )
      process.exit(0)
    })
    .catch((e) => {
      console.error(e instanceof Error ? e.message : e)
      process.exit(1)
    })
}

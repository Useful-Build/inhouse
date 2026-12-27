// Lays the fix PRs' JS/TS files out as real trees (before/ and after/), so a linter can read them.
import { readFileSync, mkdirSync, copyFileSync, linkSync } from 'node:fs'
import { dirname, join } from 'node:path'
const S = process.argv[2]
const changes = JSON.parse(readFileSync(join(S, 'corpus/changes.json'), 'utf8'))
let n = 0
for (const c of changes) for (const f of c.files) {
  if (!/^app\/.*\.(?:tsx?|mjs|mts|cjs|js)$/.test(f.path) || /\.d\.ts$|\/vendor\//.test(f.path)) continue
  if (/^0+$/.test(f.before) || /^0+$/.test(f.after)) continue // a new or removed file can't show a hit going quiet
  for (const [side, oid] of [['b', f.before], ['a', f.after]]) {
    const to = join(S, 'trees', side, String(c.pr), f.path.slice(4))
    mkdirSync(dirname(to), { recursive: true })
    try { linkSync(join(S, 'corpus/blobs', oid), to); n++ } catch (e) { if (e.code !== 'EEXIST' && e.code !== 'ENOENT') throw e }
  }
}
console.log('files laid out', n)

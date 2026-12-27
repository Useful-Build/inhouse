// every PR's changed files, before and after: which rules went quiet (a bug fixed) and which would have stopped the PR
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
const S = process.argv[4]
const { trapsIn } = await import(join(process.argv[2], 'scripts/check-known-traps.mjs'))
const [k, n] = (process.argv[3] ?? '0/1').split('/').map(Number)
for (const set of ['corpus', 'all']) {
  const changes = JSON.parse(readFileSync(join(S, set, 'changes.json'), 'utf8')).filter((_, i) => i % n === k)
  const cache = new Map(); let failed = 0
  const count = (rel, oid) => { const key = rel + oid; if (!cache.has(key)) { const c = {}; try { const src = /^0+$/.test(oid) ? '' : readFileSync(join(S, set, 'blobs', oid), 'utf8'); for (const [r] of trapsIn(rel, src)) c[r] = (c[r] ?? 0) + 1 } catch { failed++ } cache.set(key, c) } return cache.get(key) }
  const quiet = {}, stopped = {}
  for (const c of changes) for (const f of c.files) {
    const rel = f.path.startsWith('app/') ? f.path.slice(4) : '../' + f.path
    if (!/\.(tsx?|mjs|ya?ml)$/.test(rel)) continue
    const b = count(rel, f.before), a = count(rel, f.after)
    for (const r of new Set([...Object.keys(a), ...Object.keys(b)])) { const d = (a[r] ?? 0) - (b[r] ?? 0); if (d < 0) (quiet[r] ??= []).push(`${c.pr}:${rel}`); if (d > 0) (stopped[r] ??= []).push(`${c.pr}:${rel}`) }
  }
  console.log(JSON.stringify({ set, prs: changes.length, failed, quiet, stopped }))
}

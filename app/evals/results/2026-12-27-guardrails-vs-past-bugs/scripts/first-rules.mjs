// Runs each hand-written guardrail on every fix PR's files as they were before and after the fix.
// A rule "fires on the bug" when a file has more hits before the fix than after it.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const S = process.argv[2]; const DIR = process.argv[3]; const SH = Number(process.argv[4]), OF = Number(process.argv[5])
const W = await import(join(S, 'first-rules/check-workers-safety.mjs'))
const T = await import(join(S, 'first-rules/check-test-hygiene.mjs'))
const Q = await import(join(S, 'first-rules/check-sql-safety.mjs'))
const X = await import(join(S, 'first-rules/check-security-rules.mjs'))
const U = await import(join(S, 'first-rules/check-ui-hygiene.mjs'))
const HELPER = /(?:^|\/)test-(?:support|kit|oracle|fixtures|controls|fakes|issuer)\.ts$/
const isTest = p => /\.test\.|\.spec\.|\.d\.ts$/.test(p)
const skipDirs = (p, ds) => p.split('/').slice(0, -1).some(d => ds.includes(d))
const src = (p, re = /\.(?:tsx?|mjs)$/) => re.test(p) && !isTest(p) && !HELPER.test(p) && !skipDirs(p, ['testing', 'fixtures', 'node_modules', 'dist'])
const inDirs = (p, ds) => ds.some(d => p.startsWith(d + '/'))
const CHECKS = [
  ['PR2 workers', p => src(p) && inDirs(p, ['server', 'hub', 'worker', 'test/upstreams', 'runner/src', 'scripts']), W.checkFile],
  ['PR3 tests', p => /\.(?:tsx?|mjs)$/.test(p) && !p.endsWith('.d.ts') && inDirs(p, ['shared', 'server', 'hub', 'src', 'runner', 'evals', 'ops', 'scripts', 'build-support', 'e2e', 'test']), T.checkFile],
  ['PR4 sql', p => src(p, /\.tsx?$/) && inDirs(p, ['server', 'ops/export']), Q.checkTsFile],
  ['PR4 sql', p => /^server\/migrations\/.*\.sql$/.test(p), Q.checkSqlMigration],
  ['PR5 security', p => src(p) && inDirs(p, ['shared', 'server', 'hub', 'src', 'runner/src']), X.checkFile],
  ['PR8 ui', p => src(p, /\.tsx?$/) && inDirs(p, ['src', 'server']), U.checkFile],
  ['PR8 ui', p => p === 'src/index.css', (_, css) => U.checkIndexCss(css)],
]
const changes = JSON.parse(readFileSync(join(S, DIR + '/changes.json'), 'utf8'))
const blob = o => /^0+$/.test(o) ? null : (() => { try { return readFileSync(join(S, DIR + '/blobs', o), 'utf8') } catch { return null } })()
const cache = new Map()
let parseFail = 0
const run = (i, rel, oid) => {
  const k = `${i}|${rel}|${oid}`
  if (cache.has(k)) return cache.get(k)
  const text = blob(oid)
  let hits = []
  if (text !== null) try { hits = CHECKS[i][2](rel, text) } catch { parseFail++ }
  cache.set(k, hits); return hits
}
const out = []
for (const c of changes) for (const f of c.files) {
  if (!f.path.startsWith('app/')) continue
  const rel = f.path.slice(4)
  if ([...rel].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) >>> 0, 7) % OF !== SH) continue
  CHECKS.forEach(([name, ok], i) => {
    if (!ok(rel)) return
    const b = run(i, rel, f.before), a = run(i, rel, f.after)
    const n = {}
    for (const h of b) (n[h.rule] ??= { b: [], a: [] }).b.push(h)
    for (const h of a) (n[h.rule] ??= { b: [], a: [] }).a.push(h)
    for (const [rule, v] of Object.entries(n)) if (v.b.length !== v.a.length) out.push({ pr: c.pr, base: c.base, file: rel, check: name, rule, before: v.b.length, after: v.a.length, lines: v.b.map(h => h.line), detail: v.b.map(h => h.detail).slice(0, 4), wasNew: /^0+$/.test(f.before), gone: /^0+$/.test(f.after) })
  })
}
writeFileSync(join(S, DIR + '/first-rules-' + SH + '.json'), JSON.stringify(out, null, 1))
const sum = {}
for (const h of out) {
  const s = sum[`${h.check} | ${h.rule}`] ??= { fixedBy: new Set(), addedBy: new Set() }
  if (h.after < h.before && !h.gone) s.fixedBy.add(h.pr)
  if (h.after > h.before) s.addedBy.add(h.pr)
}
console.log('parse failures', parseFail)
for (const [k, v] of Object.entries(sum).sort((a, b) => b[1].fixedBy.size - a[1].fixedBy.size)) console.log(String(v.fixedBy.size).padStart(4), 'PRs had a hit go away;', String(v.addedBy.size).padStart(4), 'fix PRs ADDED a hit |', k, '|', [...v.fixedBy].slice(0, 14).join(','))
const all = new Set(out.filter(h => h.after < h.before && !h.gone).map(h => h.pr))
console.log('distinct fix PRs where any of the rules went quiet:', all.size, 'of', changes.length)

import { readFileSync, writeFileSync } from 'node:fs'
const S = process.argv[2]
const load = f => JSON.parse(readFileSync(`${S}/corpus/${f}`, 'utf8')).diagnostics
const isTest = p => /\.test\.|\.spec\.|(?:^|\/)(?:e2e|testing|fixtures|test)\//.test(p)
const tally = list => { const m = new Map(); for (const d of list) { const [, pr, ...rest] = d.filename.split('/'); const path = rest.join('/'); const k = `${d.code}\t${pr}\t${path}`; const v = m.get(k) ?? { n: 0, msg: d.message, lines: [] }; v.n++; v.lines.push(d.labels?.[0]?.span?.line); m.set(k, v) } return m }
const b = tally(load('ox-b.json')), a = tally(load('ox-a.json'))
const main = {}; for (const d of load('ox-main.json')) { const t = isTest(d.filename) ? 't' : 's'; (main[d.code] ??= { s: 0, t: 0 })[t]++ }
const R = {}
for (const k of new Set([...b.keys(), ...a.keys()])) {
  const [code, pr, path] = k.split('\t'); const x = b.get(k)?.n ?? 0, y = a.get(k)?.n ?? 0
  if (x === y) continue
  const r = R[code] ??= { down: new Set(), up: new Set(), downSrc: new Set(), ex: [] }
  if (x > y) { r.down.add(pr); if (!isTest(path)) { r.downSrc.add(pr); r.ex.push([pr, path, x, y, b.get(k).lines.slice(0, 5)]) } } else r.up.add(pr)
}
writeFileSync(`${S}/corpus/ox-score.json`, JSON.stringify(Object.fromEntries(Object.entries(R).map(([k, v]) => [k, { down: [...v.down], up: [...v.up], downSrc: [...v.downSrc], ex: v.ex, main: main[k] ?? { s: 0, t: 0 } }]))))
const rows = Object.entries(R).map(([k, v]) => [k, v.down.size, v.downSrc.size, v.up.size, main[k]?.s ?? 0, main[k]?.t ?? 0])
rows.sort((p, q) => q[2] - p[2])
console.log('rule | fix PRs quiet | in app code | fix PRs that added | on main src/test')
for (const r of rows.filter(r => r[2] >= 1 && r[2] >= r[3] * 0.45).slice(0, 110)) console.log(r.join(' | '))

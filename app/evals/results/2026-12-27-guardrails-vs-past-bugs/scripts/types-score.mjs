import { readFileSync, writeFileSync } from 'node:fs'
const S = process.argv[2], show = process.argv[3]
const rows = [0, 1, 2].flatMap(i => readFileSync(`${S}/corpus/types-${i}.jsonl`, 'utf8').trim().split('\n').map(l => JSON.parse(l)))
const prs = new Map(JSON.parse(readFileSync(`${S}/corpus/prs.json`, 'utf8')).map(p => [p.number, p.title]))
const R = {}; let err = 0
const key = d => `${d.code}\t${d.file}\t${d.msg}`
for (const r of rows) {
  if (!Array.isArray(r.b) || !Array.isArray(r.a)) { err++; continue }
  const bag = l => { const m = new Map(); for (const d of l) m.set(key(d), [...(m.get(key(d)) ?? []), d]); return m }
  const b = bag(r.b), a = bag(r.a)
  const by = {}
  for (const [k, l] of b) { const y = a.get(k)?.length ?? 0; if (l.length > y) (by[l[0].code] ??= { d: [], u: 0 }).d.push(...l.slice(0, l.length - y)) }
  for (const [k, l] of a) { const x = b.get(k)?.length ?? 0; if (l.length > x) (by[l[0].code] ??= { d: [], u: 0 }).u += l.length - x }
  for (const [code, v] of Object.entries(by)) {
    const s = R[code] ??= { quiet: [], added: new Set() }
    if (v.d.length > v.u) s.quiet.push({ pr: r.pr, hits: v.d }) // fewer after the fix
    if (v.u > v.d.length) s.added.add(r.pr)
  }
}
console.log('PRs', rows.length, 'unreadable', err)
for (const [code, v] of Object.entries(R).sort((p, q) => q[1].quiet.length - p[1].quiet.length)) console.log(`${String(v.quiet.length).padStart(4)} quiet, ${String(v.added.size).padStart(4)} added  ${code}`)
writeFileSync(`${S}/corpus/types-score.json`, JSON.stringify(Object.fromEntries(Object.entries(R).map(([k, v]) => [k, { quiet: v.quiet, added: [...v.added] }]))))

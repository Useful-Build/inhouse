import { readFileSync } from 'node:fs'
const S = process.argv[2]
const hits = [0, 1, 2, 3].flatMap(i => JSON.parse(readFileSync(`${S}/all/first-rules-${i}.json`, 'utf8')))
const prs = new Map(JSON.parse(readFileSync(`${S}/corpus/prs.json`, 'utf8')).map(p => [p.number, p]))
const CITED = { 'unconsumed-body': [2416], 'rpc-bind': [828], 'stream-concat-search': [2143], 'mutable-module-state': [880, 776, 649, 460, 383, 1594], 'double-clock-read': [886, 885], 'fetch-no-signal': [2269, 1849],
  'hook-in-property': [2850], 'unseeded-random': [994], 'float-layout-equality': [2012, 2093, 1759], 'non-retrying-visibility': [188], 'wall-clock-extra': [1716, 1655], 'proxy-unbound-method': [957],
  'order-by-no-tiebreaker': [2774], 'trigger-clobbers-restore': [938], 'export-denylist': [2397, 2197, 2422, 2880],
  'redos-regex': [1455, 1474, 377, 382], 'zod-record-refine': [903], 'csp-blob-url': [2063], 'raw-secret-marker-regex': [2725], 'substring-host-check': [382], 'hardcoded-pack-display-name': [2419, 1428],
  'tailwind-source-none': [2853], 'bare-outline-none': [2452], 'raw-z-index': [2330, 2063], 'unmanaged-storage': [1878, 2402, 2133], 'store-getstate-in-create': [2849], 'unawaited-import-in-constructor': [1650, 1658], 'server-intl-missing-timezone': [1169] }
for (const [rule, cited] of Object.entries(CITED)) {
  const h = hits.filter(x => x.rule === rule)
  const down = h.filter(x => x.after < x.before && !x.gone)
  const up = h.filter(x => x.after > x.before)
  const fired = cited.filter(n => down.some(d => d.pr === n))
  console.log(`${rule}: cited ${cited.length}, fired on cited: ${fired.length ? fired.join(',') : 'NONE'} | went quiet in ${new Set(down.map(d => d.pr)).size} PRs | added in ${new Set(up.map(d => d.pr)).size}`)
  for (const d of down.slice(0, 7)) console.log(`     #${d.pr} ${d.file} ${d.before}->${d.after} :: ${(d.detail[0] ?? '').slice(0, 90)} :: ${(prs.get(d.pr)?.title ?? '').slice(0, 80)}`)
}

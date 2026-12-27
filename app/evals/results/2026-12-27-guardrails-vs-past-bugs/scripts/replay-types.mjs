// Replays type-aware lint rules and stricter compiler flags on the tree before and after each fix PR, for the files
// that PR changed. Keeps one scratch tree and writes only the blobs that differ between two commits, so it stays light.
// Usage: node replay-types.mjs <repo> <scratch> <slot> <from> <to>
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, appendFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
const [, , repo, S, slot, from, to] = process.argv
const root = join(S, 'wt', slot)
mkdirSync(join(root, 'app'), { recursive: true })
for (const d of ['app', 'app/hub', 'app/runner']) {
  mkdirSync(join(root, d), { recursive: true })
  if (existsSync(join(repo, d, 'node_modules')) && !existsSync(join(root, d, 'node_modules'))) symlinkSync(join(repo, d, 'node_modules'), join(root, d, 'node_modules'))
}
const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', maxBuffer: 1 << 28 })
const cat = spawn('git', ['-C', repo, 'cat-file', '--batch'], { stdio: ['pipe', 'pipe', 'ignore'] })
let pend = Buffer.alloc(0), wake = null
cat.stdout.on('data', d => { pend = pend.length ? Buffer.concat([pend, d]) : d; wake?.() })
const more = () => new Promise(r => { wake = () => { wake = null; r() } })
async function blob(oid) {
  cat.stdin.write(oid + '\n')
  for (;;) {
    const nl = pend.indexOf(10)
    if (nl >= 0) {
      const [, type, size] = pend.subarray(0, nl).toString().split(' ')
      if (type === 'missing') { pend = pend.subarray(nl + 1); return null }
      const end = nl + 1 + Number(size)
      if (pend.length >= end + 1) { const out = Buffer.from(pend.subarray(nl + 1, end)); pend = pend.subarray(end + 1); return out }
    }
    await more()
  }
}
const CODE = /^app\/(?:src|server|shared|worker|hub|runner|ops|build-support|test|evals|connector-kit)\/.*\.(?:tsx?|mts|json|css)$|^app\/[^/]+\.(?:tsx?|json)$|^app\/(?:hub|runner)\/[^/]+\.(?:ts|json)$/
const NOT = /node_modules|\/results\/|package-lock\.json/
const have = new Map()
async function checkout(sha) {
  const want = new Map()
  for (const l of git('ls-tree', '-r', sha, '--', 'app').split('\n')) {
    const m = /^\d+ blob ([0-9a-f]+)\t(.+)$/.exec(l)
    if (m && CODE.test(m[2]) && !NOT.test(m[2])) want.set(m[2], m[1])
  }
  for (const p of have.keys()) if (!want.has(p)) { rmSync(join(root, p), { force: true }); have.delete(p) }
  for (const [p, oid] of want) {
    if (have.get(p) === oid) continue
    let b = await blob(oid)
    if (b === null) continue
    if (/tsconfig[^/]*\.json$/.test(p)) b = Buffer.from(b.toString().replace(/"strict": true,/, '"strict": true, "noUncheckedIndexedAccess": true, "exactOptionalPropertyTypes": true, "noImplicitReturns": true,'))
    mkdirSync(dirname(join(root, p)), { recursive: true }); writeFileSync(join(root, p), b); have.set(p, oid)
  }
}
const OX = join(S, 'tsgolint/node_modules/.bin/oxlint')
function lint(files) {
  const r = spawnSync(OX, ['-c', join(S, 'tsgolint/ta.json'), '--disable-nested-config', '--type-aware', '--type-check', '--threads=3', '--format', 'json', ...files], { cwd: join(root, 'app'), encoding: 'utf8', maxBuffer: 1 << 28, env: { PATH: process.env.PATH, HOME: process.env.HOME, OXLINT_TSGOLINT_PATH: join(S, 'tsgolint/node_modules/.bin/tsgolint') } })
  try { return JSON.parse(r.stdout).diagnostics.map(d => ({ code: d.code, file: d.filename, line: d.labels?.[0]?.span?.line ?? 0, msg: d.message.slice(0, 160) })) } catch { return { error: (r.stderr || r.stdout || '').slice(0, 300) } }
}
const isSrc = f => /^app\/(?:src|server|shared|hub|worker|runner\/src|ops)\/.*\.tsx?$/.test(f.path) && !/\.test\.|\.spec\.|\/testing\/|\.d\.ts$/.test(f.path) && !/^0+$/.test(f.before) && !/^0+$/.test(f.after)
const list = JSON.parse(readFileSync(join(S, 'corpus/changes.json'), 'utf8')).filter(c => c.files.some(isSrc)).sort((a, b) => a.pr - b.pr).slice(Number(from), Number(to))
const outFile = join(S, 'corpus', `types-${slot}.jsonl`)
const t0 = Date.now()
for (const c of list) {
  const files = c.files.filter(isSrc).map(f => f.path.slice(4)).slice(0, 80)
  await checkout(`${c.sha}^1`); const b = lint(files)
  await checkout(c.sha); const a = lint(files)
  appendFileSync(outFile, JSON.stringify({ pr: c.pr, files: files.length, b, a }) + '\n')
}
cat.stdin.end()
console.log(`slot ${slot}: ${list.length} PRs in ${Math.round((Date.now() - t0) / 1000)} s`)

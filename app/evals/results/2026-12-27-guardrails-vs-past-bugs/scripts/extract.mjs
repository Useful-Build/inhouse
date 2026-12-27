// Reads the fix PR list and writes, for each one, the changed files before and after the fix.
// Read only on the repo: it runs `diff-tree` and `cat-file --batch`.
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync, createWriteStream } from 'node:fs'
import { dirname, join } from 'node:path'
const [, , repo, tsv, out] = process.argv
const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', maxBuffer: 1 << 28 })
const rows = readFileSync(tsv, 'utf8').trim().split('\n').map(l => l.split('\t'))
const KEEP = /\.(?:tsx?|mjs|mts|cjs|js|sql|css|jsonc?|ya?ml|html|sh)$|Dockerfile/
const SKIP = /(?:^|\/)(?:package-lock\.json|worker-configuration\.d\.ts)$|\/results\/|\.snap$|sample-data\/.*\.json$|\/fixtures\/.*\.json$/
const changes = []
let bad = 0
for (const [pr, sha, base] of rows) {
  if (!sha) { bad++; continue }
  let raw
  try { raw = git('diff-tree', '-r', '-z', '--raw', '--no-renames', `${sha}^1`, sha) } catch { bad++; continue }
  const parts = raw.split('\0').filter(Boolean)
  const files = []
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [, , before, after, status] = parts[i].slice(1).split(' ').length === 5 ? parts[i].slice(1).split(' ') : []
    const path = parts[i + 1]
    files.push({ path, status, before, after })
  }
  changes.push({ pr: Number(pr), sha, base, files })
}
writeFileSync(join(out, 'changes.json'), JSON.stringify(changes))
// Blobs, once each.
const want = new Set()
for (const c of changes) for (const f of c.files) if (KEEP.test(f.path) && !SKIP.test(f.path)) { if (!/^0+$/.test(f.before)) want.add(f.before); if (!/^0+$/.test(f.after)) want.add(f.after) }
mkdirSync(join(out, 'blobs'), { recursive: true })
const p = spawn('git', ['-C', repo, 'cat-file', '--batch'], { stdio: ['pipe', 'pipe', 'inherit'] })
let buf = Buffer.alloc(0), n = 0
const chunks = []
p.stdout.on('data', d => chunks.push(d))
p.stdin.on('error', () => {})
p.stdin.end([...want].join('\n') + '\n')
await new Promise(r => p.on('close', r))
buf = Buffer.concat(chunks)
let at = 0
while (at < buf.length) {
  const nl = buf.indexOf(10, at)
  const [oid, type, size] = buf.subarray(at, nl).toString().split(' ')
  if (type === 'missing') { at = nl + 1; continue }
  const len = Number(size)
  writeFileSync(join(out, 'blobs', oid), buf.subarray(nl + 1, nl + 1 + len)); n++
  at = nl + 1 + len + 1
}
console.log({ prs: changes.length, bad, files: changes.reduce((a, c) => a + c.files.length, 0), blobs: n, mb: Math.round(buf.length / 1e6) })

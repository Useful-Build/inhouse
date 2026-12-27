// Each trap's own bug, as it was in this repo, has to be caught; its fix, and good code that looks like it, has to pass.
import { describe, expect, test } from 'vitest'
import { problemsIn, RULES, trapsIn } from './check-known-traps.mjs'

const step = body => `jobs:\n  size:\n    steps:\n      - name: Count\n        run: |\n${body.map(l => `          ${l}\n`).join('')}      - run: echo done\n`

/** By rule: the file it was in, the code that broke, and code that has to pass (its fix first). */
const BUGS = {
  'remote-bind': ['server/egress/script-proposals.ts',
    ['const rpc = { admitAction: d.rpc.admitAction.bind(d.rpc) }'],
    ['const rpc = { admitAction: (...a) => d.rpc.admitAction(...a) }', "db.prepare('SELECT 1').bind(id)", 'const own = this.read.bind(this)']],
  'fetch-without-end': ['scripts/ci-proof.mjs',
    ['const res = await fetch(`${ISSUER}/.well-known/jwks`)', "await fetch('https://api.example.test', { method: 'POST' })"],
    ['const res = await fetch(`${ISSUER}/.well-known/jwks`, { signal: AbortSignal.timeout(FETCH_MS) })', 'await fetch(request)', 'await fetch(url, { ...init, method })']],
  'clock-read-twice': ['src/agent/http/client.ts',
    ['const at = { iso: new Date(this.now()).toISOString(), ms: this.now() }'],
    ['const at = instantOf(this.now())', 'const clock = { now: () => Date.now(), later: () => Date.now() + 1 }']],
  'promise-kept-by-module': ['hub/signin/signin.ts',
    ['let testLogFlushChain: Promise<void> = Promise.resolve()', 'let chain = Promise.resolve()', 'export let ready: Promise<string> | null = null'],
    ['export async function flush(): Promise<void> { let sent: Promise<void> = send(); await sent }', 'let cached: { key: string } | undefined']],
  'proxy-returns-bare-method': ['server/api/ceiling.test.ts',
    ["const d = new Proxy(db, { get(target, key) { if (key !== 'batch') return Reflect.get(target, key, target) as unknown; return batch } })",
      'const d = new Proxy(db, { get: (t, k) => (failing ? Reflect.get(broken, k) : Reflect.get(t, k)) })'],
    ["const d = new Proxy(db, { get(target, key) { const v = Reflect.get(target, key, target) as unknown; return typeof v === 'function' ? v.bind(target) : v } })",
      'const d = new Proxy(db, { get: (_t, k) => (failing ? Reflect.get(broken, k) : real(k)) })']],
  'body-left-unread': ['server/egress/store.ts',
    ['const texts = run.map(async p => { const o = await d.bucket.get(p.key); return o !== null && o.etag === p.etag ? o.text() : null })'],
    ['const texts = run.map(async p => { const o = await d.bucket.get(p.key); if (o === null) return null; if (o.etag !== p.etag) { await o.body.cancel(); return null } return o.text() })',
      'const read = async () => { const o = await bucket.get(key); const raw = await o.text(); return { raw, etag: o.etag } }']],
  'blob-picture': ['src/screens/library/RenderedFace.tsx',
    ['const face = { src: URL.createObjectURL(png), pages }'],
    ["const face = { src: canvas.toDataURL('image/png'), pages }"]],
  'run-timer-races-start': ['runner/test/run/lifecycle.test.ts',
    ["await startTestRoot(spawnFixture('fake-session.ts'), { stopGraceMs: 2000, runTimeoutMs: 300 })"],
    ["await startTestRoot(spawnFixture('fake-session.ts'), { stopGraceMs: 2000, runTimeoutMs: held.runTimeoutMs, timers: held.timers })", 'await startTestRoot(spawn, { runTimeoutMs: 120_000 })']],
  'secrets-handed-to-child': ['scripts/sandbox/seed-remote.mjs',
    ["import { spawnSync } from 'node:child_process'\nconst r = spawnSync(cmd, [...pre, ...args], { cwd: appDir, stdio: ['ignore', 'pipe', 'inherit'] })"],
    ["import { spawnSync } from 'node:child_process'\nconst r = spawnSync(cmd, [...pre, ...args], { cwd: appDir, stdio: ['ignore', 'pipe', 'inherit'], env: wranglerEnv(process.env) })"]],
  'commits-cut-at-250': ['scripts/gate/run.mjs',
    ['const commitShas = getAll(`repos/${repo}/pulls/${pr}/commits?per_page=100`).map(c => c.sha)'],
    ["const status = (from, to) => ghText([`repos/${repo}/compare/${from}...${to}?per_page=1`, '--jq', '.status'])", 'gh([`repos/${repo}/commits?sha=main`])']],
  'exit-code-lost': ['../.github/workflows/size-report.yml',
    [step(['set -uo pipefail', 'npx knip > "$RUNNER_TEMP/knip.json"', 'code=$?'])],
    [step(['code=0', 'npx knip > "$RUNNER_TEMP/knip.json" || code=$?']), step(['set +e', 'node check.mjs', 'rc=$?', 'set -e'])]],
}

test('every rule has the bug it comes from', () => {
  expect(Object.keys(BUGS).sort()).toEqual([...Object.keys(RULES), 'exit-code-lost'].sort())
})

describe.each(Object.entries(BUGS))('%s', (rule, [path, broke, fine]) => {
  test.each(broke)('catches %s', source => { expect(trapsIn(path, source).map(([r]) => r)).toEqual([rule]) })
  test.each(fine)('passes %s', source => { expect(trapsIn(path, source)).toEqual([]) })
})

describe('an allowed site', () => {
  const path = 'hub/signin/signin.ts'
  const code = 'let ready: Promise<string> | null = null'
  const site = { rule: 'promise-kept-by-module', path, code, reason: 'It does no I/O.' }

  test('passes where it is, wherever its line moves to', () => {
    expect(problemsIn([[path, `\n\n${code}\n`]], [site])).toEqual([])
  })
  test('covers no other trap in the same file', () => {
    expect(problemsIn([[path, `${code}\nlet other = Promise.resolve()`]], [site])).toEqual([expect.stringMatching(/^hub\/signin\/signin\.ts:2 {2}promise-kept-by-module: /)])
  })
  test('is a problem once nothing uses it, or without a reason', () => {
    expect(problemsIn([[path, 'export {}']], [site])).toEqual([expect.stringContaining('is no longer there; remove it')])
    expect(problemsIn([[path, code]], [{ ...site, reason: ' ' }])).toEqual([expect.stringContaining('has no reason')])
  })
})

// Each trap's own bug, as it was in this repo, has to be caught; its fix, and good code that looks like it, has to pass.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { goneFrom, problemsIn, RULES, trapsIn } from './check-known-traps.mjs'

const step = body => `jobs:\n  size:\n    steps:\n      - name: Count\n        run: |\n${body.map(l => `          ${l}\n`).join('')}      - run: echo done\n`

/** By rule: the file it was in, the code that broke, and code that has to pass (its fix first). */
const BUGS = {
  'remote-bind': ['server/egress/script-proposals.ts',
    ['const rpc = { admitAction: d.rpc.admitAction.bind(d.rpc) }'],
    ['const rpc = { admitAction: (...a) => d.rpc.admitAction(...a) }', "db.prepare('SELECT 1').bind(id)", 'const row = await kept.byId.bind(id).first()', 'const own = this.read.bind(this)', 'const later = ctx.waitUntil.bind(ctx)', 'const log = console.log.bind(console)']],
  'fetch-without-end': ['evals/dictation/run.ts',
    ['const res = await fetch(`${ISSUER}/.well-known/jwks`)', "await fetch('https://api.example.test', { method: 'POST' })", "await fetch(url, { method: 'POST' } as RequestInit)", 'await globalThis.fetch(new URL(path, base))', 'const page = await fetch(next.url)'],
    ['const res = await fetch(`${ISSUER}/.well-known/jwks`, { signal: AbortSignal.timeout(FETCH_MS) })', 'await fetch(request)', 'await fetch(url, { ...init, method })']],
  'clock-read-twice': ['src/agent/http/client.ts',
    ['const at = { iso: new Date(this.now()).toISOString(), ms: this.now() }', 'const at = { day: dayOf(new Date()), ms: Date.now() }'],
    ['const at = instantOf(this.now())', 'const clock = { now: () => Date.now(), later: () => Date.now() + 1 }', 'const took = { from: Date.now(), answer: await ask(), to: Date.now() }', 'const at = { ms: Date.now(), since: performance.now() }']],
  'promise-kept-by-module': ['hub/signin/signin.ts',
    ['let testLogFlushChain: Promise<void> = Promise.resolve()', 'let chain = Promise.resolve()', 'export let ready: Promise<string> | null = null'],
    ['export async function flush(): Promise<void> { let sent: Promise<void> = send(); await sent }', 'let cached: { key: string } | undefined', 'let send: (line: string) => Promise<void> = drop']],
  'proxy-returns-bare-method': ['server/api/ceiling.test.ts',
    ["const d = new Proxy(db, { get(target, key) { if (key !== 'batch') return Reflect.get(target, key, target) as unknown; return batch } })",
      'const d = new Proxy(db, { get: (t, k) => (failing ? Reflect.get(broken, k) : Reflect.get(t, k)) })', 'const d = new Proxy(db, { get(t, k) { return (t as any)[k] } })'],
    ["const d = new Proxy(db, { get(target, key) { const v = Reflect.get(target, key, target) as unknown; return typeof v === 'function' ? v.bind(target) : v } })",
      'const d = new Proxy(db, { get: (_t, k) => (failing ? Reflect.get(broken, k) : real(k)) })']],
  'done-before-the-answer': ['src/screens/Tools.tsx',
    ["const onPause = () => { agent.setToolPaused(key, !off).catch(() => {}); if (off) { showToast('It can read it again'); return } showToast('Access paused. Your Inhouse agent has stopped reading it.') }",
      'const remove = () => { agent.deleteRoutine(id); setDeleting(null); ui.showToast(`Deleted ${r.name}`) }',
      "const removeAll = () => { for (const some of batches(ids)) agent.deleteChats(some).catch(refused); showToast('Deleted') }",
      "const keep = async () => { await agent.pinChat(id, true).catch(() => {}); showToast('Pinned') }",
      "const flip = () => { showToast('Turned off'); if (on) agent.setToggle(key, false).then(undefined, refused).finally(done); else return }"],
    ["const onPause = () => { agent.setToolPaused(key, !off).then(() => { showToast('Access paused.') }, () => {}).finally(() => setWorking(null)) }",
      "const leave = async () => { await agent.disconnectTool(key); showToast('It is disconnected.') }", "const again = () => { void agent.refresh('problems'); showToast('Reading it again') }",
      "const said = () => { showToast('Deleted', { undo: () => { agent.restoreRoutine(id).catch(refused); clearToast() } }) }",
      "const pin = () => { if (!online) { showToast('You are offline'); return } agent.pinChat(id, true).catch(refused) }",
      "const swap = () => { if (undoing) { agent.undo(id).catch(refused); return } showToast('Nothing to undo') }"]],
  'blob-picture': ['src/screens/library/RenderedFace.tsx',
    ['const face = { src: URL.createObjectURL(png), pages }'],
    ["const face = { src: canvas.toDataURL('image/png'), pages }"]],
  'run-timer-races-start': ['runner/test/run/lifecycle.test.ts',
    ["await startTestRoot(spawnFixture('fake-session.ts'), { stopGraceMs: 2000, runTimeoutMs: 300 })"],
    ["await startTestRoot(spawnFixture('fake-session.ts'), { stopGraceMs: 2000, runTimeoutMs: held.runTimeoutMs, timers: held.timers })", 'await startTestRoot(spawn, { runTimeoutMs: 120_000 })']],
  'secrets-handed-to-child': ['scripts/sandbox/seed-remote.mjs',
    ["import { spawnSync } from 'node:child_process'\nconst r = spawnSync(cmd, [...pre, ...args], { cwd: appDir, stdio: ['ignore', 'pipe', 'inherit'] })",
      "import { spawn } from 'node:child_process'\nspawn(cmd, args)", "import { exec } from 'node:child_process'\nexec('git status', (e, out) => done(e, out))",
      "import { spawn } from 'node:child_process'\nspawn(cmd, args, { env: { ...process.env, CI: '1' } })"],
    ["import { spawnSync } from 'node:child_process'\nconst r = spawnSync(cmd, [...pre, ...args], { cwd: appDir, stdio: ['ignore', 'pipe', 'inherit'], env: wranglerEnv(process.env) })",
      "import { execFile } from 'node:child_process'\nexecFile(cmd, args, { env: only }, (e, out) => done(e, out))", "import { spawn } from 'node:child_process'\nspawn(cmd, args, options)",
      "import { spawn } from 'node:child_process'\nconst found = /^a/.exec(line)"]],
  'commits-cut-at-250': ['scripts/gate/run.mjs',
    ['const commitShas = getAll(`repos/${repo}/pulls/${pr}/commits?per_page=100`).map(c => c.sha)'],
    ["const status = (from, to) => ghText([`repos/${repo}/compare/${from}...${to}?per_page=1`, '--jq', '.status'])", 'gh([`repos/${repo}/commits?sha=main`])']],
  'exit-code-lost': ['../.github/workflows/size-report.yml',
    [step(['set -uo pipefail', 'npx knip > "$RUNNER_TEMP/knip.json"', 'code=$?']), step(['node check.mjs; code="$?"; echo "$code"']), step(['set +e', 'node a.mjs', 'set -e', 'node b.mjs', 'rc=$?'])],
    [step(['code=0', 'npx knip > "$RUNNER_TEMP/knip.json" || code=$?']), step(['set +e', 'node check.mjs', 'rc=$?', 'set -e']), step(['set +euo pipefail', 'node check.mjs', 'rc=$?']),
      step(['set +o errexit', 'node check.mjs', 'rc=$?']), step(['if node check.mjs; then', '  echo fine', 'else', '  rc=$?', 'fi']), step(['leave() {', '  rc=$?', '  rm -f x', '}', 'trap leave EXIT'])]],
}

test('every rule has the bug it comes from', () => {
  expect(Object.keys(BUGS).sort()).toEqual(Object.keys(RULES).sort())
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
  test('covers the same line once', () => {
    expect(problemsIn([[path, `${code}\n{\n}\n${code}`]], [site])).toHaveLength(1)
    expect(problemsIn([[path, `${code}\n{\n}\n${code}`]], [site, { ...site }])).toEqual([])
  })
  test('is a problem once nothing uses it, or without a reason', () => {
    expect(problemsIn([[path, 'export {}']], [site])).toEqual([expect.stringContaining('is no longer there; remove it')])
    expect(problemsIn([[path, code]], [{ ...site, reason: ' ' }])).toEqual([expect.stringContaining('has no reason')])
  })
})

describe('a folder a rule names', () => {
  const kept = Object.entries(BUGS).map(([, [path]]) => path).concat('hub/a.ts', 'worker/a.ts', 'src/lib/save-file.ts', 'evals/results/a.ts')

  test('is a problem once the code has left it', () => {
    expect(goneFrom([...kept, 'runner/test/a.ts'])).toEqual([])
    expect(goneFrom(kept.filter(p => !p.startsWith('src/lib/')))).toEqual([expect.stringMatching(/blob-picture names src\/lib\/save-file\.ts, and there's nothing there/)])
    expect(goneFrom(kept.filter(p => !p.startsWith('scripts/sandbox/')))).toEqual([expect.stringMatching(/secrets-handed-to-child names scripts\/sandbox\/, and there's nothing there/)])
  })

  test('so the check never passes on an app it read nothing of', () => {
    const dir = mkdtempSync(join(tmpdir(), 'known-traps-'))
    try {
      mkdirSync(join(dir, 'app'))
      mkdirSync(join(dir, '.github/workflows'), { recursive: true })
      writeFileSync(join(dir, 'none.json'), '[]')
      const ran = spawnSync(process.execPath, [join(import.meta.dirname, 'check-known-traps.mjs'), join(dir, 'app'), join(dir, 'none.json')], { encoding: 'utf8' })
      expect(ran.status).toBe(1)
      for (const rule of Object.keys(RULES)) expect(ran.stderr).toContain(`${rule} names `)
    } finally { rmSync(dir, { recursive: true }) }
  })
})

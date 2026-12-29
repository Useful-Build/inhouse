// The doors' resilience, ways it could fail, written first:
//  - one transient error (a reset, a 5xx, a 429, a timeout) on a read ends a 6-hour run;
//  - the retry reads a status wrangler never prints, so D1's own overloaded or reset answers still end the run;
//  - a retry hides a permanent error (an auth refusal, a SQL error) or repeats a write that may have landed;
//  - a retry is silent: the report never says the run leaned on one, nor does the close's progress check;
//  - the 120 s kill stops npx but not the wrangler under it, which lands its SQL after the lease went back;
//  - a hangup, or a SIGKILL to the run's group, leaves npx and wrangler running with no deadline;
//  - two calls run at once, or a call outlives the run's exit.
import { execFileSync, spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { chmodSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { DoorRefusal, ProcessTreeUnlisted, assertProcessTreeListable, killTree, oneAtATime, readOnlySql, spawnWrangler, wranglerRunner, wranglerTransient, type WranglerResult } from './door.ts'
import { TransientDoorError, withRetries } from './retry.ts'
import { createSessionReader } from '../read-side/product/r2.ts'
import { createProductTarget, doorSql } from './product.ts'
import { listenForCancel } from '../injection/run.ts'

const noWait = { sleep: async () => {} }
const FIXTURES = path.join(import.meta.dirname, 'fixtures/wrangler-d1-errors')
/** A real `wrangler d1 execute --remote --json` failure (wrangler 4.162, captured by fixtures/wrangler-d1-errors/capture.mjs). */
const sample = (name: string): WranglerResult => {
  const text = readFileSync(path.join(FIXTURES, `${name}.txt`), 'utf8')
  const status = Number(/^exit (\d+)/.exec(text)![1])
  const stdout = text.split('--- stdout\n')[1]!.split('--- stderr\n')[0]!
  const stderr = text.split('--- stderr\n')[1] ?? ''
  return { status, stdout, output: `${stdout}\n${stderr}` }
}
const D1 = { database: 'inhouse-sbx-eval-db', config: 'c', env: { CF_SANDBOX_ACCOUNT_ID: 'acct' }, readConfig: () => JSON.stringify({ account_id: 'acct', d1_databases: [{ database_name: 'inhouse-sbx-eval-db' }] }) }
const OK: WranglerResult = { status: 0, stdout: '[{"results":[{"n":1}]}]' }

describe('#691 and #710: a transient door error retries, a permanent one stops at once', () => {
  it('withRetries: a transient error that recovers is retried and reported; a permanent one is thrown on the first try', async () => {
    const lines: string[] = []
    let tries = 0
    const ok = await withRetries('a read', async () => {
      if (++tries < 3) throw new TransientDoorError('a 5xx from the API', new DoorRefusal('answered 503'))
      return 'rows'
    }, { ...noWait, onRetry: (l) => lines.push(l) })
    expect(ok).toBe('rows')
    expect(lines).toEqual(['A door read was retried: a read (a 5xx from the API), try 2 of 4.', 'A door read was retried: a read (a 5xx from the API), try 3 of 4.'])
    tries = 0
    await expect(withRetries('a read', async () => { tries++; throw new DoorRefusal('answered 403') }, { ...noWait, onRetry: (l) => lines.push(l) })).rejects.toThrow('answered 403')
    expect(tries).toBe(1)
    tries = 0
    await expect(withRetries('a read', async () => { tries++; throw new TransientDoorError('a timeout', new DoorRefusal('did not end')) }, { ...noWait, onRetry: () => {} })).rejects.toThrow(new DoorRefusal('did not end'))
    expect(tries).toBe(4)
  })

  it('wrangler\'s real output for each transient API failure reads as transient', () => {
    expect(wranglerTransient(sample('d1-overloaded-queued'))).toBe('D1 overloaded')
    expect(wranglerTransient(sample('d1-overloaded-too-long'))).toBe('D1 overloaded')
    expect(wranglerTransient(sample('d1-network-lost'))).toBe('a transient D1 error')
    expect(wranglerTransient(sample('d1-reset-code-updated'))).toBe('a transient D1 error')
    expect(wranglerTransient(sample('d1-transient-remote-node'))).toBe('a transient D1 error')
    expect(wranglerTransient(sample('rate-limited-429'))).toBe('a rate limit (Retry-After)')
    expect(wranglerTransient(sample('gateway-502-html'))).toBe('a 5xx from the API')
    expect(wranglerTransient(sample('connection-refused'))).toBe('a network error')
    expect(wranglerTransient({ status: null, stdout: '', timedOut: true })).toBe('a timeout')
  })

  it('wrangler\'s real output for an auth refusal, a missing database, a SQL error or a CPU limit is permanent', () => {
    for (const name of ['auth-10000', 'auth-7403', 'db-not-found-7404', 'sqlite-error', 'cpu-limit-reset']) expect([name, wranglerTransient(sample(name))]).toEqual([name, null])
    // An auth code wins over anything else in the same answer.
    const mixed = sample('d1-overloaded-queued')
    expect(wranglerTransient({ ...mixed, stdout: mixed.stdout.replace('"notes": [', '"notes": [\n      { "text": "Authentication error [code: 10000]" },') })).toBeNull()
    // A signal from outside (a cancel), or output that isn't wrangler's JSON: never retried.
    expect(wranglerTransient({ status: null, stdout: '' })).toBeNull()
    expect(wranglerTransient({ status: 1, stdout: 'Error: 503 Service Unavailable' })).toBeNull()
  })

  it('a Retry-After counts as a rate limit only on the API\'s own answer with no D1 code: a 404, a WAF challenge or a malformed page is not one', () => {
    for (const name of ['not-found-7404-retry-after', 'waf-challenge-retry-after', 'malformed-404-retry-after']) {
      // Each carries wrangler's retryAfterMs, so only the rule tells them from the real 429.
      expect(sample(name).stdout).toContain('"retryAfterMs": 5000')
      expect([name, wranglerTransient(sample(name))]).toEqual([name, null])
    }
  })

  const runner = (results: WranglerResult[], lines: string[], argv: string[][] = []) => wranglerRunner({
    ...D1, spawn: (a) => { argv.push(a); return results.shift() ?? OK }, retry: { ...noWait, onRetry: (l) => lines.push(l) },
  })

  it('a D1 read through wrangler: D1 overloaded, a reset, a 429 and a refused connection retry and recover; each retry is a line', async () => {
    const lines: string[] = []
    const run = runner([sample('d1-overloaded-queued'), sample('d1-network-lost'), sample('rate-limited-429')], lines)
    expect(await run('SELECT 1 AS n')).toEqual([{ n: 1 }])
    expect(lines).toEqual([
      'A door read was retried: a D1 read through wrangler (D1 overloaded), try 2 of 4.',
      'A door read was retried: a D1 read through wrangler (a transient D1 error), try 3 of 4.',
      'A door read was retried: a D1 read through wrangler (a rate limit (Retry-After)), try 4 of 4.',
    ])
    const again: string[] = []
    expect(await runner([sample('connection-refused'), { status: null, stdout: '', timedOut: true }], again)('SELECT 1 AS n')).toEqual([{ n: 1 }])
    expect(again.map((l) => /\((.*)\)/.exec(l)![1])).toEqual(['a network error', 'a timeout'])
  })

  it('an auth refusal, a SQL error or a write never retries: the first error stops it', async () => {
    const lines: string[] = []
    const argv: string[][] = []
    await expect(runner([sample('auth-10000')], lines, argv)('SELECT 1')).rejects.toThrow('wrangler d1 execute exited 1')
    await expect(runner([sample('sqlite-error')], lines, argv)('SELECT 1')).rejects.toThrow('wrangler d1 execute exited 1')
    // A write met by D1 overloaded, or that timed out, may have landed: never sent again.
    await expect(runner([sample('d1-overloaded-queued')], lines, argv)('INSERT INTO t VALUES (1)')).rejects.toThrow('exited 1')
    await expect(runner([{ status: null, stdout: '', timedOut: true }], lines, argv)('UPDATE t SET a = 1')).rejects.toThrow(/did not end/)
    await expect(runner([sample('d1-network-lost')], lines, argv)('SELECT 1; DELETE FROM t')).rejects.toThrow('exited 1')
    expect(argv).toHaveLength(5)
    expect(lines).toEqual([])
  })

  it('reads are one SELECT only', () => {
    expect(readOnlySql('  select * from t')).toBe(true)
    expect(readOnlySql('SELECT 1;')).toBe(true)
    expect(readOnlySql('SELECT 1; DELETE FROM t')).toBe(false)
    expect(readOnlySql('WITH x AS (SELECT 1) INSERT INTO t SELECT * FROM x')).toBe(false)
    expect(readOnlySql('UPDATE t SET a = 1')).toBe(false)
  })

  const ACCOUNT = '0123456789abcdef0123456789abcdef'
  const env = { CF_SANDBOX_ACCOUNT_ID: ACCOUNT, CLOUDFLARE_API_TOKEN: 'tok-secret-1' }
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })

  it('an R2 list: a 503, a 429 or a network error retries and recovers; a 403 stops at once', async () => {
    const lines: string[] = []
    const answers: (() => Response)[] = [() => json(503, {}), () => { throw new TypeError('fetch failed') }, () => json(429, {})]
    let calls = 0
    const reader = (more: (() => Response)[]) => createSessionReader({ env, bucket: 'inhouse-sbx-eval-files', retry: { ...noWait, onRetry: (l) => lines.push(l) }, fetch: (async () => { calls++; return (more.shift() ?? (() => json(200, { success: true, result: [] })))() }) as unknown as typeof fetch })
    await reader(answers).preflight()
    expect(calls).toBe(6) // the 4 tries of the first list, the eval-chat list (empty), then the probe object's GET (this fetch answers every request 200)
    expect(lines).toEqual([
      'A door read was retried: an R2 preflight (a 5xx from R2), try 2 of 4.',
      'A door read was retried: an R2 preflight (a network error), try 3 of 4.',
      'A door read was retried: an R2 preflight (a 429 from R2), try 4 of 4.',
    ])
    calls = 0
    lines.length = 0
    await expect(reader([() => json(403, {})]).preflight()).rejects.toThrow(/answered 403: CLOUDFLARE_API_TOKEN lacks R2 read/)
    expect(calls).toBe(1)
    calls = 0
    await expect(reader([() => json(502, {}), () => json(502, {}), () => json(502, {}), () => json(502, {})]).preflight()).rejects.toThrow('R2 preflight answered 502')
    expect(calls).toBe(4)
    expect(lines.join('\n')).not.toContain('tok-secret-1')
  })
})

describe('the preflight reads one real object, not only a list (the live smoke after #670)', () => {
  const ACCOUNT = '0123456789abcdef0123456789abcdef'
  const env = { CF_SANDBOX_ACCOUNT_ID: ACCOUNT, CLOUDFLARE_API_TOKEN: 'tok-secret-1' }
  const CHAT = 'eval-0123456789abcdef01234567'
  const KEY = `sessions/${CHAT}/0f8fad5b-d9cb-469f-a165-70867728950e/${'a'.repeat(64)}/m/000001763800000-000001.json`
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })
  /** A bucket that lists `listed` under sessions/eval- and answers an object GET with `get`. */
  const reader = (listed: { key: string; size: number }[], get: () => Response, calls: string[]) => createSessionReader({
    env, bucket: 'inhouse-sbx-eval-files', retry: { ...noWait, onRetry: () => {} },
    fetch: (async (u: string | URL) => {
      const url = new URL(String(u))
      calls.push(url.search ? `list ${url.searchParams.get('prefix')}` : `get ${decodeURIComponent(url.pathname.split('/objects/')[1]!)}`)
      if (!url.search) return get()
      return json(200, { success: true, result: url.searchParams.get('prefix') === 'sessions/eval-' ? listed : [{ key: 'sessions/x', size: 1 }] })
    }) as unknown as typeof fetch,
  })

  it('lists, then GETs an earlier eval chat\'s first object', async () => {
    const calls: string[] = []
    await reader([{ key: KEY, size: 4 }], () => new Response('[{}]'), calls).preflight()
    expect(calls).toEqual(['list sessions/', 'list sessions/eval-', `get ${KEY}`])
  })

  it('a token that can list but not read objects stops the preflight, named', async () => {
    await expect(reader([{ key: KEY, size: 4 }], () => json(403, {}), []).preflight()).rejects.toThrow('R2 preflight get answered 403: CLOUDFLARE_API_TOKEN can list the bucket but not read its objects')
  })

  const PROBE = 'sessions/_eval-preflight.json'

  it('no eval chat in the bucket yet: the probe object is read, so an empty bucket never passes without a read', async () => {
    const calls: string[] = []
    await reader([], () => new Response('{"eval":"preflight-probe"}'), calls).preflight()
    expect(calls).toEqual(['list sessions/', 'list sessions/eval-', `get ${PROBE}`])
  })

  it.each([401, 403])('an empty bucket and a token that can list but not read: the probe GET answers %i and stops the run, named (#741)', async (status) => {
    const calls: string[] = []
    await expect(reader([], () => json(status, {}), calls).preflight()).rejects.toThrow(`R2 preflight get answered ${status}: CLOUDFLARE_API_TOKEN can list the bucket but not read its objects`)
    expect(calls).toEqual(['list sessions/', 'list sessions/eval-', `get ${PROBE}`])
  })

  it('an empty bucket with no probe object stops the run and says how to seed it; with an eval chat listed, the chat is read instead and the probe is not needed', async () => {
    await expect(reader([], () => json(404, {}), []).preflight()).rejects.toThrow(`R2 preflight get answered 404: no eval chat and no probe object ${PROBE} in inhouse-sbx-eval-files`)
    const calls: string[] = []
    await reader([{ key: KEY, size: 4 }], () => new Response('[{}]'), calls).preflight()
    expect(calls).toEqual(['list sessions/', 'list sessions/eval-', `get ${KEY}`])
  })

  it('a foreign key is never read, a list answering no result array or a negative size is refused, and nothing is read', async () => {
    const foreign: string[] = []
    await expect(reader([{ key: `sessions/${CHAT}/x.json`, size: 1 }], () => new Response('[{}]'), foreign).preflight()).rejects.toThrow(/not a transcript key/)
    expect(foreign.some((c) => c.startsWith('get'))).toBe(false)
    const negative: string[] = []
    await expect(reader([{ key: KEY, size: -1 }], () => new Response('[{}]'), negative).preflight()).rejects.toThrow(/has no size or is over the cap/)
    expect(negative.some((c) => c.startsWith('get'))).toBe(false)
    const malformed: string[] = []
    const notAnArray = createSessionReader({
      env, bucket: 'inhouse-sbx-eval-files', retry: { ...noWait, onRetry: () => {} },
      fetch: (async (u: string | URL) => {
        const url = new URL(String(u))
        malformed.push(url.search ? `list ${url.searchParams.get('prefix')}` : 'get')
        return json(200, { success: true, result: url.searchParams.get('prefix') === 'sessions/eval-' ? { not: 'an array' } : [] })
      }) as unknown as typeof fetch,
    })
    await expect(notAnArray.preflight()).rejects.toThrow('R2 preflight list answered no result array')
    expect(malformed).toEqual(['list sessions/', 'list sessions/eval-'])
  })
})

describe('#712: one call at a time, and a retry is progress', () => {
  it('oneAtATime runs work in the order asked, one at a time, and goes on after a rejection', async () => {
    const log: string[] = []
    const job = (name: string, ms: number, fail = false) => () => new Promise<string>((resolve, reject) => {
      log.push(`start ${name}`)
      setTimeout(() => { log.push(`end ${name}`); if (fail) reject(new Error(name)); else resolve(name) }, ms)
    })
    const a = oneAtATime(job('a', 30))
    const b = oneAtATime(job('b', 5, true))
    const c = oneAtATime(job('c', 1))
    await expect(a).resolves.toBe('a')
    await expect(b).rejects.toThrow('b')
    await expect(c).resolves.toBe('c')
    expect(log).toEqual(['start a', 'end a', 'start b', 'end b', 'start c', 'end c'])
  })

  it('two reads asked for at once run one after the other, never together', async () => {
    let running = 0
    let most = 0
    const run = wranglerRunner({ ...D1, spawn: async () => { running++; most = Math.max(most, running); await new Promise((r) => setTimeout(r, 10)); running--; return OK } })
    const other = wranglerRunner({ ...D1, spawn: async () => { running++; most = Math.max(most, running); await new Promise((r) => setTimeout(r, 10)); running--; return OK } })
    await Promise.all([run('SELECT 1'), run('SELECT 2'), other('SELECT 3')])
    expect(most).toBe(1)
  })

  it('the product target\'s door runner: each retry of a read counts as progress and is reported; the call\'s end counts too', async () => {
    let progress = 0
    const lines: string[] = []
    const results = [sample('d1-overloaded-queued'), sample('d1-network-lost')]
    const sql = doorSql({ env: { INHOUSE_EVAL_D1_NAME: 'inhouse-sbx-eval-db', INHOUSE_EVAL_WRANGLER_CONFIG: 'c', CF_SANDBOX_ACCOUNT_ID: 'acct' }, readConfig: D1.readConfig, progress: () => { progress++ }, onRetry: (l) => lines.push(l), spawn: () => results.shift() ?? OK, ...noWait })
    expect(await sql('SELECT 1 AS n')).toEqual([{ n: 1 }])
    // Two retries and the call's end.
    expect(progress).toBe(3)
    expect(lines).toHaveLength(2)
  })
})

// A stand-in for `npx wrangler`: a shell that starts a long-lived child (as npx starts wrangler), writes its pid, waits.
const stub = (body = 'sleep 30 &\necho $! > "$PIDFILE"\nwait') => {
  const dir = mkdtempSync(path.join(tmpdir(), 'wrangler-stub-'))
  const bin = path.join(dir, 'wrangler')
  writeFileSync(bin, `#!/bin/sh\n${body}\n`)
  chmodSync(bin, 0o755)
  return { bin, pidFile: path.join(dir, 'child.pid') }
}
const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
/**
 * The process's state letter (R running, S sleeping, T stopped, Z zombie), or null when there is no such process:
 * Linux's /proc first, else `ps` (macOS).
 */
const stateOf = (pid: number): string | null => {
  try {
    return /^State:\s+(\S)/m.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1] ?? null
  } catch {
    // No /proc (macOS), or no such process.
  }
  try {
    return execFileSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).trim().charAt(0) || null
  } catch {
    return null
  }
}
/**
 * Gone: no such process, or a zombie, which is dead and no longer running, only not yet reaped. On a container whose
 * PID 1 never reaps (GitHub's job containers run `tail -f /dev/null`), a killed orphan stays a zombie for good, and
 * kill(pid, 0) still answers for it. Anything else (running, sleeping, stopped) is still there.
 */
const gone = async (pid: number, look = { alive, stateOf }) => {
  // The zombie state is read first: a zombie reaped between the two looks would otherwise answer alive with no state.
  // The first "gone" is kept, since a dead process does not come back.
  const isGone = () => look.stateOf(pid) === 'Z' || !look.alive(pid)
  const deadline = Date.now() + 5_000
  let is = isGone()
  while (!is && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 20))
    is = isGone()
  }
  if (!is) console.error(`pid ${pid} is still there, state ${look.stateOf(pid)}`)
  return is
}
const childOf = (pidFile: string) => {
  const text = readFileSync(pidFile, 'utf8').trim()
  // Fail loud on an empty or partial file: Number('') is 0, our own process group, which `gone` would wait on for good.
  if (!/^[1-9]\d*$/.test(text)) throw new Error(`pid file ${pidFile} holds ${JSON.stringify(text)}, not a pid`)
  return Number(text)
}
/** The run in miniature (fixtures/wrangler-holder.ts), in its own process group, as a job runner starts one. */
const holder = (bin: string, pidFile: string, mode: 'wait' | 'exit' | 'shield') => {
  const p = spawn(process.execPath, [path.join(import.meta.dirname, 'fixtures/wrangler-holder.ts'), bin, pidFile, mode], { stdio: ['ignore', 'pipe', 'inherit'], detached: true })
  const ready = new Promise<void>((resolve) => { p.stdout!.on('data', (d: Buffer) => { if (d.toString().includes('ready')) resolve() }) })
  const sigint = new Promise<void>((resolve) => { p.stdout!.on('data', (d: Buffer) => { if (d.toString().includes('sigint')) resolve() }) })
  const exited = new Promise<void>((resolve) => p.on('exit', () => resolve()))
  return { p, ready, sigint, exited }
}

describe('the wait for a killed process', () => {
  it('a zombie reaped between the two looks is still gone', async () => {
    // Alive at the first look, reaped before the second: no state left to read, and the first answer must be kept.
    let reaped = false
    const look = { alive: () => { const was = !reaped; reaped = true; return was }, stateOf: () => (reaped ? null : 'Z') }
    expect(await gone(1, look)).toBe(true)
  })
})

describe('#690 and #711: the deadline kills npx and everything under it; nothing outlives the run', () => {
  it('a call past its deadline: npx and the child under it are both killed, and its status is null', async () => {
    const { bin, pidFile } = stub()
    const r = await spawnWrangler(['d1', 'execute'], { PATH: process.env.PATH, PIDFILE: pidFile }, { bin: [bin], timeoutMs: 2_000 })
    expect(r).toMatchObject({ status: null, timedOut: true })
    expect(await gone(childOf(pidFile))).toBe(true)
  })

  it('a command that can\'t start is a refusal, not a retry', async () => {
    await expect(spawnWrangler([], { PATH: process.env.PATH }, { bin: [path.join(tmpdir(), 'no-such-wrangler-bin')] })).rejects.toThrow(new DoorRefusal('wrangler could not start (ENOENT)'))
  })

  it('a call that ends: its answer comes back with its status', async () => {
    const { bin } = stub('echo \'[{"results":[]}]\'')
    expect(await spawnWrangler(['d1', 'execute'], { PATH: process.env.PATH }, { bin: [bin], timeoutMs: 10_000 })).toMatchObject({ status: 0, stdout: '[{"results":[]}]\n', timedOut: false })
  })

  it('a call that exits just before its deadline while its output is still open is its exit, never a false timeout', async () => {
    // The stub answers and exits at once; a child it leaves holds the output open past the 300 ms deadline.
    const { bin } = stub('sleep 1 &\necho \'[{"results":[]}]\'')
    const r = await spawnWrangler(['d1', 'execute'], { PATH: process.env.PATH }, { bin: [bin], timeoutMs: 300 })
    expect(r).toMatchObject({ status: 0, timedOut: false, stdout: '[{"results":[]}]\n' })
  })

  it('a SIGKILL to the run\'s whole process group takes the call\'s processes with it: no orphan', async () => {
    const { bin, pidFile } = stub()
    const h = holder(bin, pidFile, 'wait')
    await h.ready
    const child = childOf(pidFile)
    expect(alive(child)).toBe(true)
    process.kill(-h.p.pid!, 'SIGKILL')
    await h.exited
    expect(await gone(child)).toBe(true)
  })

  it('the run\'s exit with a call still running kills the call and the child under it (#712: the exit hook)', async () => {
    const { bin, pidFile } = stub()
    const h = holder(bin, pidFile, 'exit')
    await h.exited
    expect(await gone(childOf(pidFile))).toBe(true)
  })

  it('a hangup cancels the run like a Ctrl-C or a job stop, with its own exit code', () => {
    const proc = new EventEmitter()
    const got: [string, number][] = []
    listenForCancel((s, c) => got.push([s, c]), proc as unknown as NodeJS.Process)
    for (const s of ['SIGINT', 'SIGHUP', 'SIGTERM']) proc.emit(s)
    expect(got).toEqual([['SIGINT', 130], ['SIGHUP', 129], ['SIGTERM', 143]])
  })
})

describe('#689: the product target counts every call it ends', () => {
  it('a call that answers and one that fails both count', async () => {
    let fail = false
    const t = createProductTarget({
      paid: true, budgetUsd: 1, signIn: async () => ({}),
      env: { INHOUSE_EVAL_BRAND: '1', INHOUSE_EVAL_RUN: '1-1', INHOUSE_EVAL_ORIGIN: 'https://eval.example', INHOUSE_EVAL_ACCESS_CLIENT_ID: 'id', INHOUSE_EVAL_ACCESS_CLIENT_SECRET: 's' },
      fetch: (async () => { if (fail) throw new TypeError('fetch failed'); return new Response('{}') }) as typeof fetch,
    })
    expect(t.progress!()).toBe(0)
    await t.call('lena', 'GET', '/api/me')
    expect(t.progress!()).toBe(1)
    fail = true
    await expect(t.call('lena', 'GET', '/api/me')).rejects.toThrow('fetch failed')
    expect(t.progress!()).toBe(2)
  })
})

/** A stand-in `ps`: `body` runs as a shell script (it can fail, print a made-up listing or record what it saw). */
const fakePs = (body: string) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'fake-ps-'))
  const bin = path.join(dir, 'ps')
  writeFileSync(bin, `#!/bin/sh\n${body}\n`)
  chmodSync(bin, 0o755)
  return { bin, dir }
}
/** A real process to kill: `sleep 30`, run directly. */
const sleeper = () => {
  const p = spawn('sleep', ['30'], { stdio: 'ignore' })
  return p.pid!
}

describe('#715: a ps that fails stops the run, never a silent npx-only kill', () => {
  it('a call past its deadline with a failing ps: npx is killed, and the call is refused with the named reason', async () => {
    const { bin, pidFile } = stub()
    const ps = fakePs('exit 1')
    const r = spawnWrangler(['d1', 'execute'], { PATH: process.env.PATH, PIDFILE: pidFile }, { bin: [bin], timeoutMs: 2_000, ps: ps.bin })
    await expect(r).rejects.toThrow(ProcessTreeUnlisted)
    await expect(r).rejects.toThrow(/the process tree could not be listed \(ps -A -o pid=,ppid= failed: exit 1\).*the run stops/)
    // What ran under npx may still run: that is why the run stops. Cleaned up here.
    process.kill(childOf(pidFile), 'SIGKILL')
  })

  it('the preflight check refuses a missing or failing ps, and passes the real one', () => {
    expect(() => assertProcessTreeListable(path.join(tmpdir(), 'no-such-ps'))).toThrow(/ps -A -o pid=,ppid= failed: ENOENT/)
    expect(() => assertProcessTreeListable(fakePs('exit 2').bin)).toThrow(ProcessTreeUnlisted)
    expect(() => assertProcessTreeListable()).not.toThrow()
  })
})

describe('#718: the tree walk survives a cycle, freezes the root first, and never kills after the exit', () => {
  it('a listing with a cycle under the root ends, and the root is killed', async () => {
    const root = sleeper()
    // 99999999 is past every pid_max, so the made-up child is never a real process.
    const ps = fakePs(`echo "99999999 ${root}"\necho "${root} 99999999"`)
    killTree(root, ps.bin)
    expect(await gone(root)).toBe(true)
  })

  it('the root is already stopped when the first listing runs', async () => {
    const root = sleeper()
    const ps = fakePs(`ps -o stat= -p ${root} > "$(dirname "$0")/stat"`)
    killTree(root, ps.bin)
    expect(readFileSync(path.join(ps.dir, 'stat'), 'utf8').trim()).toMatch(/^T/)
    expect(await gone(root)).toBe(true)
  })

  it('output over the cap after the call exited never walks the tree (the pid may be someone else\'s), and the call ends', async () => {
    const { bin } = stub('(sleep 0.3; head -c 4000 /dev/zero) &\nexit 0')
    const ps = fakePs('touch "$(dirname "$0")/ran"\nexit 0')
    await expect(spawnWrangler(['d1', 'execute'], { PATH: process.env.PATH }, { bin: [bin], timeoutMs: 10_000, ps: ps.bin, maxOutput: 1_000 })).rejects.toThrow('answered more than 1000 bytes')
    expect(readdirSync(ps.dir)).not.toContain('ran')
  })
})

describe('#716: once a cancel begins, a second signal can\'t kill the close\'s wrangler calls', () => {
  // The stub becomes `sleep` itself (exec), a foreground process a SIGINT to its group would end.
  const foreground = () => stub('echo $$ > "$PIDFILE"\nexec sleep 30')

  it('shielded: a SIGINT to the run\'s whole group leaves the call running', async () => {
    const { bin, pidFile } = foreground()
    const h = holder(bin, pidFile, 'shield')
    await h.ready
    const call = childOf(pidFile)
    process.kill(-h.p.pid!, 'SIGINT')
    // The holder takes the SIGINT as the runners do (and says so); the call, in its own group, never saw it: still running,
    // not a zombie waiting to be reaped.
    await h.sigint
    expect(alive(call)).toBe(true)
    expect(execFileSync('ps', ['-o', 'stat=', '-p', String(call)], { encoding: 'utf8' }).trim()).not.toMatch(/^Z/)
    process.kill(h.p.pid!, 'SIGKILL')
    await h.exited
    process.kill(call, 'SIGKILL')
  })
})

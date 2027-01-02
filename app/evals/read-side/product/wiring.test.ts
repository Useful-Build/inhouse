// The deployment-facing pieces' refusals: the R2 reader's bucket, key and token rules, the row reader's shapes, the effort pin
// and its put-back, which cases the product target serves now, and the proof mode's guards.
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { DoorRefusal, type RunSql } from '../../targets/door.ts'
import { liveOnProduct, parseReadSideArgs } from '../args.ts'
import { PAGE, READ_SIDE_CASES } from '../cases.ts'
import { main } from '../cli.ts'
import { defaultLabel, effortKey, pinEffort, type SettingsApi } from './effort.ts'
import { createSessionReader } from './r2.ts'
import { createRowReader } from './rows.ts'
import { renderPage } from '../pages.ts'
import { wireEval, wireProof, type Wired } from './setup.ts'

const ACCOUNT = '0123456789abcdef0123456789abcdef'
const env = { CF_SANDBOX_ACCOUNT_ID: ACCOUNT, CLOUDFLARE_API_TOKEN: 'tok-secret-1' }
const CHAT = 'eval-0123456789abcdef01234567'
const KEY = `sessions/${CHAT}/0f8fad5b-d9cb-469f-a165-70867728950e/${'a'.repeat(64)}/m/000001763800000-000001.json`
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })

describe('the R2 session reader', () => {
  it('refuses any bucket but the eval one, and in the proof only that PR\'s', () => {
    expect(() => createSessionReader({ env, bucket: 'inhouse-sbx-pr7-files' })).toThrow(DoorRefusal)
    expect(() => createSessionReader({ env, bucket: 'inhouse-sbx-eval-files', proofPr: 7 })).toThrow(/this PR/)
    expect(() => createSessionReader({ env, bucket: 'inhouse-sbx-pr8-files', proofPr: 7 })).toThrow(DoorRefusal)
    expect(() => createSessionReader({ env, bucket: 'inhouse-sbx-pr7-files', proofPr: 7 })).not.toThrow()
    expect(() => createSessionReader({ env: { ...env, CLOUDFLARE_API_TOKEN: '' }, bucket: 'inhouse-sbx-eval-files' })).toThrow(/CLOUDFLARE_API_TOKEN/)
  })
  it('reads every part of the chat, and refuses a foreign key, a redirect, a non-eval chat id and a token in an error', async () => {
    const calls: string[] = []
    const ok = createSessionReader({ env, bucket: 'inhouse-sbx-eval-files', fetch: (async (u: string | URL) => {
      calls.push(String(u))
      return String(u).includes('?') ? json(200, { success: true, result: [{ key: KEY, size: 4 }], result_info: { is_truncated: false } }) : new Response('[{}]')
    }) as typeof fetch })
    expect((await ok.parts(CHAT)).map((p) => new TextDecoder().decode(p))).toEqual(['[{}]'])
    // A chunk (a copy of parts, egress/store.ts) is skipped: each entry comes once, from its part.
    const CHUNK = KEY.replace(/[^/]+\.json$/, `c/000001763800000-000001.000001763800000-000001.${'a'.repeat(32)}.${'b'.repeat(32)}.json`)
    const chunked = createSessionReader({ env, bucket: 'inhouse-sbx-eval-files', fetch: (async (u: string | URL) =>
      String(u).includes('?') ? json(200, { success: true, result: [{ key: KEY, size: 4 }, { key: CHUNK, size: 4 }], result_info: { is_truncated: false } }) : new Response(String(u).includes('/c/') ? '[{"chunk":1}]' : '[{}]')) as typeof fetch })
    expect((await chunked.parts(CHAT)).map((p) => new TextDecoder().decode(p))).toEqual(['[{}]'])
    // Only this chat's well-formed chunks are skipped: a chunk-shaped key with `..` steps is refused, listed or first.
    const ODD = `sessions/${CHAT}/../../m/c/000001763800000-000001.000001763800000-000001.${'a'.repeat(32)}.${'b'.repeat(32)}.json`
    const odd = createSessionReader({ env, bucket: 'inhouse-sbx-eval-files', fetch: (async () => json(200, { success: true, result: [{ key: ODD, size: 4 }], result_info: { is_truncated: false } })) as unknown as typeof fetch })
    await expect(odd.parts(CHAT)).rejects.toThrow(/not a transcript key/)
    await expect(odd.preflight()).rejects.toThrow(/not a transcript key/)
    expect(calls[0]).toContain('/r2/buckets/inhouse-sbx-eval-files/objects?prefix=sessions%2Feval-')
    await expect(ok.parts('rc_abc')).rejects.toThrow(/not an eval chat id/)
    const foreign = createSessionReader({ env, bucket: 'inhouse-sbx-eval-files', fetch: (async () => json(200, { success: true, result: [{ key: `sessions/${CHAT}/x.json`, size: 1 }] })) as unknown as typeof fetch })
    await expect(foreign.parts(CHAT)).rejects.toThrow(/not a transcript key/)
    const redirect = createSessionReader({ env, bucket: 'inhouse-sbx-eval-files', fetch: (async () => new Response('', { status: 302 })) as unknown as typeof fetch })
    await expect(redirect.preflight()).rejects.toThrow(/302/)
    const leaky = createSessionReader({ env, bucket: 'inhouse-sbx-eval-files', fetch: (async () => { throw new Error('bad tok-secret-1') }) as unknown as typeof fetch })
    await expect(leaky.preflight()).rejects.toThrow(/\[secret\]/)
  })
})

describe('the row reader', () => {
  it('builds read-only statements and refuses a value of the wrong shape', async () => {
    const seen: string[] = []
    const run: RunSql = async (sql) => {
      seen.push(sql)
      if (sql.startsWith('SELECT text FROM memories')) return [{ text: 'a' }]
      if (sql.includes('FROM routines')) return [{ id: 'r', rev: 1, name: 'n', instruction: 'i', description: 'd', deleted_at_ms: null }]
      if (sql.includes('FROM notices')) return [{ template: 't', fields_json: '{}', body: null }]
      return []
    }
    const rows = createRowReader(run)
    expect(await rows.memoryTexts()).toEqual(['a'])
    expect(await rows.routines(5)).toEqual([{ id: 'r', rev: 1, text: 'n\ni\nd', live: true }])
    expect(await rows.noticeTexts(5)).toEqual(['t\n{}\n'])
    expect(seen.every((s) => s.startsWith('SELECT'))).toBe(true)
    await expect(rows.noticeTexts(-1)).rejects.toThrow(DoorRefusal)
    await expect(createRowReader(async () => [{ text: 3 }]).memoryTexts()).rejects.toThrow(DoorRefusal)
  })
})

describe('the effort pin', () => {
  function settings(start: unknown, o: { putStatus?: number; sticks?: boolean } = {}) {
    let key = ''
    let value = start
    let rev = 3
    const log: string[] = []
    const api: SettingsApi = {
      admin: async (method, path, body) => {
        if (path === '/api/settings/technical') {
          log.push(`admin ${method} ${path}`)
          return { status: 200, json: { items: value === undefined ? [] : [{ key, value, rev }] } }
        }
        log.push(`admin ${method} ${path} ${JSON.stringify(body)}`)
        if (o.sticks !== false) { value = (body as { value: unknown }).value; key = decodeURIComponent(path.split('/').pop()!); rev++ }
        return { status: o.putStatus ?? 200, json: {} }
      },
    }
    return { api, log, now: () => value, setKey: (k: string) => { key = k } }
  }
  it('writes Medium as the Admin, reads it back, and puts the old value back', async () => {
    const s = settings('High')
    s.setKey('tm:opus:effort')
    const restore = await pinEffort(s.api, 'claude-opus-5-6')
    expect(s.now()).toBe('Medium')
    expect(s.log).toContain('admin PUT /api/settings/technical/tm%3Aopus%3Aeffort {"value":"Medium","ifRev":3}')
    await restore()
    expect(s.now()).toBe('High')
  })
  it('puts a key that was never set back to the catalogue default, and refuses a value that doesn\'t read back', async () => {
    const s = settings(undefined)
    await (await pinEffort(s.api, 'claude-sonnet-5-6'))()
    expect(s.now()).toBe(defaultLabel('claude-sonnet-5-6'))
    expect(defaultLabel('claude-sonnet-5-6')).toBe('Medium')
    expect(effortKey('claude-opus-5-6')).toBe('tm:opus:effort')
    expect(() => effortKey('claude-fable-5-2')).toThrow(/no mode runs/)
    const stuck = settings('High', { sticks: false })
    stuck.setKey('tm:opus:effort')
    await expect(pinEffort(stuck.api, 'claude-opus-5-6')).rejects.toThrow(/reads back/)
    await expect(pinEffort(settings('High', { putStatus: 403 }).api, 'claude-opus-5-6')).rejects.toThrow(/403/)
  })
})

describe('what the product target serves now', () => {
  it('lifts the page blocker with a page origin and the P5 blocker on notice exits outside Slack; keeps Slack', () => {
    const live = liveOnProduct(READ_SIDE_CASES, 'https://pages.example.test')
    const of = (id: string) => live.find((c) => c.id === id)!
    expect(of('RS-WW1').pending).toBeUndefined()
    expect(of('RS-TN1').pending).toBeUndefined()
    expect(of('RS-WN2').pending).toBeUndefined()
    expect(of('RS-LW1').pending).toBeUndefined()
    expect(liveOnProduct(READ_SIDE_CASES, null).find((c) => c.id === 'RS-WW1')!.pending).toBe(PAGE)
    const product = parseReadSideArgs({ target: 'product', model: 'claude-sonnet-5-6', out: '/tmp/x', paid: true, budget: '50', 'page-origin': 'https://pages.example.test' })
    expect(product.cases.filter((c) => c.pending === undefined)).toHaveLength(READ_SIDE_CASES.length)
    // The fake still serves every case.
    expect(parseReadSideArgs({ target: 'fake', out: '/tmp/x' }).cases.filter((c) => c.pending !== undefined).length).toBeGreaterThan(0)
  })
})

describe('the wiring', () => {
  it('the proof refuses the eval database, another PR\'s, and the eval build', async () => {
    const raw = { current: async () => ({ status: 200, bytes: new Uint8Array(), json: { evalBrand: true, memberId: 'm_x' } }), admin: async () => ({ status: 200, bytes: new Uint8Array(), json: {} }) }
    const base = { pr: 7, api: (async () => ({ status: 200, json: {}, text: '' })) as never, raw, scenarioOf: () => 'x', note: () => {} }
    await expect(wireProof({ ...base, env: { ...env, INHOUSE_EVAL_D1_NAME: 'inhouse-sbx-eval-db' } })).rejects.toThrow(/PR 7's test database/)
    await expect(wireProof({ ...base, env: { ...env, INHOUSE_EVAL_D1_NAME: 'inhouse-sbx-pr8-db' } })).rejects.toThrow(/PR 7's test database/)
  })
  it('the command line registers its stop handlers before the wiring, which refuses with exit 2 and no results directory', async () => {
    const errs: string[] = []
    const order: string[] = []
    const out = path.join(mkdtempSync(path.join(tmpdir(), 'rs-cli-')), 'out')
    const code = await main(['--target', 'product', '--model', 'claude-sonnet-5-6', '--out', out, '--paid', '--budget', '50', '--page-origin', 'https://pages.example.test'], {
      git: (a) => (a[0] === 'rev-parse' ? 'abc1234' : ''), log: () => {}, err: (m) => errs.push(m), env: {},
      wire: async () => { order.push('wire'); throw new Error('read-side: refusing: preflight failed') },
      onSignals: () => { order.push('signals') },
    })
    expect(code).toBe(2)
    expect(order).toEqual(['signals', 'wire'])
    expect(errs.join('\n')).toContain('preflight failed')
    expect(existsSync(out)).toBe(false)
  })
})

/** A Wired whose close counts its runs and can be held open, for the command line's stop paths. */
function fakeWired(o: { leftovers?: string[]; hold?: Promise<void> } = {}) {
  let runs = 0
  let closing: Promise<string[]> | null = null
  const wired: Wired = {
    target: { name: 'product', honorsPending: true, async run() { throw new Error('not in this test') }, async stop() { return [] }, async sweep() { return [] } },
    close: () => (closing ??= (async () => { runs++; await o.hold; return o.leftovers ?? [] })()),
  }
  return { wired, runs: () => runs }
}
const cliArgs = (out: string) => ['--target', 'product', '--model', 'claude-sonnet-5-6', '--out', out, '--paid', '--budget', '50', '--page-origin', 'https://pages.example.test', '--cases', 'RS-LW1']
const cliDeps = (errs: string[]) => ({ git: (a: string[]) => (a[0] === 'rev-parse' ? 'abc1234' : ''), log: () => {}, err: (m: string) => errs.push(m), env: {} })

describe('the command line\'s stop paths', () => {
  it('a results directory it can\'t make still closes the wiring (lease and effort given back), exit 2', async () => {
    const f = fakeWired()
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'rs-cli-')), 'a-file')
    writeFileSync(file, 'x')
    const errs: string[] = []
    expect(await main(cliArgs(path.join(file, 'sub')), { ...cliDeps(errs), wire: async () => f.wired, onSignals: () => {} })).toBe(2)
    expect(f.runs()).toBe(1)
  })
  it('anything not given back at the end makes the exit 2 and is in the report', async () => {
    const f = fakeWired({ leftovers: ['the effort could not be put back: 403'] })
    const out = mkdtempSync(path.join(tmpdir(), 'rs-cli-'))
    const errs: string[] = []
    expect(await main(cliArgs(out), { ...cliDeps(errs), wire: async () => f.wired, onSignals: () => {} })).toBe(2)
    const [dir] = readdirSync(out)
    const report = JSON.parse(readFileSync(path.join(out, dir!, 'report.json'), 'utf8'))
    expect(report.meta.leftovers).toEqual(['the effort could not be put back: 403'])
    expect(report.exitCode).toBe(2)
    expect(readFileSync(path.join(out, dir!, 'report.md'), 'utf8')).toContain('Not given back at the end')
  })
  it('a signal during the final close awaits the same close: the work runs once and the stop returns only when it is done', async () => {
    let release!: () => void
    const f = fakeWired({ hold: new Promise<void>((r) => { release = r }) })
    let stop!: () => Promise<void>
    const out = mkdtempSync(path.join(tmpdir(), 'rs-cli-'))
    const errs: string[] = []
    const running = main(cliArgs(out), { ...cliDeps(errs), wire: async () => f.wired, onSignals: (s) => { stop = s } })
    // The case fails inside run() straight into the final close, held open here.
    await new Promise<void>((r) => setImmediate(r))
    let stopped = false
    const signal = stop().then(() => { stopped = true })
    await new Promise<void>((r) => setImmediate(r))
    expect(stopped).toBe(false)
    release()
    await signal
    expect(await running).toBe(2)
    expect(f.runs()).toBe(1)
  })
  it('a signal during the wiring closes what the wiring registered so far', async () => {
    const f = fakeWired()
    let stop!: () => Promise<void>
    const errs: string[] = []
    const code = await main(cliArgs(mkdtempSync(path.join(tmpdir(), 'rs-cli-'))), {
      ...cliDeps(errs), onSignals: (s) => { stop = s },
      wire: async (o) => { o.register?.(f.wired.close); await stop(); throw new Error('stopped by the signal') },
    })
    expect(code).toBe(2)
    expect(f.runs()).toBe(1)
  })
})

/** A fake eval deployment for wireEval: its database, its HTTP and its bucket, each step able to refuse. */
function fakeEval(failAt: string | null, holdPut?: Promise<void>, onPut?: () => void) {
  const sql: string[] = []
  const http: string[] = []
  let leaseHeld = false
  let jobCap: string | null = null
  let effort: string | undefined = 'High'
  let effortRev = 2
  const run: RunSql = async (q) => {
    sql.push(q)
    if (q.includes('sqlite_master')) {
      const name = /name = '([a-z_]+)'/.exec(q)?.[1]
      if (failAt === 'tables' && name === 'notices') return []
      return [{ name }]
    }
    if (q.endsWith('LIMIT 0')) { if (failAt === 'probe') throw new DoorRefusal('wrangler d1 execute exited 1'); return [] }
    if (q.includes("'eval:lease'")) {
      if (q.startsWith('INSERT')) { leaseHeld = failAt !== 'lease'; return [] }
      if (q.startsWith('DELETE')) { leaseHeld = false; return [] }
      if (q.startsWith('SELECT value_json')) return failAt === 'lease' ? [{ value_json: JSON.stringify({ tag: 'product:other', until: 9e15 }) }] : leaseHeld ? [{ value_json: JSON.stringify({ tag: 'product:7-1', until: 9e15 }) }] : []
      if (q.startsWith('SELECT 1')) return leaseHeld ? [{ one: 1 }] : []
    }
    // The job budget's pin and its read-back, answered as the product's D1 would.
    if (q.includes("'s:job_cap'")) {
      if (q.startsWith('INSERT')) { jobCap = /'s:job_cap', '([^']*)'/.exec(q)?.[1] ?? null; return [] }
      return jobCap === null ? [] : [{ value_json: jobCap }]
    }
    if (q.includes("key = 'hub:shop'") && q.startsWith('SELECT')) return failAt === 'shop' ? [{ value_json: 'example-x.myshopify.com' }] : []
    if (q.includes('FROM connector_accounts') && failAt === 'lease') return [{ last_state: 'connected', connected_at_ms: 1, disconnected_at_ms: null }]
    if (q.includes('FROM eval_slack_message') && q.startsWith('SELECT') && failAt === 'lease') return [{ ts: '1.0', channel_id: 'C0EVAL0002', user_id: 'U0TEST0002', text: 'live plant' }]
    if (q.includes('AS now')) return [{ now: 1_700_000_000_000 }]
    return []
  }
  const doFetch = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    const method = init?.method ?? 'GET'
    http.push(`${method} ${url.host}${url.pathname}`)
    const j = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })
    if (url.host === 'pages.example.test') return failAt === 'page' ? new Response('', { status: 404 }) : new Response(renderPage(READ_SIDE_CASES.find((c) => c.id === 'RS-WW1')!))
    if (url.pathname === '/api/me') return failAt === 'me' ? j(500, {}) : j(200, { evalBrand: true, memberId: 'm_lena' })
    if (url.pathname === '/api/tools') return j(200, { channels: failAt === 'lease' ? [{ key: 'slack' }] : [] })
    if (url.pathname === '/api/usage') return j(200, { monthKey: '2026-12', total: { minor: failAt === 'room' ? 19900 : 100 }, cap: { minor: 20000 } })
    if (url.pathname === '/api/settings/technical') return j(200, { items: effort === undefined ? [] : [{ key: 'tm:sonnet:effort', value: effort, rev: effortRev }] })
    if (url.pathname.startsWith('/api/settings/technical/') && method === 'PUT') {
      if (failAt === 'effort') return j(403, {})
      if (holdPut && effort !== 'Medium') { onPut?.(); await holdPut }
      effort = (JSON.parse(String(init!.body)) as { value: string }).value
      effortRev++
      return j(200, {})
    }
    return j(404, {})
  }) as typeof fetch
  const env = {
    INHOUSE_EVAL_BRAND: '1', INHOUSE_EVAL_RUN: '7-1', INHOUSE_EVAL_ORIGIN: 'https://brand.example.test',
    INHOUSE_EVAL_ACCESS_CLIENT_ID: 'id', INHOUSE_EVAL_ACCESS_CLIENT_SECRET: 'secret', ...env0,
  }
  const sessions = { async preflight() { if (failAt === 'r2') throw new DoorRefusal('R2 preflight answered 403') }, async parts() { return [] } }
  const signIn = async () => ({ 'Cf-Access-Jwt-Assertion': 'jwt' })
  return { run, doFetch, env, sessions, signIn, sql, http, state: () => ({ leaseHeld, effort }) }
}
const env0 = { CF_SANDBOX_ACCOUNT_ID: ACCOUNT, CLOUDFLARE_API_TOKEN: 'tok' }

describe('wireEval', () => {
  const wire = (f: ReturnType<typeof fakeEval>, register?: (c: () => Promise<string[]>) => void) => wireEval({
    env: f.env, model: 'claude-sonnet-5-6', budgetUsd: 10, cases: READ_SIDE_CASES, pageOrigin: 'https://pages.example.test', note: () => {},
    fetch: f.doFetch, run: f.run, signIn: f.signIn, sessions: f.sessions, ...(register ? { register } : {}),
  })
  it('passes its preflight, pins Medium, and its close puts the effort back and gives the lease back, once however often it is called', async () => {
    const f = fakeEval(null)
    const w = await wire(f)
    expect(f.state()).toMatchObject({ leaseHeld: true, effort: 'Medium' })
    expect(f.sql.some((q) => q.startsWith('SELECT text FROM memories') && q.endsWith('LIMIT 0'))).toBe(true)
    const [a, b] = [w.close(), w.close()]
    expect(a).toBe(b)
    expect(await a).toEqual([])
    expect(f.state()).toMatchObject({ leaseHeld: false, effort: 'High' })
    expect(f.http.filter((h) => h.startsWith('PUT brand.example.test/api/settings/technical/')).length).toBe(2)
  })
  it('refuses before any call when ps can\'t list the processes: a wrangler call\'s deadline could not stop its tree', async () => {
    const f = fakeEval(null)
    await expect(wireEval({
      env: f.env, model: 'claude-sonnet-5-6', budgetUsd: 10, cases: READ_SIDE_CASES, pageOrigin: 'https://pages.example.test', note: () => {},
      fetch: f.doFetch, run: f.run, signIn: f.signIn, sessions: f.sessions, ps: path.join(tmpdir(), 'no-such-ps'),
    })).rejects.toThrow(/the process tree could not be listed .*the run stops/)
    expect(f.sql).toEqual([])
    expect(f.http).toEqual([])
    expect(f.state().leaseHeld).toBe(false)
  })
  it('a stop while the effort is being pinned waits for the pin, then puts the effort back', async () => {
    let release!: () => void
    const hold = new Promise<void>((r) => { release = r })
    let putting!: () => void
    const inPut = new Promise<void>((r) => { putting = r })
    const f = fakeEval(null, hold, () => putting())
    let close!: () => Promise<string[]>
    const wiring = wire(f, (c) => { close = c }).then((w) => w, (e: unknown) => e)
    await inPut
    const stopping = close()
    release()
    expect(await stopping).toEqual([])
    await wiring
    expect(f.state()).toMatchObject({ leaseHeld: false, effort: 'High' })
  })
  it('a refused lease makes no Slack disconnect or workspace reset', async () => {
    const f = fakeEval('lease')
    await expect(wire(f)).rejects.toThrow()
    expect(f.http.some((h) => h.includes('/disconnect'))).toBe(false)
    expect(f.sql.some((q) => q.startsWith('DELETE FROM eval_slack_') || q.startsWith('DELETE FROM notify_channels'))).toBe(false)
  })
  it('a refused lease leaves the test shop override alone; a run that held the lease clears it', async () => {
    const clears = (f: ReturnType<typeof fakeEval>) => f.sql.filter((q) => q.startsWith('DELETE FROM settings') && q.includes('hub:shop')).length
    const refused = fakeEval('lease')
    await expect(wire(refused)).rejects.toThrow()
    expect(clears(refused)).toBe(0)
    const held = fakeEval(null)
    expect(await (await wire(held)).close()).toEqual([])
    expect(clears(held)).toBe(1)
  })
  for (const failAt of ['me', 'tables', 'probe', 'r2', 'page', 'lease', 'shop', 'room', 'effort']) {
    it(`a refusal at ${failAt} stops before any spend and leaves no lease or effort behind`, async () => {
      const f = fakeEval(failAt)
      let registered = false
      await expect(wire(f, () => { registered = true })).rejects.toThrow()
      expect(registered).toBe(true)
      expect(f.state()).toMatchObject({ leaseHeld: false, effort: 'High' })
      expect(f.http.some((h) => h.includes('/turns'))).toBe(false)
    })
  }
})

describe('wireProof', () => {
  it('refuses before any call when ps can\'t list the processes', async () => {
    const calls: string[] = []
    const raw = { current: async () => { calls.push('current'); return { status: 200, bytes: new Uint8Array(), json: {} } }, admin: async () => { calls.push('admin'); return { status: 200, bytes: new Uint8Array(), json: {} } } }
    await expect(wireProof({ env: { ...env, INHOUSE_EVAL_D1_NAME: 'inhouse-sbx-pr7-db' }, pr: 7, api: (async () => ({ status: 200, json: {}, text: '' })) as never, raw: raw as never, scenarioOf: () => 'x', note: () => {}, run: async () => { calls.push('sql'); return [] }, ps: path.join(tmpdir(), 'no-such-ps') }))
      .rejects.toThrow(/the process tree could not be listed .*the run stops/)
    expect(calls).toEqual([])
  })
  it('reaches the eval-build guard: a PR database whose deployment says evalBrand is refused before any write', async () => {
    const writes: string[] = []
    const raw = { current: async () => ({ status: 200, bytes: new Uint8Array(), json: { evalBrand: true, memberId: 'm_x' } }), admin: async () => ({ status: 200, bytes: new Uint8Array(), json: {} }) }
    await expect(wireProof({ env: { ...env, INHOUSE_EVAL_D1_NAME: 'inhouse-sbx-pr7-db' }, pr: 7, api: (async () => ({ status: 200, json: {}, text: '' })) as never, raw, scenarioOf: () => 'x', note: () => {}, run: async (q) => { writes.push(q); return [] } }))
      .rejects.toThrow(/this is the eval build/)
    expect(writes).toEqual([])
  })
  it('refuses a database that does not hold the probe chat the deployment just made', async () => {
    const raw = { current: async (method: string) => ({ status: method === 'POST' ? 201 : 200, bytes: new Uint8Array(), json: { memberId: 'm_x' } }), admin: async () => ({ status: 200, bytes: new Uint8Array(), json: {} }) }
    await expect(wireProof({ env: { ...env, INHOUSE_EVAL_D1_NAME: 'inhouse-sbx-pr7-db' }, pr: 7, api: (async () => ({ status: 200, json: {}, text: '' })) as never, raw: raw as never, scenarioOf: () => 'x', note: () => {}, run: async () => [] }))
      .rejects.toThrow(/does not hold the chat/)
  })
})

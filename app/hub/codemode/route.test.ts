// code_run through the registry. The counters are
// the real SignIn core's (bumpCounter) over the in-memory store with a pinned clock; the Dynamic Worker is a stand-in
// (the workers project runs the real one). Failure modes:
// - the 51st script of a run or the 301st of a UTC day loads a worker, or the cap's message is lost on the way out;
// - the day doesn't reset at UTC midnight, or a server-scope call escapes the day's count;
// - a run id shaped like a day key spends the day's budget;
// - a paused or unconfigured Shopify still lists or runs the tool;
// - a log line carries the code, or a script failure turns into a tool error the model can't read;
// - code mode missing for a brand with a trusted connection but no ready Shopify, or listed for an untrusted one
//   only; or, run without Shopify, a script's `shop.graphql` reaching the Shopify account.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildRegistry, callReadyTool, listReadyTools, type ConnectionReads, type ConnectionReadTool, type ReadyGatewayDeps, type Readiness } from '../registry/registry'
import type { CallerScope, HubResult } from '../index/contract'
import { shopifyConnector } from '../packs/ecommerce-shopify/route'
import { harness, type Harness } from '../signin/testing/kit'
import { codeModeConnector, utcDay } from './route'
import { DAY_CAP, DAY_CAP_MESSAGE, RUN_CAP, RUN_CAP_MESSAGE } from './caps'
import type { CodeMode, CodeModeOutcome } from './types'

// The last two wait on a permission this store hasn't given: listed all the same, each saying which one it needs.
const STORE_TOOLS = ['orders_search', 'order_get', 'order_tracking_get', 'refunds_search', 'returns_search', 'products_search', 'inventory_levels_get', 'product_get', 'collections_search', 'collection_get', 'discounts_search', 'disputes_search', 'analytics_query']
const runScope = (runId: string): CallerScope => ({ kind: 'run', runId, principalId: 'p-1', requestId: 'r-1' })
const serverScope: CallerScope = { kind: 'server', job: 'morning-check', requestId: 'r-1' }
const CODE = 'const r = await shop.graphql("{ shop { currencyCode } }"); return r.data'
/** 2026-11-21 23:59:00 UTC: one minute before the day turns. */
const LATE_MS = Date.UTC(2026, 10, 21, 23, 59, 0)

type World = { h: Harness; runs: string[]; readiness: Readiness; configured: boolean; deps: ReadyGatewayDeps; outcome: CodeModeOutcome }

function world(): World {
  const h = harness({ clock: { ms: LATE_MS - 60 * 60_000 } })
  const w = { h, runs: [] as string[], readiness: { ready: true } as Readiness, configured: true, outcome: { outcome: 'ok', result: { n: 1 }, calls: 1, bytes: 10, ms: 5, carried: [] } as CodeModeOutcome } as World
  const codemode: CodeMode = {
    bumpCounter: (key, limit, ttl) => h.core.bumpCounter(key, limit, ttl),
    run: async code => {
      w.runs.push(code)
      return w.outcome
    },
  }
  w.deps = {
    registry: buildRegistry([shopifyConnector, codeModeConnector]),
    isConfigured: () => w.configured,
    shopifyFor: () => ({ graphql: async () => ({ ok: true, value: { data: null } }) }),
    nowMs: () => h.clock.ms,
    isReady: async () => w.readiness,
    codemode,
  }
  return w
}

const call = (w: World, scope: CallerScope, code = CODE) => callReadyTool(w.deps, scope, 'code_run', { code })
let lines: string[] = []
beforeEach(() => {
  lines = []
  vi.spyOn(console, 'log').mockImplementation((s: unknown) => void lines.push(String(s)))
})
afterEach(() => vi.restoreAllMocks())

describe('code_run: the module', () => {
  it('registers beside the reads with the shopify id, account and scopes', async () => {
    const w = world()
    const t = w.deps.registry.tools.get('code_run')!
    expect(t.connector.id).toBe('shopify')
    expect(t.connector.accountId).toBe('shopify:store')
    expect(t.description.length).toBeLessThanOrEqual(1024)
    expect(t.inputSchema).toMatchObject({ type: 'object', additionalProperties: false, required: ['code'] })
    const listed = (await listReadyTools(w.deps)).map(x => x.name)
    expect(listed.sort()).toEqual([...STORE_TOOLS, 'code_run', 'code_describe'].sort())
    expect(new Set((await listReadyTools(w.deps)).map(x => x.connector))).toEqual(new Set(['shopify']))
  })

  it('pausing Shopify hides and refuses it with the reads; unconfigured lists neither', async () => {
    const w = world()
    w.readiness = { ready: false, code: 'paused' }
    expect(await listReadyTools(w.deps)).toEqual([])
    expect(await call(w, runScope('run-1'))).toMatchObject({ ok: false, error: { code: 'paused' } })
    expect(await callReadyTool(w.deps, runScope('run-1'), 'orders_search', {})).toMatchObject({ ok: false, error: { code: 'paused' } })
    w.readiness = { ready: true }
    w.configured = false
    expect(await listReadyTools(w.deps)).toEqual([])
    expect(await call(w, runScope('run-1'))).toMatchObject({ ok: false, error: { code: 'not_configured' } })
    expect(w.runs).toEqual([])
  })

  it('without code mode wired it is not_configured and loads nothing', async () => {
    const w = world()
    delete w.deps.codemode
    expect(await call(w, runScope('run-1'))).toMatchObject({ ok: false, error: { code: 'not_configured' } })
  })

  it('bad input is invalid_args before any counter', async () => {
    const w = world()
    for (const args of [{}, { code: '' }, { code: 'x'.repeat(20_001) }, { code: 'return 1', extra: 1 }]) {
      expect(await callReadyTool(w.deps, runScope('run-1'), 'code_run', args)).toMatchObject({ ok: false, error: { code: 'invalid_args' } })
    }
    expect([...w.h.store.map.keys()].filter(k => k.startsWith('cm:'))).toEqual([])
  })
})

describe('code_run: how its reads went rides beside the answer', () => {
  it('names them outside data, which stays as it was', async () => {
    const w = world()
    w.deps.shopifyFor = () => ({ graphql: async () => ({ ok: false, error: { code: 'internal', message: 'x' } }) })
    w.deps.codemode = {
      bumpCounter: w.deps.codemode!.bumpCounter,
      run: async (_code, api) => {
        await api.graphql('{ shop { name } }').catch(() => {})
        return { outcome: 'ok', result: 'none', calls: api.calls, bytes: api.bytes, ms: 1, carried: [] }
      },
    }
    expect(await call(w, runScope('run-1'))).toEqual({ ok: true, value: { data: { result: 'none', calls: 1, ms: 1 }, failedReads: { failed: [expect.stringMatching(/^graphql:/)], worked: [] } } })
  })
})

describe('S-25: code mode with a trusted connection and no ready Shopify', () => {
  /** A connections half listing `tools` (trusted or not), each read answering at once. */
  const connections = (tools: ConnectionReadTool[]): ConnectionReads => ({
    list: async name => tools.filter(t => name === undefined || t.name === name),
    call: async () => ({ ok: true, value: { texts: ['n'], dropped: 0 } }),
  })
  const notes = (trusted: boolean): ConnectionReadTool => ({ name: 'desk_notes_search', accountId: 'mcp:desk', trusted, description: 'Search notes.', inputSchema: { type: 'object' } })
  /** A world whose script calls `shop.graphql` once and returns what it answered; Shopify's own client counts its calls. */
  function scripted(trusted: boolean) {
    const w = world()
    let shopifyCalls = 0
    w.deps.shopifyFor = () => ({ graphql: async () => (shopifyCalls++, { ok: true, value: { data: { shop: 1 } } }) })
    w.deps.connections = connections([notes(trusted)])
    w.deps.codemode = {
      bumpCounter: w.deps.codemode!.bumpCounter,
      run: async (_code, api) => {
        const got = await api.graphql('{ shop { name } }').then(() => 'reached', (e: Error) => e.message)
        return { outcome: 'ok', result: got, calls: api.calls, bytes: api.bytes, ms: 1, carried: [] }
      },
    }
    return { w, shopifyCalls: () => shopifyCalls }
  }

  for (const [state, set] of [
    ['unconfigured', (w: World) => void (w.configured = false)],
    ['paused', (w: World) => void (w.readiness = { ready: false, code: 'paused' })],
  ] as const) {
    it(`Shopify ${state}: code_run and code_describe are listed (the six aren't) and run; shop.graphql refuses with Shopify's code`, async () => {
      const { w, shopifyCalls } = scripted(true)
      set(w)
      const code = state === 'paused' ? 'paused' : 'not_configured'
      expect((await listReadyTools(w.deps)).map(t => t.name).sort()).toEqual(['code_describe', 'code_run', 'desk_notes_search'])
      expect((await listReadyTools(w.deps, { name: 'code_run' })).map(t => t.name)).toEqual(['code_run'])
      const r = await call(w, runScope('run-1'))
      expect(r).toMatchObject({ ok: true, value: { data: { result: expect.stringMatching(new RegExp(`^${code}: `)), calls: 1 } } })
      expect(shopifyCalls()).toBe(0)
      // The six stay refused with Shopify's own code.
      expect(await callReadyTool(w.deps, runScope('run-1'), 'orders_search', {})).toMatchObject({ ok: false, error: { code } })
      // The run's cap still counts these scripts (one so far).
      expect([...w.h.store.map.keys()].some(k => k.startsWith('cm:run:run-1'))).toBe(true)
    })
  }

  it('only an untrusted connection: hidden and refused with Shopify\'s code, nothing run', async () => {
    const { w } = scripted(false)
    w.readiness = { ready: false, code: 'paused' }
    expect((await listReadyTools(w.deps)).map(t => t.name)).toEqual(['desk_notes_search'])
    expect(await listReadyTools(w.deps, { name: 'code_run' })).toEqual([])
    expect(await call(w, runScope('run-1'))).toMatchObject({ ok: false, error: { code: 'paused' } })
    expect([...w.h.store.map.keys()].filter(k => k.startsWith('cm:'))).toEqual([])
  })

  it('without Shopify set up, a code_run asks the connections once and the counter object twice, nothing else', async () => {
    const { w } = scripted(true)
    w.configured = false
    const asked = { list: [] as (string | undefined)[], ready: 0, bumps: [] as string[] }
    const inner = w.deps.connections!
    w.deps.connections = { ...inner, list: async name => (asked.list.push(name), inner.list(name)) }
    w.deps.isReady = async () => (asked.ready++, w.readiness)
    const bump = w.deps.codemode!.bumpCounter
    w.deps.codemode = { ...w.deps.codemode!, bumpCounter: (key, limit, ttl) => (asked.bumps.push(key.split(':')[0]!), bump(key, limit, ttl)) }
    expect(await call(w, runScope('run-1'))).toMatchObject({ ok: true })
    expect(asked).toEqual({ list: [undefined], ready: 0, bumps: ['run', 'day'] })
  })

  it('with Shopify ready nothing changes: shop.graphql reaches Shopify (the control)', async () => {
    const { w, shopifyCalls } = scripted(true)
    expect(await call(w, runScope('run-1'))).toMatchObject({ ok: true, value: { data: { result: 'reached' } } })
    expect(shopifyCalls()).toBe(1)
    expect((await listReadyTools(w.deps)).map(t => t.name)).toEqual(expect.arrayContaining([...STORE_TOOLS, 'code_run', 'code_describe', 'desk_notes_search']))
  })
})

describe('code_run: results', () => {
  it('a result is { result, calls, ms }; a script failure is a successful result carrying its error', async () => {
    const w = world()
    expect(await call(w, runScope('run-1'))).toEqual({ ok: true, value: { data: { result: { n: 1 }, calls: 1, ms: 5 } } })
    w.outcome = { outcome: 'error', error: 'TypeError: x is not a function', calls: 0, bytes: 0, ms: 2, carried: [] }
    expect(await call(w, runScope('run-1'))).toEqual({ ok: true, value: { data: { error: 'TypeError: x is not a function', calls: 0, ms: 2 } } })
  })

  it('logs one hub_codemode line per run with the hash, never the code', async () => {
    const w = world()
    await call(w, runScope('run-1'), 'return "SECRET_CODE_TEXT"')
    const cm = lines.map(l => JSON.parse(l) as Record<string, unknown>).filter(l => l.event === 'hub_codemode')
    expect(cm).toHaveLength(1)
    expect(cm[0]).toEqual({ event: 'hub_codemode', tool: 'code_run', ms: 5, codeHash: expect.stringMatching(/^[0-9a-f]{12}$/), calls: 1, bytes: 10, outcome: 'ok' })
    expect(lines.join('\n')).not.toContain('SECRET_CODE_TEXT')
  })

  it('the hub_codemode line says whether the run loaded its isolate (cold) or reused a warm one', async () => {
    const w = world()
    const logged = () => lines.map(l => JSON.parse(l) as Record<string, unknown>).filter(l => l.event === 'hub_codemode').at(-1)
    w.outcome = { ...w.outcome, cold: true }
    await call(w, runScope('run-1'))
    expect(logged()).toMatchObject({ outcome: 'ok', ms: 5, cold: true })
    w.outcome = { ...w.outcome, cold: false }
    await call(w, runScope('run-1'))
    expect(logged()).toMatchObject({ outcome: 'ok', ms: 5, cold: false })
  })
})

describe('code_run: caps', () => {
  it(`the ${RUN_CAP}th script of a run runs, the ${RUN_CAP + 1}st is rate_limited with its message and loads nothing`, async () => {
    const w = world()
    for (let i = 1; i <= RUN_CAP; i++) expect((await call(w, runScope('run-1'))).ok, `call ${i}`).toBe(true)
    expect(w.runs).toHaveLength(RUN_CAP)
    const r = (await call(w, runScope('run-1'))) as HubResult<unknown>
    expect(r).toMatchObject({ ok: false, error: { code: 'rate_limited' } })
    if (!r.ok) expect(r.error.message).toContain(RUN_CAP_MESSAGE)
    expect(w.runs).toHaveLength(RUN_CAP)
    const last = JSON.parse(lines.at(-1)!) as Record<string, unknown>
    expect(last).toMatchObject({ event: 'hub_codemode', outcome: 'run_cap', calls: 0 })
    // Another run still has its own budget.
    expect((await call(w, runScope('run-2'))).ok).toBe(true)
  })

  it(`the ${DAY_CAP}th script of a UTC day runs, the ${DAY_CAP + 1}st is refused until midnight, then the count resets`, async () => {
    const w = world()
    w.h.clock.ms = LATE_MS
    for (let i = 0; i < DAY_CAP; i++) {
      // Runs of 50 and server jobs: both count toward the brand's day.
      const scope = i % 7 === 0 ? serverScope : runScope(`run-${Math.floor(i / 40)}`)
      expect((await call(w, scope)).ok, `call ${i + 1}`).toBe(true)
    }
    expect(w.runs).toHaveLength(DAY_CAP)
    const refused = (await call(w, runScope('fresh-run'))) as HubResult<unknown>
    expect(refused).toMatchObject({ ok: false, error: { code: 'rate_limited', retryAfterMs: 60_000 } })
    if (!refused.ok) expect(refused.error.message).toContain(DAY_CAP_MESSAGE)
    expect((await call(w, serverScope)).ok).toBe(false)
    expect(w.runs).toHaveLength(DAY_CAP)
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({ event: 'hub_codemode', outcome: 'daily_cap' })
    // One second before midnight: still refused. At midnight UTC: a new day.
    w.h.clock.ms = Date.UTC(2026, 10, 22) - 1_000
    expect((await call(w, runScope('fresh-run-2'))).ok).toBe(false)
    w.h.clock.ms = Date.UTC(2026, 10, 22)
    expect((await call(w, runScope('fresh-run-3'))).ok).toBe(true)
    expect(w.runs).toHaveLength(DAY_CAP + 1)
  })

  it('a script the run\'s cap refuses never counts toward the day (why the two bumps stay one after the other)', async () => {
    const w = world()
    const day = utcDay(w.h.clock.ms).key
    for (let i = 0; i < RUN_CAP; i++) await call(w, runScope('run-1'))
    for (let i = 0; i < 5; i++) expect(await call(w, runScope('run-1'))).toMatchObject({ ok: false, error: { code: 'rate_limited' } })
    expect(w.h.store.get<{ count: number }>(`cm:day:${day}`)?.count).toBe(RUN_CAP)
  })

  it('a run id shaped like a day or job key never spends that budget', async () => {
    const w = world()
    const day = utcDay(w.h.clock.ms).key
    for (let i = 0; i < RUN_CAP; i++) await call(w, runScope(`day:${day}`))
    for (let i = 0; i < RUN_CAP; i++) await call(w, runScope('job:morning-check'))
    expect((await call(w, serverScope)).ok).toBe(true)
    expect(w.h.store.get<{ count: number }>(`cm:day:${day}`)?.count).toBe(2 * RUN_CAP + 1)
  })
})

describe('bumpCounter (SignIn core)', () => {
  it('counts to the limit, writes nothing past it, expires at its first ttl and sets the alarm by then', async () => {
    const h = harness()
    const t0 = h.clock.ms
    expect(await h.core.bumpCounter('k', 2, 1_000)).toEqual({ ok: true, value: { ok: true, count: 1 } })
    expect(h.alarm.at).toBe(t0 + 1_000)
    h.clock.ms += 500
    expect(await h.core.bumpCounter('k', 2, 1_000)).toEqual({ ok: true, value: { ok: true, count: 2 } })
    expect(await h.core.bumpCounter('k', 2, 1_000)).toEqual({ ok: true, value: { ok: false, count: 2 } })
    expect(h.store.get('cm:k')).toEqual({ count: 2, expiresAtMs: t0 + 1_000 })
    h.clock.ms = t0 + 1_000
    expect(await h.core.bumpCounter('k', 2, 1_000)).toEqual({ ok: true, value: { ok: true, count: 1 } })
    await h.core.alarm()
    h.clock.ms = t0 + 3_000
    await h.core.alarm()
    expect(h.store.get('cm:k')).toBeUndefined()
  })

  it('refuses bad arguments', async () => {
    const h = harness()
    for (const [k, l, t] of [['', 1, 1], ['k', 0, 1], ['k', 1.5, 1], ['k', 1, 0], ['k', 1, 25 * 60 * 60_000], ['k', 1, Number.NaN]] as const) {
      expect(await h.core.bumpCounter(k, l, t)).toMatchObject({ ok: false, error: { code: 'invalid_args' } })
    }
  })
})

describe('utcDay', () => {
  it('names the UTC date and ends at the next UTC midnight', () => {
    expect(utcDay(Date.UTC(2026, 10, 21, 23, 59, 59, 999))).toEqual({ key: '2026-11-21', endsAtMs: Date.UTC(2026, 10, 22) })
    expect(utcDay(Date.UTC(2026, 10, 22))).toEqual({ key: '2026-11-22', endsAtMs: Date.UTC(2026, 10, 23) })
    expect(utcDay(Date.UTC(2026, 11, 31, 12))).toEqual({ key: '2026-12-31', endsAtMs: Date.UTC(2027, 0, 1) })
  })
})

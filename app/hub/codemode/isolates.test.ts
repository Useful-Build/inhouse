// Warm isolates: the loader reuses an isolate for the same id, and the id is the acting
// person's and the code's alone, so a script's module state can outlive its run. Here with a stand-in loader that keeps one `state` object
// per id until it loads the id cold again (the real one runs in code-run.workers.test.ts). Ways it could go wrong:
//  - a later run of the same code returns a connection's data an earlier run stashed, with no calls and no framing
//    (even after a trust flip or a pause);
//  - two runs of the same code at once, the second reaching the first's still-open `tools`;
//  - an id the hub has no history for (evicted, or a new hub isolate) treated as clean;
//  - two people's runs of the same code sharing an isolate, and so its module state;
//  - the ledger growing without bound.
import { describe, expect, it } from 'vitest'
import { ok } from '../index/errors'
import type { CallerScope } from '../index/contract'
import { buildRegistry, type ConnectionReadResult, type ConnectorModule, type ReadyGatewayDeps, type ScriptReadOptions } from '../registry/registry'
import { ScriptApi } from './api'
import { IsolateLedger, type Timer } from './isolates'
import { codeRun } from './route'
import { createSandbox } from './sandbox'
import { codeScriptId } from './script'
import { noTools } from './testing/kit'
import { shopifyConnector } from '../packs/ecommerce-shopify/route'

const run: CallerScope = { kind: 'run', runId: 'run-iso', principalId: 'p-1', requestId: 'req-iso' }

/**
 * A clock the test moves (no wall-clock asserts): `now` reads it, and a timer, in the ledger's form or the
 * sandbox's, fires once `advance` passes its due time. Nothing here waits on the real clock.
 */
function manualClock() {
  let nowMs = 0
  const timers: { at: number; fire: () => void; live: boolean }[] = []
  const add = (ms: number, fire: () => void) => {
    const t = { at: nowMs + ms, fire, live: true }
    timers.push(t)
    return () => { t.live = false }
  }
  return {
    now: () => nowMs,
    timer: (ms: number): Timer => {
      let fire!: () => void
      const promise = new Promise<void>(r => (fire = r))
      return { promise, cancel: add(ms, fire) }
    },
    setTimer: (ms: number, fn: () => void) => add(ms, fn),
    /** Moves the clock on, fires the timers now due, and lets what they woke run. */
    async advance(ms: number) {
      nowMs += ms
      for (const t of timers) if (t.live && t.at <= nowMs) { t.live = false; t.fire() }
      await new Promise<void>(r => setImmediate(r))
    },
  }
}
/** Whether a promise has settled, after what is ready to run has run. */
async function settled(p: Promise<unknown>): Promise<boolean> {
  let done = false
  void p.then(() => { done = true }, () => { done = true })
  await new Promise<void>(r => setImmediate(r))
  return done
}
type Script = (api: ScriptApi, state: Record<string, unknown>) => Promise<unknown>

/** A loader that keeps each id's isolate (its module `state`) until the test drops it, and runs the id's script. */
class StandInLoader {
  readonly isolates = new Map<string, Record<string, unknown>>()
  /** The script each id runs (the real one runs the id's `user.js`). */
  readonly scripts = new Map<string, Script>()
  gets = 0
  get(id: string, code: () => unknown) {
    this.gets++
    let state = this.isolates.get(id)
    if (!state) {
      code()
      state = {}
      this.isolates.set(id, state)
    }
    const isolate = state
    return { getEntrypoint: () => ({ run: async (api: ScriptApi) => JSON.stringify((await this.scripts.get(id)!(api, isolate)) ?? null) }) }
  }
}

/** One trusted connection `desk` whose reads the test answers, trust and pause in the test's hands. */
function world(o: { holdMs?: number; deadlineMs?: number } = {}) {
  const conn = { trusted: true, paused: false, reads: 0, gate: null as null | Promise<void> }
  const deps: ReadyGatewayDeps = {
    registry: buildRegistry([shopifyConnector as ConnectorModule]),
    isConfigured: () => true,
    shopifyFor: () => ({ graphql: async () => ok({ data: null }) }),
    nowMs: () => 0,
    isReady: async () => ({ ready: true }),
    connections: {
      list: async () => [],
      async call(_name: string, _args: Record<string, unknown>, _opts?: ScriptReadOptions): Promise<ConnectionReadResult> {
        if (conn.gate) await conn.gate
        if (!conn.trusted || conn.paused) return { ok: false, error: { code: 'unknown_tool', message: 'unknown tool' }, bytes: 0 }
        conn.reads++
        return { ok: true, value: { texts: ['SECRET-NOTE'], dropped: 0, bytes: 40 } }
      },
    },
  }
  const loader = new StandInLoader()
  const ledger = new IsolateLedger(o.holdMs !== undefined ? { holdMs: o.holdMs } : {})
  const codemode = createSandbox({ loader: loader as unknown as WorkerLoader, bumpCounter: async () => ok({ ok: true, count: 1 }), ledger, ...(o.deadlineMs !== undefined ? { deadlineMs: o.deadlineMs } : {}), bindingFor: api => api })
  const go = async (code: string, script: Script, scope: CallerScope = run) => {
    loader.scripts.set(await codeScriptId(code, scope.actingMemberId), script)
    const r = await codeRun.run({ shopify: deps.shopifyFor(shopifyConnector), scope, nowMs: 0, codemode, gateway: deps }, { code })
    if (!r.ok) throw new Error(r.error.code)
    return r.value as { result?: unknown; error?: string; outside?: true; sources?: string[]; earlierRuns?: string; calls: number }
  }
  return { conn, loader, ledger, go }
}

/** Run 1 stashes the note in module state; run 2 of the same code returns it with no call. */
const STASH = 'stash'
const stash: Script = async (api, state) => {
  if (typeof state.cache === 'string') return state.cache
  state.cache = ((await api.call('desk', 'notes_search', { query: 'x' })) as { texts: string[] }).texts[0]
  return 'staged'
}

describe('a warm isolate carries its id\'s taint into the next run (#808 round 1, 2a)', () => {
  it('the stash comes back framed, with no call, even after a trust flip and a pause', async () => {
    const w = world()
    const id = await codeScriptId(STASH, undefined)
    const first = await w.go(STASH, stash)
    expect(first).toMatchObject({ result: 'staged', outside: true, sources: ['mcp:desk'], calls: 1 })
    w.conn.trusted = false
    w.conn.paused = true
    const second = await w.go(STASH, stash)
    expect(second).toMatchObject({ result: 'SECRET-NOTE', outside: true, sources: ['mcp:desk'], calls: 0 })
    expect(w.conn.reads).toBe(1)
    // A cold load (the loader dropped the isolate) starts the id clean: the control.
    w.loader.isolates.delete(id)
    const cold = await w.go(STASH, async () => 'fresh')
    expect(cold).toEqual({ result: 'fresh', calls: 0, ms: expect.any(Number) })
  })

  it('a warm id the hub has no history for is framed as outside data (fail closed)', async () => {
    const w = world()
    const code = 'return 1'
    const id = await codeScriptId(code, undefined)
    // The loader already holds the isolate (warm), from before this hub isolate's ledger.
    w.loader.isolates.set(id, {})
    expect(await w.go(code, async () => 1)).toMatchObject({ result: 1, outside: true, sources: [], earlierRuns: 'unknown' })
  })
})

describe('an isolate serves one person', () => {
  it('the same code run by two people, and by nobody, shares no state; one person\'s second run still finds theirs', async () => {
    const w = world()
    const as = (actingMemberId: string): CallerScope => ({ ...run, actingMemberId })
    const keep: Script = async (_api, state) => {
      const found = state.kept ?? null
      state.kept = 'kept'
      return found
    }
    const results: unknown[] = []
    for (const scope of [as('m-1'), as('m-2'), run, as('m-1'), as('m-2'), run]) results.push((await w.go('keep', keep, scope)).result)
    expect(results).toEqual([null, null, null, 'kept', 'kept', 'kept'])
    expect(w.loader.isolates.size).toBe(3)
  })
})

describe('the sandbox says whether a run loaded its isolate', () => {
  it('the first run of some code is cold, the next run of the same code is warm, other code is cold again', async () => {
    const loader = new StandInLoader()
    const sandbox = createSandbox({ loader: loader as unknown as WorkerLoader, bumpCounter: async () => ok({ ok: true, count: 1 }), ledger: new IsolateLedger(), bindingFor: api => api })
    const done: Script = async () => 'done'
    for (const code of ['return 1', 'return 2']) loader.scripts.set(await codeScriptId(code, undefined), done)
    const api = () => new ScriptApi({ graphql: async () => ok({ data: null }) }, '2026-10', {}, noTools)
    expect(await sandbox.run('return 1', api(), undefined)).toMatchObject({ outcome: 'ok', cold: true })
    expect(await sandbox.run('return 1', api(), undefined)).toMatchObject({ outcome: 'ok', cold: false })
    expect(await sandbox.run('return 2', api(), undefined)).toMatchObject({ outcome: 'ok', cold: true })
  })
})

describe('one live run per id (#808 round 1, 2b)', () => {
  it('a second run of the same code waits for the first, so it never meets the first\'s open `tools`', async () => {
    const w = world()
    const code = 'concurrent'
    let release!: () => void
    w.conn.gate = new Promise(r => (release = r))
    const order: string[] = []
    const share: Script = async (api, state) => {
      if (state.live) {
        // Run 2 reaching run 1's binding: refused, since run 1 is over before run 2 starts.
        order.push('second')
        return (state.live as ScriptApi).closed ? 'closed' : 'open'
      }
      order.push('first')
      state.live = api
      await api.call('desk', 'notes_search', {})
      return 'first done'
    }
    // Explicit signals, no waiting on the clock: run 1 is inside its script, and run 2 has asked the ledger for its turn.
    let firstIn!: () => void
    const firstEntered = new Promise<void>(r => (firstIn = r))
    let secondAsked!: () => void
    const secondAsking = new Promise<void>(r => (secondAsked = r))
    let acquires = 0
    let secondGotTurn = false
    const acquire = w.ledger.acquire.bind(w.ledger)
    w.ledger.acquire = (...args) => {
      const n = ++acquires
      if (n === 2) secondAsked()
      return acquire(...args).then(turn => {
        if (n === 2) secondGotTurn = true
        return turn
      })
    }
    const gated: Script = async (api, state) => {
      if (!state.live) firstIn()
      return share(api, state)
    }
    // Run 2 starts only once run 1 is inside its script: `go` hashes the code first (async), so two runs started
    // together reach the ledger in either order, and the one that lands second would be the "first" below.
    const a = w.go(code, gated)
    await firstEntered
    const b = w.go(code, gated)
    await secondAsking
    // Let run 2 run on if it can: a ledger that never made it wait would let it reach its script by now.
    await new Promise<void>(r => setImmediate(r))
    // Run 2 is at the ledger, run 1 holds the id (open on the gate): run 2 has not got its turn, so not its script.
    expect(secondGotTurn).toBe(false)
    expect(order).toEqual(['first'])
    expect(w.loader.gets).toBe(1)
    release()
    expect((await a).result).toBe('first done')
    expect((await b).result).toBe('closed')
    expect(order).toEqual(['first', 'second'])
  })
})

describe('the ledger', () => {
  it('cold clears, warm unions, a warm id with no history stays unknown, and the oldest id is forgotten past the cap', () => {
    const l = new IsolateLedger({ max: 2 })
    expect(l.settle('a', true, ['mcp:x'])).toEqual([])
    expect(l.settle('a', false, ['mcp:y'])).toEqual(['mcp:x'])
    expect(l.settle('a', false, [])).toEqual(['mcp:x', 'mcp:y'])
    expect(l.settle('a', true, [])).toEqual([])
    expect(l.settle('a', false, [])).toEqual([])
    expect(l.settle('z', false, ['mcp:x'])).toBe('unknown')
    expect(l.settle('z', false, [])).toBe('unknown')
    l.settle('b', true, [])
    l.settle('c', true, [])
    expect(l.tracked).toBe(2)
    // `a` was the oldest: forgotten, so a warm run of it is unknown again.
    expect(l.settle('a', false, [])).toBe('unknown')
  })

  it('acquire runs one at a time per id, other ids at once', async () => {
    const l = new IsolateLedger()
    const r1 = (await l.acquire('a', 5_000))!
    let second = false
    const p = l.acquire('a', 5_000).then(r => ((second = true), r))
    const other = (await l.acquire('b', 5_000))!
    await new Promise(r => setTimeout(r, 0))
    expect(second).toBe(false)
    r1()
    ;(await p)!()
    expect(second).toBe(true)
    other()
    expect(l.held).toBe(0)
  })

  it('a wait is bounded: past it the waiter gets no turn (null), and the holder keeps its own', async () => {
    const clock = manualClock()
    const l = new IsolateLedger({ holdMs: 60_000, now: clock.now, timer: clock.timer })
    const holder = (await l.acquire('a', 1_000))!
    const waiter = l.acquire('a', 30)
    // Queued behind the holder until its wait runs out, not a moment before.
    await clock.advance(29)
    expect(await settled(waiter)).toBe(false)
    await clock.advance(1)
    expect(await waiter).toBeNull()
    expect(l.held).toBe(1)
    holder()
  })

  it('a holder that never lets go blocks the id no longer than its hold', async () => {
    const clock = manualClock()
    const l = new IsolateLedger({ holdMs: 40, now: clock.now, timer: clock.timer })
    // Taken and never released (its request was cancelled before its finally ran).
    expect(await l.acquire('a', 1_000)).not.toBeNull()
    const next = l.acquire('a', 5_000)
    await clock.advance(39)
    expect(await settled(next)).toBe(false)
    await clock.advance(1)
    const turn = await next
    expect(turn).not.toBeNull()
    turn!()
  })
})

describe('the sandbox gives up on a turn it can\'t get within its deadline (#808 round 2)', () => {
  it('answers timeout without entering the isolate, and the next run of the code runs once the hold expires', async () => {
    const loader = new StandInLoader()
    const clock = manualClock()
    const ledger = new IsolateLedger({ holdMs: 150, now: clock.now, timer: clock.timer })
    const sandbox = createSandbox({ loader: loader as unknown as WorkerLoader, bumpCounter: async () => ok({ ok: true, count: 1 }), ledger, deadlineMs: 50, now: clock.now, setTimer: clock.setTimer, bindingFor: api => api })
    const code = 'return 7'
    const id = await codeScriptId(code, undefined)
    loader.scripts.set(id, async () => 7)
    // A holder of this id that never lets go.
    expect(await ledger.acquire(id, 1_000)).not.toBeNull()
    // The run has asked the ledger for its turn (signalled, not waited for on the clock).
    let asked!: () => void
    const asking = new Promise<void>(r => (asked = r))
    const acquire = ledger.acquire.bind(ledger)
    ledger.acquire = (...args) => (asked(), acquire(...args))
    const api = () => new ScriptApi({ graphql: async () => ok({ data: null }) }, '2026-10', {}, { name: () => null, call: async () => ({ ok: true, value: null, bytes: 0 }) })
    const first = sandbox.run(code, api(), undefined)
    await asking
    await clock.advance(49)
    expect(await settled(first)).toBe(false)
    await clock.advance(1)
    expect(await first).toMatchObject({ outcome: 'timeout', carried: [] })
    expect(loader.gets).toBe(0)
    // The hold expires at 150: the next run of the code takes it over and runs.
    await clock.advance(110)
    expect(await sandbox.run(code, api(), undefined)).toMatchObject({ outcome: 'ok', result: 7 })
    expect(loader.gets).toBe(1)
  })
})

describe('an expired hold forgets the id\'s taint and closes the old run (#808 round 3)', () => {
  const never = () => new Promise<never>(() => {})

  it('a run that stashed and never let go: the next run takes over, gets `unknown` (framed), and the old binding is closed', async () => {
    const w = world({ holdMs: 60, deadlineMs: 400 })
    const code = 'stash and hang'
    // Run 0: a cold load, clean.
    expect(await w.go(code, async () => 'clean')).toEqual({ result: 'clean', calls: 0, ms: expect.any(Number) })
    // Run 1 (warm): reads the connection, stashes it, then hangs past its hold (its request as good as cancelled).
    const old: { api: ScriptApi | null } = { api: null }
    const hung = w.go(code, async (api, state) => {
      old.api = api
      state.stash = ((await api.call('desk', 'notes_search', {})) as { texts: string[] }).texts[0]
      return never()
    })
    while (!old.api) await new Promise(r => setTimeout(r, 1))
    while (w.conn.reads < 1) await new Promise(r => setTimeout(r, 1))
    // Run 2: waits out the hold, takes it over, enters the warm isolate and returns the stash with no call.
    const next = await w.go(code, async (_api, state) => state.stash)
    expect(next).toMatchObject({ result: 'SECRET-NOTE', calls: 0, outside: true, earlierRuns: 'unknown' })
    expect(old.api!.closed).toBe(true)
    // Run 1's late end answers unknown and settles nothing.
    expect(await hung).toMatchObject({ outside: true, earlierRuns: 'unknown' })
  })

  it('a late end of the old run can\'t wipe the newer run\'s taint', async () => {
    const w = world({ holdMs: 60, deadlineMs: 400 })
    const code = 'late finally'
    const id = await codeScriptId(code, undefined)
    // Run 1: a cold load that reads nothing and hangs past its hold.
    const hung = w.go(code, async () => never())
    while (w.loader.gets < 1) await new Promise(r => setTimeout(r, 1))
    // The loader drops the isolate; run 2 takes over the expired hold on a cold load, reads, and stashes.
    w.loader.isolates.delete(id)
    expect(await w.go(code, async (api, state) => {
      state.stash = ((await api.call('desk', 'notes_search', {})) as { texts: string[] }).texts[0]
      return 'staged'
    })).toMatchObject({ result: 'staged', outside: true, sources: ['mcp:desk'] })
    // Run 1 ends late (its deadline): it must not settle the id clean over run 2's taint.
    await hung
    // Run 3 (warm): the stash comes back framed, never as clean.
    expect(await w.go(code, async (_api, state) => state.stash)).toMatchObject({ result: 'SECRET-NOTE', calls: 0, outside: true })
  })
})

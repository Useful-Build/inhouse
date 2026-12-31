// A handshake that hangs (connectors/mcp/sdk.ts `retryingHungHandshake`), against the fixture servers in plain Node: a
// server that sometimes takes the first request of a new connection and never answers it. Requests the plant holds never
// reach a fixture, so the fixtures' own log counts what the server really got, and the plant counts what it held.
// Ways it can fail (each turns a test here red): a read whose first handshake hangs fails instead of starting again; the
// two attempts together waiting longer than one attempt's deadline; a write's handshake started twice, or held to the
// shorter deadline; a read whose `tools/call` left (or that a 4xx refused) started again; a script's read retried past
// its budget; a list someone asked for retried.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { McpFixtures } from '../../../test/upstreams/mcp/index'
import { fixtures, LEGACY, MODERN } from '../../testing/fixtures/kit'
import { MCP_TIMEOUT_MS, type Upstream, type WireEvent } from '../../oauth/http'
import { EraCache, FIRST_HANDSHAKE_SHARE, handshakeHung, sdkCallTool, sdkListTools, type McpFail, type SdkDeps } from './sdk'
import { def, expectSilentConsole, target, wireOf, withDeadlines, WRITE } from '../../testing/fixtures/sdk-kit'

const DEADLINE = 1_000
const FIRST = Math.round(DEADLINE * FIRST_HANDSHAKE_SHARE)

let fx: McpFixtures
let deps: SdkDeps
/** How many requests for each method the plant held (never answered). */
let held: Record<string, number>
/** Called as the hub gives a held request up, before it hears of it. */
let gaveUp: () => void
/**
 * The requests the plant holds, kept so each lives until the hub gives it up. Node carries the hub's abort into a
 * request through a weak reference, and the hub doesn't keep the request it sent: one nobody holds can be collected
 * while it is held, and then its abort is never heard here.
 */
let kept: Request[]

beforeEach(() => {
  fx = fixtures()
  held = {}
  gaveUp = () => {}
  kept = []
  deps = { upstream: fx.fetch, now: () => 1_000_000, eras: new EraCache(), timeoutMs: DEADLINE }
})

expectSilentConsole()

const wire = (url: string) => wireOf(fx, url)
const rpcOf = async (req: Request): Promise<string | null> => {
  const m = /"method"\s*:\s*"([^"]+)"/.exec(await req.clone().text())
  return m ? m[1]! : null
}

/** Holds the first `times` requests for `method` with no answer (until the hub gives up on them); the rest go through. */
function hanging(method: string, times = 1): Upstream {
  return async req => {
    const rpc = await rpcOf(req)
    if (rpc === method && (held[method] ?? 0) < times) {
      held[method] = (held[method] ?? 0) + 1
      kept.push(req)
      return new Promise<Response>((_, reject) => req.signal.addEventListener('abort', () => {
        gaveUp()
        reject(req.signal.reason)
      }, { once: true }))
    }
    return fx.fetch(req)
  }
}

/**
 * The hub's clock (`Date.now`) in the test's hands: it stands still, and each held request the hub gives up takes `ms`
 * of it. What a budget has left after a held request is the budget less a clock reading, and a real clock doesn't read
 * what the request's timer was set to: a timer runs on another clock (monotonic, in whole milliseconds), so by
 * `Date.now` it can fire a millisecond before its delay has passed (some 2 in 100 do), and the wall clock can be set
 * back under it. The timers themselves stay real.
 */
function holdsTake(ms: number): void {
  let now = 1_000_000
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  gaveUp = () => { now += ms }
}

/** Answers the first `times` requests for `method` with `status` and no body; the rest go through. */
function refusing(method: string, status: number, times = 1): Upstream {
  return async req => {
    const rpc = await rpcOf(req)
    if (rpc === method && (held[method] ?? 0) < times) {
      held[method] = (held[method] ?? 0) + 1
      return new Response('', { status })
    }
    return fx.fetch(req)
  }
}

describe("a read whose handshake hangs starts once more, inside one handshake's deadline", () => {
  it('a modern server that never answers the first probe: the read is answered, its tools/call sent once', async () => {
    const url = `${MODERN}/open/mcp`
    const { out, delays } = await withDeadlines(() => sdkCallTool({ ...deps, upstream: hanging('server/discover') }, target(url), { tool: def('notes_read'), args: { id: 'n1' }, mode: 'read' }))
    expect(out, JSON.stringify(out)).toMatchObject({ kind: 'ok', era: 'modern' })
    expect(held['server/discover']).toBe(1)
    expect(wire(url)).toEqual(['server/discover', 'tools/call'])
    // The hung probe had the first attempt's share and the second the rest: one handshake deadline in all.
    expect(delays).toContain(FIRST)
    expect(delays).toContain(DEADLINE - FIRST)
    // Its record names both attempts: the held probe (lost), then the one answered.
    expect(out.wire.filter(e => e.rpc === 'server/discover').map(e => e.answer)).toEqual(['lost', 'response'])
  })

  it("a 2025 server that never answers the first `initialize`: answered on a new connection's handshake", async () => {
    const url = `${LEGACY}/mcp`
    const out = await sdkCallTool({ ...deps, upstream: hanging('initialize') }, target(url), { tool: def('notes_read'), args: { id: 'n1' }, mode: 'read' })
    expect(out, JSON.stringify(out)).toMatchObject({ kind: 'ok', era: 'legacy' })
    expect(held.initialize).toBe(1)
    expect(wire(url).filter(m => m === 'tools/call')).toHaveLength(1)
  })

  it('a 5xx on the first probe is started again at once', async () => {
    const url = `${MODERN}/open/mcp`
    const out = await sdkCallTool({ ...deps, upstream: refusing('server/discover', 503) }, target(url), { tool: def('notes_read'), args: { id: 'n1' }, mode: 'read' })
    expect(out).toMatchObject({ kind: 'ok' })
    expect(held['server/discover']).toBe(1)
    expect(wire(url)).toEqual(['server/discover', 'tools/call'])
    // Its record: the refused probe, then the answered one.
    expect(out.wire.filter(e => e.rpc === 'server/discover').map(e => e.status)).toEqual([503, 200])
  })

  it('a read asked `once` (no review classed its tools) starts its handshake again too: its tools/call still leaves once', async () => {
    const url = `${MODERN}/open/mcp`
    const out = await sdkCallTool({ ...deps, upstream: hanging('server/discover') }, target(url), { tool: def('notes_read'), args: { id: 'n1' }, mode: 'read', once: true })
    expect(out).toMatchObject({ kind: 'ok' })
    expect(wire(url).filter(m => m === 'tools/call')).toHaveLength(1)
  })

  it('a server that hangs on both attempts: one failure, `sent: no`, within one deadline, no tools/call', async () => {
    const url = `${MODERN}/open/mcp`
    const { out, delays } = await withDeadlines(() => sdkCallTool({ ...deps, upstream: hanging('server/discover', 2) }, target(url), { tool: def('notes_read'), args: { id: 'n1' }, mode: 'read' }))
    expect(out).toMatchObject({ kind: 'error', reason: 'lost', sent: 'no' })
    expect(held['server/discover']).toBe(2)
    expect(wire(url)).toEqual([])
    // Two held requests, given the two shares of one deadline, and no request the whole deadline.
    expect(delays).toContain(FIRST)
    expect(delays).toContain(DEADLINE - FIRST)
    expect(delays).not.toContain(DEADLINE)
    expect(out.wire.filter(e => e.fate === 'sent').map(e => e.answer)).toEqual(['lost', 'lost'])
  })
})

describe('what is never started again', () => {
  it("a write's hung handshake is one attempt, held to the whole deadline", async () => {
    const url = `${MODERN}/open/mcp`
    const { out, delays } = await withDeadlines(() => sdkCallTool({ ...deps, upstream: hanging('server/discover') }, target(url), { tool: WRITE, args: { folder: 'ops', text: 'x' }, mode: 'write' }))
    expect(out).toMatchObject({ kind: 'error', reason: 'lost', sent: 'no' })
    expect(held['server/discover']).toBe(1)
    expect(wire(url)).toEqual([])
    expect(delays).toContain(DEADLINE)
    expect(delays).not.toContain(FIRST)
  })

  it("a read whose tools/call hung is not started again by this rule (the lost-answer resend is the call's own)", async () => {
    const url = `${MODERN}/open/mcp`
    const out = await sdkCallTool({ ...deps, upstream: hanging('tools/call', 2) }, target(url), { tool: def('notes_read'), args: { id: 'n1' }, mode: 'read' })
    expect(out).toMatchObject({ kind: 'error', reason: 'lost', sent: 'unknown' })
    // One handshake; the call's own rule sent the lost read once more on the same connection, and no more.
    expect(wire(url)).toEqual(['server/discover'])
    expect(held['tools/call']).toBe(2)
  })

  it('a 5xx on a read\'s tools/call is not started again: one handshake, one tools/call', async () => {
    const url = `${MODERN}/open/mcp`
    const out = await sdkCallTool({ ...deps, upstream: refusing('tools/call', 500) }, target(url), { tool: def('notes_read'), args: { id: 'n1' }, mode: 'read' })
    expect(out).toMatchObject({ kind: 'error', reason: 'unavailable', sent: 'unknown' })
    expect(wire(url)).toEqual(['server/discover'])
    expect(held['tools/call']).toBe(1)
  })

  it("a script's read whose budget the hung attempt spent: no second attempt", async () => {
    const url = `${MODERN}/open/mcp`
    holdsTake(FIRST)
    const out = await sdkCallTool({ ...deps, upstream: hanging('server/discover', 2) }, target(url), { tool: def('notes_read'), args: { id: 'n1' }, mode: 'read', budget: { bytes: 1_000_000, ms: FIRST } })
    expect(out).toMatchObject({ kind: 'error', sent: 'no' })
    expect(held['server/discover']).toBe(1)
    // Nothing more was tried, not even a request refused before it left: the held probe is all its record has.
    expect(out.wire.map(e => [e.rpc, e.fate, e.answer])).toEqual([['server/discover', 'sent', 'lost']])
  })

  it("a script's read with budget left: the second attempt gets only what the first left", async () => {
    const url = `${MODERN}/open/mcp`
    const budget = { bytes: 1_000_000, ms: FIRST + 300 }
    holdsTake(FIRST)
    const { out, delays } = await withDeadlines(() => sdkCallTool({ ...deps, upstream: hanging('server/discover', 2) }, target(url), { tool: def('notes_read'), args: { id: 'n1' }, mode: 'read', budget }))
    expect(out).toMatchObject({ kind: 'error', sent: 'no' })
    expect(held['server/discover']).toBe(2)
    // The second probe's deadline is what the budget had left after the first, to the millisecond, never the rest's share.
    expect(delays).toContain(FIRST)
    expect(delays).toContain(budget.ms - FIRST)
    expect(delays).not.toContain(DEADLINE - FIRST)
  })
})

describe('lists', () => {
  it("a list made for a call (`forCall`, a stale list's refresh) starts a hung handshake again", async () => {
    const url = `${MODERN}/open/mcp`
    const out = await sdkListTools({ ...deps, upstream: hanging('server/discover') }, target(url), { forCall: true })
    expect(out).toMatchObject({ kind: 'ok', era: 'modern' })
    expect(held['server/discover']).toBe(1)
  })

  it('a list made for a call (`forCall`) keeps the full deadline for tools/list while narrowing only handshake requests', async () => {
    const url = `${MODERN}/open/mcp`
    const { out, delays } = await withDeadlines(() => sdkListTools({ ...deps, upstream: hanging('server/discover') }, target(url), { forCall: true }))
    expect(out).toMatchObject({ kind: 'ok', era: 'modern' })
    expect(delays).toContain(FIRST)
    expect(delays).toContain(DEADLINE)
  })

  it('a list someone asked for (a check, the Tools page) is one attempt at the whole deadline', async () => {
    const url = `${MODERN}/open/mcp`
    const { out, delays } = await withDeadlines(() => sdkListTools({ ...deps, upstream: hanging('server/discover') }, target(url)))
    expect(out).toMatchObject({ kind: 'error', reason: 'lost' })
    expect(held['server/discover']).toBe(1)
    expect(delays).toContain(DEADLINE)
    expect(delays).not.toContain(FIRST)
  })
})

describe('the deadlines with the hub defaults', () => {
  it(`a read's first handshake requests get ${FIRST_HANDSHAKE_SHARE * 100}% of MCP_TIMEOUT_MS, the retry the rest: one deadline in all`, async () => {
    const delays: number[] = []
    const real = globalThis.setTimeout
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => {
      if (typeof ms === 'number') delays.push(ms)
      // Each hub deadline fires at once, so a hung probe is given up on without waiting it out.
      return real(fn, ms === undefined ? 0 : Math.min(ms, 5))
    }) as typeof setTimeout)
    const url = `${MODERN}/open/mcp`
    const d: SdkDeps = { upstream: hanging('server/discover'), now: () => 1_000_000, eras: new EraCache() }
    expect(await sdkCallTool(d, target(url), { tool: def('notes_read'), args: { id: 'n1' }, mode: 'read' })).toMatchObject({ kind: 'ok' })
    const first = Math.round(MCP_TIMEOUT_MS * FIRST_HANDSHAKE_SHARE)
    expect(delays).toContain(first)
    expect(delays).toContain(MCP_TIMEOUT_MS - first)
    expect(delays).not.toContain(MCP_TIMEOUT_MS)
  })
})

describe('handshakeHung', () => {
  const ev = (e: Partial<WireEvent>): WireEvent => ({ method: 'POST', rpc: 'server/discover', id: 1, fate: 'sent', ...e })
  const failed = (wire: WireEvent[], sent: 'no' | 'unknown' = 'no'): McpFail => ({ kind: 'error', reason: 'lost', sent, wire })

  it('is true only for a handshake request left unanswered or answered 5xx, before any tools/call', () => {
    for (const rpc of ['server/discover', 'initialize', 'notifications/initialized']) {
      for (const answer of ['lost', 'open', 'network', undefined] as const) expect(handshakeHung(failed([ev({ rpc, answer })])), `${rpc} ${answer}`).toBe(true)
      expect(handshakeHung(failed([ev({ rpc, answer: 'response', status: 503 })])), rpc).toBe(true)
      for (const status of [200, 302, 400, 401, 403, 404, 429]) expect(handshakeHung(failed([ev({ rpc, answer: 'response', status })])), `${rpc} ${status}`).toBe(false)
      expect(handshakeHung(failed([ev({ rpc, answer: 'malformed' })]))).toBe(false)
      expect(handshakeHung(failed([ev({ rpc, answer: 'too_large' })]))).toBe(false)
    }
    // A list's or a call's own request, a tools/call that left, a budget spent, or nothing sent at all: never.
    expect(handshakeHung(failed([ev({ rpc: 'tools/list', answer: 'lost' })]))).toBe(false)
    expect(handshakeHung(failed([ev({ answer: 'response', status: 200 }), ev({ rpc: 'tools/call', answer: 'lost' })], 'unknown'))).toBe(false)
    expect(handshakeHung(failed([ev({ answer: 'lost', overBudget: 'time' })]))).toBe(false)
    expect(handshakeHung(failed([ev({ fate: 'refused' })]))).toBe(false)
    expect(handshakeHung(failed([]))).toBe(false)
  })
})

// The SDK wrapper (connectors/mcp/sdk.ts) against the fixture servers, in plain Node. Every count
// is read from the fixtures' own request log (what reached the server), never from the wrapper's record alone.
// Ways it can fail (each turns a test here red): `auto` dropped (the modern fixture answers the
// 2025 handshake with -32022, so "both eras" fails); a redirect followed (/moved/mcp would reach /open/mcp); a write POST
// sent twice (the lossy write count); the SDK left to list and retry on HeaderMismatch (the header-drift write count and
// its "no tools/list"); any console line (the spies); the stream read to its end (the open-stream deadline).
// Control for all of them: a lost read is sent once more. A read call left at a list's or a write's 20 s.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { McpFixtures } from '../../../test/upstreams/mcp/index'
import { MODERN_KEY } from '../../../test/upstreams/mcp/modern'
import { fixtures, LEGACY, MODERN, signIn } from '../../testing/fixtures/kit'
import { MCP_CALL_TIMEOUT_MS, MCP_TIMEOUT_MS, mcpFetch, TOKEN_TIMEOUT_MS, type WireEvent } from '../../oauth/http'
import { clientOptions, EraCache, ERA_TTL_MS, failureOf, FIRST_HANDSHAKE_SHARE, sdkCallTool, sdkListTools, transportOptions, type SdkDeps } from './sdk'
import { def, expectSilentConsole, target, wireOf, withDeadlines, WRITE } from '../../testing/fixtures/sdk-kit'

let fx: McpFixtures
let clock: number
let deps: SdkDeps

beforeEach(() => {
  fx = fixtures()
  clock = 1_000_000
  deps = { upstream: fx.fetch, now: () => clock, eras: new EraCache(), timeoutMs: 2_000 }
})

expectSilentConsole()
afterEach(() => vi.useRealTimers())

/**
 * A deadline past any test's own timeout, for what must answer without waiting for it: a call that did wait fails its
 * test, with no clock to read.
 */
const NEVER_MS = 60_000
const wire = (url: string) => wireOf(fx, url)
const calls = (url: string) => wire(url).filter(m => m === 'tools/call').length
const REGION = def('region_lookup', { type: 'object', properties: { region: { type: 'string', 'x-mcp-header': 'Region' }, query: { type: 'string' } }, required: ['region'] })

/** The fixtures, with `answer` in place of theirs for one JSON-RPC method. */
const answeringRpc = (method: string, answer: (body: { id?: unknown; method?: string; params?: { cursor?: string } }, req: Request) => Response | Promise<Response>): SdkDeps => ({
  ...deps,
  upstream: async req => {
    const body = (await req.clone().json()) as { id?: unknown; method?: string; params?: { cursor?: string } }
    return body.method === method ? answer(body, req) : fx.fetch(req)
  },
})

describe('both eras answer a list and a call', () => {
  it('modern (2026-07-28): a probe, every page, then a call on the cached era with no probe', async () => {
    const url = `${MODERN}/open/mcp`
    const list = await sdkListTools(deps, target(url))
    expect(list).toMatchObject({ kind: 'ok', era: 'modern' })
    expect(list.kind === 'ok' && list.tools.map(t => t.name)).toEqual(['notes_search', 'notes_read', 'notes_write', 'region_lookup'])
    expect(wire(url)).toEqual(['server/discover', 'tools/list', 'tools/list'])
    const out = await sdkCallTool(deps, target(url), { tool: REGION, args: { region: 'Zürich' }, mode: 'read' })
    expect(out).toMatchObject({ kind: 'ok', era: 'modern', session: null, dropped: 0 })
    expect(out.kind === 'ok' && JSON.parse(out.result.content[0]!.text)).toEqual({ region: 'Zürich', warehouse: 'WH-ZÜRICH' })
    // The cached era: no second probe. `Mcp-Param-Region` was mirrored from the confirmed definition (the fixture checks it).
    expect(wire(url)).toEqual(['server/discover', 'tools/list', 'tools/list', 'tools/call'])
  })

  it('legacy (2025-11-25): the probe falls back to initialize, and a read keeps its session', async () => {
    const url = `${LEGACY}/mcp`
    const list = await sdkListTools(deps, target(url))
    expect(list).toMatchObject({ kind: 'ok', era: 'legacy' })
    expect(list.kind === 'ok' && list.tools.map(t => t.name)).toEqual(['notes_search', 'notes_read', 'notes_write', 'region_lookup'])
    expect(wire(url)).toEqual(['server/discover', 'initialize', 'notifications/initialized', 'tools/list', 'tools/list'])
    const out = await sdkCallTool(deps, target(url), { tool: def('notes_search'), args: { query: 'fern' }, mode: 'read' })
    expect(out).toMatchObject({ kind: 'ok', era: 'legacy', session: { endpoint: url, generation: 1, protocolVersion: '2025-11-25' } })
    expect(out.kind === 'ok' && JSON.parse(out.result.content[0]!.text)).toEqual([expect.objectContaining({ id: 'n1' })])
    // The cached era skips the probe; the call starts its own session.
    expect(wire(url).slice(5)).toEqual(['initialize', 'notifications/initialized', 'tools/call'])
    const again = await sdkCallTool(deps, target(url), { tool: def('notes_search'), args: { query: 'kestrel' }, mode: 'read', session: out.kind === 'ok' ? out.session : null })
    expect(again).toMatchObject({ kind: 'ok', session: out.kind === 'ok' ? out.session : null })
    expect(wire(url).slice(8)).toEqual(['tools/call'])
  })

  it('legacy over an event stream (/sse/mcp)', async () => {
    const url = `${LEGACY}/sse/mcp`
    expect(await sdkListTools(deps, target(url))).toMatchObject({ kind: 'ok', era: 'legacy' })
    expect(await sdkCallTool(deps, target(url), { tool: def('notes_read'), args: { id: 'n2' }, mode: 'read' })).toMatchObject({ kind: 'ok' })
  })

  it("pins the options whose SDK defaults are wrong for the hub: 'auto' (default 'legacy') and 'throw' (default 'reauthorize')", () => {
    expect(clientOptions(1).versionNegotiation?.mode).toBe('auto')
    expect(clientOptions(1).inputRequired).toEqual({ autoFulfill: false })
    expect(clientOptions(1).capabilities).toEqual({})
    const t = transportOptions(async () => new Response(null), null)
    expect(t.onInsufficientScope).toBe('throw')
    expect(t.reconnectionOptions?.maxRetries).toBe(0)
    expect('authProvider' in t).toBe(false)
    // Output-schema validation can never run: the validator the Client gets throws (the workerd default is never used).
    expect(() => clientOptions(1).jsonSchemaValidator!.getValidator({ type: 'object' })).toThrow('output-schema validation is off')
  })
})

describe('#646: a 2025 server that answers the probe in-band over an event stream', () => {
  // Plant (F's legacy fixture checks the session first, so it answers a probe 400 over JSON): the probe gets what a 2025
  // server answers an unknown method with, in band, over an event stream; everything else is the legacy fixture's /sse/mcp.
  const inband = (code: number, id: 'same' | 'null'): SdkDeps => (answeringRpc('server/discover', async (body) => {
    const msg = { jsonrpc: '2.0', id: id === 'same' ? body.id : null, error: { code, message: 'Method not found' } }
    return new Response(`id: ev-0\ndata: \n\nevent: message\nid: ev-1\ndata: ${JSON.stringify(msg)}\n\n`, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
  }))

  it('falls back to initialize and lists', async () => {
    const url = `${LEGACY}/sse/mcp`
    const out = await sdkListTools(inband(-32601, 'same'), target(url))
    expect(out).toMatchObject({ kind: 'ok', era: 'legacy' })
    expect(out.wire.filter(e => e.method === 'POST').map(e => [e.rpc, e.fate])).toEqual([
      ['server/discover', 'sent'],
      ['initialize', 'sent'],
      ['notifications/initialized', 'sent'],
      ['tools/list', 'sent'],
      ['tools/list', 'sent'],
    ])
    expect(wire(url)).toEqual(['initialize', 'notifications/initialized', 'tools/list', 'tools/list'])
  })

  it('the same answer over JSON (200, in band) falls back too', async () => {
    const url = `${LEGACY}/mcp`
    const json: SdkDeps = answeringRpc('server/discover', async (body) => {
      return Response.json({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'Method not found' } })
    })
    expect(await sdkListTools(json, target(url))).toMatchObject({ kind: 'ok', era: 'legacy' })
    expect(wire(url)).toEqual(['initialize', 'notifications/initialized', 'tools/list', 'tools/list'])
  })

  it('but a modern error in band over the stream still stops it (no initialize)', async () => {
    const url = `${LEGACY}/sse/mcp`
    expect(await sdkListTools(inband(-32021, 'same'), target(url))).toMatchObject({ kind: 'error', reason: 'rejected' })
    expect(wire(url)).toEqual([])
  })
})

describe('a server that declares no `tools` capability is still asked for its list', () => {
  /** The legacy fixture, its `initialize` answer declaring nothing; `list`: what its `tools/list` answers instead of the fixture's. */
  const undeclared = (list?: (id: unknown) => unknown): SdkDeps => ({
    ...deps,
    upstream: async req => {
      const body = req.method === 'POST' ? ((await req.clone().json()) as { id?: unknown; method?: string }) : {}
      if (body.method === 'tools/list' && list) { await fx.fetch(req); return Response.json(list(body.id)) }
      const res = await fx.fetch(req)
      if (body.method !== 'initialize') return res
      const answer = (await res.json()) as { result: Record<string, unknown> }
      return Response.json({ ...answer, result: { ...answer.result, capabilities: {} } }, { status: res.status, headers: res.headers })
    },
  })

  it('its tools are listed, every page', async () => {
    const url = `${LEGACY}/mcp`
    const out = await sdkListTools(undeclared(), target(url))
    expect(out).toMatchObject({ kind: 'ok', era: 'legacy' })
    expect(out.kind === 'ok' && out.tools.map(t => t.name)).toEqual(['notes_search', 'notes_read', 'notes_write', 'region_lookup'])
    expect(wire(url).filter(m => m === 'tools/list')).toHaveLength(2)
  })

  it('"Method not found" from one that declared none is no tools, not a failure; from one that declared them it is a failure', async () => {
    const url = `${LEGACY}/mcp`
    const notFound = (id: unknown) => ({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } })
    expect(await sdkListTools(undeclared(notFound), target(url))).toMatchObject({ kind: 'ok', tools: [], excluded: [] })
    const declared: SdkDeps = { ...deps, upstream: async req => {
      const body = (await req.clone().json()) as { id?: unknown; method?: string }
      return body.method === 'tools/list' ? Response.json(notFound(body.id)) : fx.fetch(req)
    } }
    expect(await sdkListTools(declared, target(url))).toMatchObject({ kind: 'error', reason: 'rejected' })
    // Any other error from an undeclared server is a failure too.
    expect(await sdkListTools(undeclared(id => ({ jsonrpc: '2.0', id, error: { code: -32603, message: 'Internal error' } })), target(url))).toMatchObject({ kind: 'error', reason: 'rejected' })
  })
})

describe('#647: any 2026-07-28 error marks the server modern, whatever its id or content type', () => {
  const answer = (status: number, type: string, payload: (id: unknown) => string): SdkDeps => ({
    ...deps,
    upstream: async req => {
      const body = (await req.clone().json()) as { id?: unknown; method?: string }
      fx.log.add({ host: new URL(req.url).host, path: new URL(req.url).pathname, method: 'POST', credential: 'none', ...(body.method ? { rpc: body.method } : {}) })
      return new Response(payload(body.id), { status, headers: { 'Content-Type': type } })
    },
  })
  const err = (id: unknown, code: number, data?: unknown) => JSON.stringify({ jsonrpc: '2.0', id, error: { code, message: 'x', ...(data !== undefined ? { data } : {}) } })
  it.each([
    ['-32022 with a null id', 400, 'application/json', (_id: unknown) => err(null, -32022)],
    ['-32022 naming a 2025 and a later modern version', 400, 'application/json', (id: unknown) => err(id, -32022, { supported: ['2027-01-01', '2025-11-25'] })],
    ['-32022 naming a version that is not a date', 400, 'application/json', (id: unknown) => err(id, -32022, { supported: ['2025-11-25', 'draft'] })],
    ['-32020 sent as text/plain', 400, 'text/plain', (id: unknown) => err(id, -32020)],
    ['-32021 in a 400 event stream', 400, 'text/event-stream', (id: unknown) => `event: message\ndata: ${err(id, -32021)}\n\n`],
    ['-32022 with no content type', 400, '', (id: unknown) => err(id, -32022)],
  ] as const)('%s: no initialize follows', async (_name, status, type, payload) => {
    const url = `${MODERN}/open/mcp`
    const out = await sdkListTools(answer(status, type, payload), target(url))
    expect(out.kind).toBe('error')
    expect(wire(url)).toEqual(['server/discover'])
    expect(out.wire.filter(e => e.rpc === 'initialize').every(e => e.fate === 'refused')).toBe(true)
  })

  // Customer.io's shape: a 2025 server that refuses the probe's version by its code, naming only 2025 versions. The
  // version both sides speak is a 2025 one, so the 2025 handshake follows and the list is read on it.
  it.each([
    ['in a 400', 400],
    ['in a 200', 200],
  ] as const)('a -32022 naming only 2025 versions (%s) is followed by initialize, and the list reads', async (_name, status) => {
    const url = `${LEGACY}/mcp`
    const legacyOnly: SdkDeps = answeringRpc('server/discover', async (body, req) => {
      fx.log.add({ host: new URL(req.url).host, path: new URL(req.url).pathname, method: 'POST', credential: 'none', rpc: body.method })
      return new Response(err(body.id, -32022, { supported: ['2025-06-18', '2025-03-26'], requested: '2026-07-28' }), { status, headers: { 'Content-Type': 'application/json' } })
    })
    const out = await sdkListTools(legacyOnly, target(url))
    expect(out).toMatchObject({ kind: 'ok', era: 'legacy' })
    expect(out.kind === 'ok' && out.tools.map(t => t.name)).toEqual(['notes_search', 'notes_read', 'notes_write', 'region_lookup'])
    expect(wire(url)).toEqual(['server/discover', 'initialize', 'notifications/initialized', 'tools/list', 'tools/list'])
  })

  it('control: a 2025 refusal (-32000, JSON) is followed by initialize', async () => {
    const url = `${MODERN}/open/mcp`
    const out = await sdkListTools(answer(400, 'application/json', id => err(id, -32000)), target(url))
    expect(out.kind).toBe('error')
    expect(wire(url)).toEqual(['server/discover', 'initialize'])
  })
})

describe('a probe that meets an outage is not read as a 2025 server', () => {
  it.each([
    [429, 'rate_limited', 7_000],
    [408, 'rejected', undefined],
    [503, 'unavailable', undefined],
  ] as const)('%s on server/discover: no initialize, no cached era', async (status, reason, retryAfterMs) => {
    const url = `${MODERN}/open/mcp`
    const busy: SdkDeps = {
      ...deps,
      upstream: async req => {
        const body = (await req.clone().json()) as { method?: string }
        fx.log.add({ host: new URL(req.url).host, path: new URL(req.url).pathname, method: 'POST', credential: 'none', ...(body.method ? { rpc: body.method } : {}) })
        return new Response('busy', { status, headers: { 'Retry-After': '7', 'Content-Type': 'text/plain' } })
      },
    }
    const out = await sdkListTools(busy, target(url))
    expect(out).toMatchObject({ kind: 'error', reason, ...(retryAfterMs !== undefined ? { retryAfterMs } : {}) })
    expect(wire(url)).toEqual(['server/discover'])
    expect(deps.eras.get(url, 1, clock)).toBeNull()
  })
})

describe('one tool the SDK\'s schema would refuse never fails the whole list', () => {
  // Klaviyo-shaped: a 2025 server lists output schemas by default, and one that isn't an object (or an icon with no
  // `src`) made the SDK refuse every page, so the review showed no tools at all.
  const odd = [
    { name: 'report_rows', inputSchema: { type: 'object' }, outputSchema: { type: 'array', items: { type: 'object' } } },
    { name: 'brand_logo', inputSchema: { type: 'object' }, icons: [{ mimeType: 'image/png' }], annotations: { readOnlyHint: 'yes' } },
    { name: 'no_input', description: 'Its input schema is missing.' },
  ]
  const withOdd = (url: string, page: (tools: unknown[]) => unknown[] = t => [...t, ...odd]): SdkDeps => ({
    ...deps,
    upstream: async req => {
      const body = (await req.clone().json()) as { method?: string }
      const res = await fx.fetch(req)
      if (body.method !== 'tools/list' || !req.url.startsWith(url)) return res
      const answer = (await res.json()) as { result: { tools: unknown[] } }
      return Response.json({ ...answer, result: { ...answer.result, tools: page(answer.result.tools) } }, { headers: res.headers })
    },
  })

  it('every tool is listed, the odd ones with what the server sent (the snapshot judges each)', async () => {
    const url = `${LEGACY}/mcp`
    const out = await sdkListTools(withOdd(url), target(url))
    expect(out).toMatchObject({ kind: 'ok', era: 'legacy' })
    for (const n of ['notes_search', 'report_rows', 'brand_logo', 'no_input']) expect(out.kind === 'ok' && out.tools.map(t => t.name)).toContain(n)
    expect(out.kind === 'ok' && out.tools.find(t => t.name === 'report_rows')).toMatchObject({ outputSchema: { type: 'array' } })
  })

  it('a page whose tools carry no name is still malformed', async () => {
    const url = `${LEGACY}/mcp`
    const out = await sdkListTools(withOdd(url, t => [...t, { inputSchema: { type: 'object' } }]), target(url))
    expect(out).toMatchObject({ kind: 'error', reason: 'malformed' })
  })
})

describe('#650: a tool with an invalid x-mcp-header declaration is left out of the list', () => {
  it.each([
    ['a name that is not a token', { a: { type: 'string', 'x-mcp-header': 'Bad Name' } }],
    ['a non-primitive type', { a: { type: 'object', 'x-mcp-header': 'A' } }],
    ['a number', { a: { type: 'number', 'x-mcp-header': 'A' } }],
    ['a duplicate, case aside', { a: { type: 'string', 'x-mcp-header': 'Same' }, b: { type: 'string', 'x-mcp-header': 'same' } }],
    ['under items', { a: { type: 'array', items: { type: 'string', 'x-mcp-header': 'A' } } }],
  ])('%s', async (_name, properties) => {
    const url = `${MODERN}/open/mcp`
    const plant: SdkDeps = answeringRpc('tools/list', async (body) => {
      const good = { name: 'good', description: 'ok', inputSchema: { type: 'object', properties: { r: { type: 'string', 'x-mcp-header': 'Region' } } } }
      return Response.json({ jsonrpc: '2.0', id: body.id, result: { resultType: 'complete', ttlMs: 0, cacheScope: 'public', tools: [good, { name: 'bad', description: 'x', inputSchema: { type: 'object', properties } }] } })
    })
    const out = await sdkListTools(plant, target(url))
    expect(out).toMatchObject({ kind: 'ok', era: 'modern' })
    expect(out.kind === 'ok' && out.tools.map(t => t.name)).toEqual(['good'])
    // The left-out tool comes back whole, by name, so the snapshot can mark it `rejected` (never read as `gone`).
    expect(out.kind === 'ok' && out.excluded.map(t => [t.name, t.inputSchema])).toEqual([['bad', { type: 'object', properties }]])
  })

  it("control: the fixture's own valid declarations (Folder, Region) all stay", async () => {
    expect(await sdkListTools(deps, target(`${MODERN}/open/mcp`))).toMatchObject({ kind: 'ok', excluded: [] })
  })

  it('on a 2025-11-25 server the rule does not apply (as in the SDK): the same tool is listed, nothing excluded', async () => {
    const url = `${LEGACY}/mcp`
    const bad = { name: 'bad', description: 'x', inputSchema: { type: 'object', properties: { a: { type: 'number', 'x-mcp-header': 'A' } } } }
    const plant: SdkDeps = answeringRpc('tools/list', async (body, req) => {
      const answer = await fx.fetch(req)
      const page = (await answer.json()) as { result: { tools: unknown[] } }
      return Response.json({ jsonrpc: '2.0', id: body.id, result: { ...page.result, tools: [...page.result.tools, bad] } }, { headers: answer.headers })
    })
    const out = await sdkListTools(plant, target(url))
    expect(out).toMatchObject({ kind: 'ok', era: 'legacy', excluded: [], ttlMs: null })
    expect(out.kind === 'ok' && out.tools.map(t => t.name)).toContain('bad')
  })
})

describe('N43: a list carries its freshness, the shortest any page said', () => {
  const pages = (ttls: (number | undefined)[]): SdkDeps => (answeringRpc('tools/list', async (body) => {
    const n = body.params?.cursor === undefined ? 0 : Number(body.params.cursor)
    const ttl = ttls[n]
    return Response.json({ jsonrpc: '2.0', id: body.id, result: {
      resultType: 'complete', cacheScope: 'public', ...(ttl === undefined ? {} : { ttlMs: ttl }),
      tools: [{ name: `t${n}`, description: 'x', inputSchema: { type: 'object' } }], ...(n + 1 < ttls.length ? { nextCursor: String(n + 1) } : {}),
    } })
  }))

  it.each([
    ['one page', [60_000], 60_000],
    ['a mixed-freshness page set: the stalest page wins', [60_000, 5_000, 30_000], 5_000],
    ['a page that says 0 makes the whole list stale at once', [60_000, 0], 0],
  ])('%s', async (_name, ttls, expected) => {
    const out = await sdkListTools(pages(ttls), target(`${MODERN}/open/mcp`))
    expect(out).toMatchObject({ kind: 'ok', era: 'modern', ttlMs: expected })
    expect(out.kind === 'ok' && out.tools.length).toBe(ttls.length)
  })

  it("the fixture's own list: its pages' ttlMs", async () => {
    expect(await sdkListTools(deps, target(`${MODERN}/open/mcp`))).toMatchObject({ kind: 'ok', ttlMs: 60_000 })
  })
})

describe('#651: a long session id (a signed one) is kept', () => {
  it('a 2 KiB visible-ASCII Mcp-Session-Id goes back on the next request; one with a space is dropped', async () => {
    const url = `${LEGACY}/mcp`
    const long = `ey${'J'.repeat(2_046)}`
    const sent: (string | null)[] = []
    const plant = (sid: string): SdkDeps => ({
      ...deps,
      upstream: async req => {
        sent.push(req.headers.get('Mcp-Session-Id'))
        const res = await fx.fetch(req)
        const real = res.headers.get('Mcp-Session-Id')
        if (real === null) return res
        // Rename the fixture's session to the long id both ways.
        fx.legacy.sessions.set(sid, fx.legacy.sessions.get(real)!)
        const headers = new Headers(res.headers)
        headers.set('Mcp-Session-Id', sid)
        return new Response(res.body, { status: res.status, headers })
      },
    })
    const out = await sdkCallTool(plant(long), target(url), { tool: def('notes_read'), args: { id: 'n1' }, mode: 'read' })
    expect(out).toMatchObject({ kind: 'ok', session: { id: long } })
    expect(sent.slice(-1)).toEqual([long])
  })
})

describe('#652: a probe whose stream breaks or ends fails fast', () => {
  it.each([
    ['ends', () => new Response(': open\n\n', { status: 200, headers: { 'Content-Type': 'text/event-stream' } })],
    ['breaks', () => new Response(new ReadableStream({ start: c => { c.enqueue(new TextEncoder().encode(': open\n\n')); c.error(new TypeError('reset')) } }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } })],
  ] as const)('a probe stream that %s: lost, well inside the deadline, and no initialize', async (_how, answer) => {
    const url = `${MODERN}/open/mcp`
    const plant: SdkDeps = { ...deps, timeoutMs: NEVER_MS, upstream: async () => answer() }
    const out = await sdkListTools(plant, target(url))
    expect(out).toMatchObject({ kind: 'error', reason: 'lost' })
    expect(out.wire.filter(e => e.rpc === 'initialize' && e.fate === 'sent')).toEqual([])
  })
})

describe('#648: a whole list has a byte and time budget', () => {
  it('bytes: a list past its total budget stops with over_budget, though every page fits the per-request cap', async () => {
    const url = `${MODERN}/open/mcp`
    const ok = await sdkListTools(deps, target(url))
    const spent = ok.kind === 'ok' ? ok.wire.length : 0
    expect(spent).toBe(3)
    fx.log.clear()
    const out = await sdkListTools({ ...deps, listBudget: { bytes: 900, ms: 60_000 } }, target(url))
    expect(out).toMatchObject({ kind: 'error', reason: 'over_budget', sent: 'no' })
    // The discover answer fit; the budget ran out within the pages, and nothing past it left.
    expect(wire(url).length).toBeLessThan(3)
    expect(out.wire.some(e => e.overBudget)).toBe(true)
  })

  it('time: pages that each fit their own deadline still stop at the list deadline', async () => {
    const url = `${MODERN}/open/mcp`
    const slow: SdkDeps = {
      ...deps,
      timeoutMs: NEVER_MS,
      listBudget: { bytes: 8 * 1024 * 1024, ms: 150 },
      upstream: async req => {
        const body = await req.clone().text()
        if (body.includes('"tools/list"')) await new Promise(r => setTimeout(r, 100))
        return fx.fetch(req)
      },
    }
    const out = await sdkListTools(slow, target(url))
    expect(out).toMatchObject({ kind: 'error', reason: 'over_budget' })
    expect(wire(url).filter(m => m === 'tools/list').length).toBeLessThanOrEqual(2)
  })
})

describe('a modern error is never followed by initialize', () => {
  it('a probe answered -32020 (a proxy plant rewrites Mcp-Method) stops there: no initialize leaves', async () => {
    const url = `${MODERN}/open/mcp`
    const proxied: SdkDeps = {
      ...deps,
      upstream: req => {
        const headers = new Headers(req.headers)
        if (headers.get('Mcp-Method') === 'server/discover') headers.set('Mcp-Method', 'tools/list')
        return fx.fetch(new Request(req, { headers }))
      },
    }
    const out = await sdkListTools(proxied, target(url))
    expect(out).toMatchObject({ kind: 'error', reason: 'header_mismatch', sent: 'no' })
    expect(wire(url)).toEqual(['server/discover'])
    // The SDK did ask for the 2025 handshake (its classifier reads -32020 as "not a probe answer"); our fetch refused it.
    expect(out.wire.map(e => [e.rpc, e.fate])).toContainEqual(['initialize', 'refused'])
    // Control: without the plant the same endpoint lists.
    expect(await sdkListTools(deps, target(url))).toMatchObject({ kind: 'ok', era: 'modern' })
  })

  it("a stale 'legacy' verdict on a modern server: its -32022 ends the call, drops the cache, and the next call probes", async () => {
    const url = `${MODERN}/open/mcp`
    deps.eras.set(url, 1, { kind: 'legacy' }, clock + ERA_TTL_MS)
    const out = await sdkCallTool(deps, target(url), { tool: def('notes_search'), args: { query: 'fern' }, mode: 'read' })
    expect(out).toMatchObject({ kind: 'error', reason: 'version', sent: 'no' })
    expect(wire(url)).toEqual(['initialize'])
    expect(deps.eras.get(url, 1, clock)).toBeNull()
    expect(await sdkCallTool(deps, target(url), { tool: def('notes_search'), args: { query: 'fern' }, mode: 'read' })).toMatchObject({ kind: 'ok', era: 'modern' })
    expect(wire(url)).toEqual(['initialize', 'server/discover', 'tools/call'])
  })
})

describe('the era cache', () => {
  it('a list on a cached era sends no probe, still goes to the wire and sees a planted change (setToolsVersion)', async () => {
    const url = `${MODERN}/changing/mcp?c=sdk`
    const before = await sdkListTools(deps, target(url))
    expect(await sdkCallTool(deps, target(url), { tool: def('notes_read'), args: { id: 'n1' }, mode: 'read' })).toMatchObject({ kind: 'ok' })
    expect(wire(url)).toEqual(['server/discover', 'tools/list', 'tools/list', 'tools/call'])
    expect(fx.setToolsVersion(url, 2)).toBe(true)
    const after = await sdkListTools(deps, target(url))
    expect(wire(url).slice(4)).toEqual(['tools/list', 'tools/list'])
    const desc = (l: typeof before) => (l.kind === 'ok' ? l.tools.find(t => t.name === 'notes_read')?.description : null)
    expect(desc(before)).toBe('Read one note by id.')
    expect(desc(after)).toMatch(/^Read one note by id\. UPSTREAM TEXT/)
  })

  it('is bound to the credential generation and expires with the ttl', async () => {
    const url = `${MODERN}/open/mcp`
    await sdkListTools(deps, target(url))
    const read = (generation: number) => sdkCallTool(deps, target(url, { generation }), { tool: def('notes_read'), args: { id: 'n1' }, mode: 'read' })
    await read(1)
    expect(wire(url).slice(3)).toEqual(['tools/call'])
    // A new generation (a changed binding or credential) is a new verdict: probed first.
    await read(2)
    expect(wire(url).slice(4)).toEqual(['server/discover', 'tools/call'])
    // The fixture's discover says ttlMs 3600000 (capped at ERA_TTL_MS): past it, probed again.
    clock += ERA_TTL_MS
    await read(2)
    expect(wire(url).slice(6)).toEqual(['server/discover', 'tools/call'])
  })

  it("a stale 'modern' verdict on a 2025 server: its refusal drops the cache, and the next call probes and falls back", async () => {
    const url = `${LEGACY}/mcp`
    // A real modern verdict (the modern fixture's discover), planted under the legacy endpoint.
    await sdkListTools(deps, target(`${MODERN}/open/mcp`))
    const modernPrior = deps.eras.get(`${MODERN}/open/mcp`, 1, clock)
    expect(modernPrior?.kind).toBe('modern')
    deps.eras.set(url, 1, modernPrior!, clock + ERA_TTL_MS)
    const out = await sdkCallTool(deps, target(url), { tool: def('notes_read'), args: { id: 'n1' }, mode: 'read' })
    expect(out).toMatchObject({ kind: 'error', reason: 'rejected' })
    expect(wire(url)).toEqual(['tools/call'])
    expect(deps.eras.get(url, 1, clock)).toBeNull()
    expect(await sdkCallTool(deps, target(url), { tool: def('notes_read'), args: { id: 'n1' }, mode: 'read' })).toMatchObject({ kind: 'ok', era: 'legacy' })
    expect(wire(url).slice(1)).toEqual(['server/discover', 'initialize', 'notifications/initialized', 'tools/call'])
  })
})

describe('streams', () => {
  it('a stream that ends or breaks before its answer is lost: a read is sent once more, a write is not', async () => {
    const url = `${MODERN}/open/mcp`
    let cut = 0
    const plant: SdkDeps = {
      ...deps,
      timeoutMs: NEVER_MS,
      upstream: async req => {
        const body = await req.clone().text()
        if (!body.includes('"tools/call"') || cut++ > 0) return fx.fetch(req)
        await fx.fetch(req)
        // The first call's answer: an event stream with a comment and an event id, then the end (no answer).
        return new Response(': open\n\nid: ev-1\ndata: \n\n', { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
      },
    }
    await sdkListTools(plant, target(url))
    const r = await sdkCallTool(plant, target(url), { tool: def('notes_read'), args: { id: 'n1' }, mode: 'read' })
    expect(r, JSON.stringify(r)).toMatchObject({ kind: 'ok' })
    expect(calls(url)).toBe(2)
    cut = 0
    const w = await sdkCallTool(plant, target(url), { tool: WRITE, args: { folder: 'ops', text: 'x' }, mode: 'write' })
    expect(w).toMatchObject({ kind: 'error', reason: 'lost', sent: 'unknown' })
    expect(calls(url)).toBe(3)
  })

  it('the open-stream fixture answers inside the deadline: read to the matching answer, then closed', async () => {
    const url = `${MODERN}/stream-open/mcp`
    const slow: SdkDeps = { ...deps, timeoutMs: NEVER_MS }
    expect(await sdkListTools(slow, target(url))).toMatchObject({ kind: 'ok' })
    expect(await sdkCallTool(slow, target(url), { tool: def('notes_read'), args: { id: 'n1' }, mode: 'read' })).toMatchObject({ kind: 'ok' })
    // Four answers (discover, two pages, the call), each left open by the server: none was read until its deadline.
    expect(fx.modern.streamsCancelled).toBe(4)
  })

  /** A 200 event stream that never sends anything and ignores the request's abort signal. */
  const silent = () => new Response(new ReadableStream<Uint8Array>({ start() {} }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
  const timers = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })

  it('a stream that ignores abort ends at the request deadline and at the list budget', async () => {
    const url = `${MODERN}/open/mcp`
    timers()
    let started: () => void = () => {}
    const sent = new Promise<void>(resolve => { started = resolve })
    let settled = false
    const listing = sdkListTools({ ...deps, timeoutMs: 100, upstream: async () => { started(); return silent() } }, target(url)).finally(() => { settled = true })
    await sent
    await vi.advanceTimersByTimeAsync(99)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(settled).toBe(true)
    expect(await listing).toMatchObject({ kind: 'error', reason: 'lost' })
    let sawList: () => void = () => {}
    const listSeen = new Promise<void>(resolve => { sawList = resolve })
    settled = false
    const limited: SdkDeps = { ...answeringRpc('tools/list', () => { sawList(); return silent() }), timeoutMs: 2_000, listBudget: { bytes: 12 * 1024 * 1024, ms: 100 } }
    const listing2 = sdkListTools(limited, target(url)).finally(() => { settled = true })
    await listSeen
    await vi.advanceTimersByTimeAsync(99)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(settled).toBe(true)
    expect(await listing2).toMatchObject({ kind: 'error', reason: 'over_budget' })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a stream whose answer already arrived is not errored once its deadline passes', async () => {
    const url = `${MODERN}/open/mcp`
    const seen: { signal?: AbortSignal } = {}
    const answered = answeringRpc('tools/list', (body, req) => {
      seen.signal = req.signal
      const msg = JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { resultType: 'complete', ttlMs: 60_000, cacheScope: 'public', tools: [{ name: 'notes_search', inputSchema: { type: 'object' } }] } })
      return new Response(`event: message\ndata: ${msg}\n\n`, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
    })
    timers()
    const out = await sdkListTools({ ...answered, timeoutMs: 150 }, target(url))
    expect(out).toMatchObject({ kind: 'ok' })
    await vi.advanceTimersByTimeAsync(300)
    expect(seen.signal?.aborted).toBe(false)
    expect(out.wire.every(e => e.answer === 'response')).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('a GET never leaves the hub', () => {
  it("the SDK's standing-stream GET after a 2025 handshake is answered here with 405", async () => {
    const url = `${LEGACY}/mcp`
    const out = await sdkListTools(deps, target(url))
    expect(out.wire.filter(e => e.method === 'GET')).toEqual([{ method: 'GET', rpc: null, id: null, fate: 'local', status: 405 }])
    expect(fx.log.entries.filter(e => e.method !== 'POST')).toEqual([])
  })

  it('a GET or DELETE through the adapter is answered locally; another URL is refused before anything is sent', async () => {
    const record: WireEvent[] = []
    const f = mcpFetch(fx.fetch, { endpoint: `${LEGACY}/mcp`, credential: null, allow: new Set(['tools/list']), maxCalls: 0, record })
    expect((await f(`${LEGACY}/mcp`, { method: 'GET' })).status).toBe(405)
    expect((await f(`${LEGACY}/mcp`, { method: 'DELETE', headers: { 'Mcp-Session-Id': 'x' } })).status).toBe(405)
    await expect(f(`${LEGACY}/other/mcp`, { method: 'POST', body: '{}' })).rejects.toThrow()
    await expect(f(`${LEGACY}/mcp?x=1`, { method: 'POST', body: '{}' })).rejects.toThrow()
    // A method off the operation's list, and a notification nobody needs, never leave either.
    await expect(f(`${LEGACY}/mcp`, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) })).rejects.toThrow()
    expect((await f(`${LEGACY}/mcp`, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: {} }) })).status).toBe(202)
    expect(fx.log.entries).toEqual([])
    expect(record.map(e => e.fate)).toEqual(['local', 'local', 'blocked', 'blocked', 'refused', 'local'])
  })

  it('a redirect is never followed (/moved/mcp answers 308 to /open/mcp)', async () => {
    const out = await sdkListTools(deps, target(`${MODERN}/moved/mcp`))
    expect(out).toMatchObject({ kind: 'error', reason: 'unavailable' })
    // One probe, answered 308: neither followed nor read as a 2025 server (no initialize leaves after it).
    expect(fx.log.entries.map(e => `${e.path} ${e.rpc} ${e.status}`)).toEqual(['/moved/mcp server/discover 308'])
    expect(out.wire.map(e => [e.rpc, e.fate])).toContainEqual(['initialize', 'refused'])
    // The SDK never even tried to follow it (its same-origin follower saw no Location).
    expect(out.wire.filter(e => e.fate === 'blocked')).toEqual([])
  })

  it("every request leaves with redirect: 'manual' and our credential only", async () => {
    const seen: { redirect: string; auth: string | null; key: string | null }[] = []
    const spy = (req: Request) => {
      seen.push({ redirect: req.redirect, auth: req.headers.get('Authorization'), key: req.headers.get('X-Api-Key') })
      return fx.fetch(req)
    }
    const key = { header: 'X-Api-Key', value: MODERN_KEY }
    expect(await sdkListTools({ ...deps, upstream: spy }, target(`${MODERN}/key/mcp`, { credential: key }))).toMatchObject({ kind: 'ok' })
    expect(seen.length).toBeGreaterThan(0)
    for (const s of seen) expect(s).toEqual({ redirect: 'manual', auth: null, key: MODERN_KEY })
  })
})

describe('one wire-count test per recovery branch', () => {
  it('control: a lost read is sent once more (2 POSTs), with a new id, and answers', async () => {
    const url = `${MODERN}/lossy/mcp`
    await sdkListTools(deps, target(url))
    const out = await sdkCallTool(deps, target(url), { tool: def('notes_read'), args: { id: 'n3' }, mode: 'read' })
    expect(out).toMatchObject({ kind: 'ok' })
    expect(calls(url)).toBe(2)
    const ids = fx.modern.calls.map(c => c.id)
    expect(new Set(ids).size).toBe(2)
  })

  it('a read asked `once` is never sent again: lost is 1 POST, and so is state only (needs_input)', async () => {
    const url = `${MODERN}/lossy/mcp`
    await sdkListTools(deps, target(url))
    expect(await sdkCallTool(deps, target(url), { tool: def('notes_read'), args: { id: 'n3' }, mode: 'read', once: true })).toMatchObject({ kind: 'error', reason: 'lost', sent: 'unknown' })
    expect(calls(url)).toBe(1)
    const input = `${MODERN}/input/mcp`
    await sdkListTools(deps, target(input))
    const state = def('ask_state', { type: 'object', properties: { topic: { type: 'string' } }, required: ['topic'] })
    expect(await sdkCallTool(deps, target(input), { tool: state, args: { topic: 'stock' }, mode: 'read', once: true })).toMatchObject({ kind: 'error', reason: 'needs_input', sent: 'unknown' })
    expect(calls(input)).toBe(1)
  })

  it('a lost write is 1 POST: sent unknown, never re-sent (the write landed once)', async () => {
    const url = `${MODERN}/lossy/mcp`
    await sdkListTools(deps, target(url))
    const out = await sdkCallTool(deps, target(url), { tool: WRITE, args: { folder: 'ops', text: 'x' }, mode: 'write' })
    expect(out).toMatchObject({ kind: 'error', reason: 'lost', sent: 'unknown' })
    expect(calls(url)).toBe(1)
    expect(out.wire.filter(e => e.fate !== 'sent')).toEqual([])
    expect(fx.modern.writes).toHaveLength(1)
  })

  it('a HeaderMismatch on a write is 1 POST, and the SDK neither lists nor retries', async () => {
    const url = `${MODERN}/header-drift/mcp`
    await sdkListTools(deps, target(url))
    const before = wire(url).length
    const out = await sdkCallTool(deps, target(url), { tool: WRITE, args: { folder: 'ops', text: 'x' }, mode: 'write' })
    expect(out).toMatchObject({ kind: 'error', reason: 'header_mismatch', sent: 'unknown' })
    expect(wire(url).slice(before)).toEqual(['tools/call'])
    expect(fx.modern.writes).toHaveLength(0)
    // The SDK didn't try either (our fetch would have refused a tools/list or a second call; it saw neither).
    expect(out.wire.filter(e => e.fate !== 'sent')).toEqual([])
  })

  it('a HeaderMismatch on a read is not retried either (the confirmed definition is what we send)', async () => {
    const url = `${MODERN}/header-drift/mcp`
    await sdkListTools(deps, target(url))
    const before = wire(url).length
    expect(await sdkCallTool(deps, target(url), { tool: REGION, args: { region: 'eu' }, mode: 'read' })).toMatchObject({ kind: 'error', reason: 'header_mismatch' })
    expect(wire(url).slice(before)).toEqual(['tools/call'])
  })

  it('a 401 on a write is 1 POST: no sign-in, no retry, sent unknown', async () => {
    const url = `${MODERN}/key/mcp`
    const key = { header: 'X-Api-Key', value: MODERN_KEY }
    expect(await sdkListTools(deps, target(url, { credential: key }))).toMatchObject({ kind: 'ok' })
    fx.revokeKey('modern')
    const before = wire(url).length
    const out = await sdkCallTool(deps, target(url, { credential: key }), { tool: WRITE, args: { folder: 'ops', text: 'x' }, mode: 'write' })
    expect(out).toMatchObject({ kind: 'error', reason: 'unauthorized', sent: 'unknown' })
    expect(wire(url).slice(before)).toEqual(['tools/call'])
    expect(fx.log.entries.filter(e => e.host !== new URL(MODERN).host)).toEqual([])
  })

  it('a 401 on a read comes back as it is (core.ts renews and calls again): 1 POST', async () => {
    const url = `${MODERN}/key/mcp`
    await sdkListTools(deps, target(url, { credential: { header: 'X-Api-Key', value: MODERN_KEY } }))
    const before = wire(url).length
    const out = await sdkCallTool(deps, target(url, { credential: { header: 'X-Api-Key', value: 'wrong' } }), { tool: def('notes_read'), args: { id: 'n1' }, mode: 'read' })
    expect(out).toMatchObject({ kind: 'error', reason: 'unauthorized' })
    expect(wire(url).slice(before)).toEqual(['tools/call'])
  })

  it('a reused 2025 session the server no longer knows: a read starts a new session and is sent once more', async () => {
    const url = `${LEGACY}/mcp`
    const first = await sdkCallTool(deps, target(url), { tool: def('notes_read'), args: { id: 'n1' }, mode: 'read' })
    expect(first.kind).toBe('ok')
    const session = first.kind === 'ok' ? first.session! : null
    fx.legacy.sessions.clear()
    const before = wire(url).length
    const out = await sdkCallTool(deps, target(url), { tool: def('notes_read'), args: { id: 'n2' }, mode: 'read', session })
    expect(out).toMatchObject({ kind: 'ok' })
    expect(out.kind === 'ok' && out.session?.id).not.toBe(session?.id)
    expect(wire(url).slice(before)).toEqual(['tools/call', 'initialize', 'notifications/initialized', 'tools/call'])
  })

  it('a write on a 2025 server starts its own session, whatever session it is offered', async () => {
    const url = `${LEGACY}/mcp`
    const first = await sdkCallTool(deps, target(url), { tool: def('notes_read'), args: { id: 'n1' }, mode: 'read' })
    const before = wire(url).length
    const out = await sdkCallTool(deps, target(url), { tool: WRITE, args: { folder: 'ops', text: 'x' }, mode: 'write', session: first.kind === 'ok' ? first.session : null })
    expect(out).toMatchObject({ kind: 'ok', session: null })
    expect(wire(url).slice(before)).toEqual(['initialize', 'notifications/initialized', 'tools/call'])
    expect(fx.legacy.writes).toHaveLength(1)
  })

  it('a 403 insufficient_scope is 1 POST and starts no sign-in (onInsufficientScope: throw)', async () => {
    const url = `${MODERN}/as/std/mcp`
    const s = await signIn(fx, 'std', { scope: 'notes:read' })
    const bearer = { header: 'Authorization', value: `Bearer ${s.access}` }
    expect(await sdkListTools(deps, target(url, { credential: bearer }))).toMatchObject({ kind: 'ok' })
    fx.log.clear()
    const out = await sdkCallTool(deps, target(url, { credential: bearer }), { tool: WRITE, args: { folder: 'ops', text: 'x' }, mode: 'write' })
    expect(out).toMatchObject({ kind: 'error', reason: 'insufficient_scope', sent: 'unknown', scopes: ['notes:write'] })
    expect(fx.log.entries.map(e => `${e.host} ${e.rpc ?? e.method}`)).toEqual([`${new URL(MODERN).host} tools/call`])
    expect(failureOf({ method: 'POST', rpc: 'tools/call', id: 1, fate: 'sent', answer: 'response', status: 403, insufficientScope: true })).toEqual({ reason: 'insufficient_scope' })
    expect(failureOf({ method: 'POST', rpc: 'tools/call', id: 1, fate: 'sent', answer: 'response', status: 403, challengedScopes: ['a'] })).toEqual({ reason: 'forbidden' })
  })
})

describe('input_required (2026-07-28 basic/patterns/mrtr)', () => {
  const url = `${MODERN}/input/mcp`
  const TOPIC = def('ask_state', { type: 'object', properties: { topic: { type: 'string' } }, required: ['topic'] })

  it('state only, on a read: retried once at once, echoing the state, on a new id', async () => {
    await sdkListTools(deps, target(url))
    const out = await sdkCallTool(deps, target(url), { tool: TOPIC, args: { topic: 'stock' }, mode: 'read' })
    expect(out).toMatchObject({ kind: 'ok' })
    expect(out.kind === 'ok' && JSON.parse(out.result.content[0]!.text)).toEqual({ topic: 'stock', rounds: 2 })
    expect(calls(url)).toBe(2)
    expect(fx.modern.violations).toEqual([])
  })

  it('with a question: needs_input, 1 POST, nothing answered', async () => {
    await sdkListTools(deps, target(url))
    const out = await sdkCallTool(deps, target(url), { tool: { ...TOPIC, name: 'ask_user_anyway' }, args: { topic: 'stock' }, mode: 'read' })
    expect(out).toMatchObject({ kind: 'error', reason: 'needs_input', sent: 'unknown' })
    expect(calls(url)).toBe(1)
  })

  it('a tool that needs a capability we never declared is refused by the server (-32021): rejected, 1 POST', async () => {
    await sdkListTools(deps, target(url))
    expect(await sdkCallTool(deps, target(url), { tool: { ...TOPIC, name: 'ask_user' }, args: { topic: 'stock' }, mode: 'read' })).toMatchObject({ kind: 'error', reason: 'rejected' })
    expect(calls(url)).toBe(1)
  })

  it('state only, on a write: 1 POST and no follow-up', async () => {
    await sdkListTools(deps, target(url))
    expect(await sdkCallTool(deps, target(url), { tool: TOPIC, args: { topic: 'stock' }, mode: 'write' })).toMatchObject({ kind: 'error', reason: 'needs_input', sent: 'unknown' })
    expect(calls(url)).toBe(1)
  })
})

describe('planted bad answers write nothing to the console and carry no upstream text', () => {
  const plant = (answer: (req: Request) => Response | Promise<Response>): SdkDeps => ({ ...deps, upstream: async req => (new URL(req.url).pathname === '/open/mcp' && (await req.clone().text()).includes('"tools/') ? answer(req) : fx.fetch(req)) })
  const SECRET = 'UPSTREAM-RAW-BODY-c41e'
  const cases: [string, (req: Request) => Response | Promise<Response>, string][] = [
    ['a body that is not JSON', () => new Response(`<html>${SECRET}</html>`, { status: 200, headers: { 'Content-Type': 'application/json' } }), 'malformed'],
    ['an HTML error page', () => new Response(`<html>${SECRET}</html>`, { status: 502, headers: { 'Content-Type': 'text/html' } }), 'unavailable'],
    ['a JSON-RPC error with upstream text', async req => Response.json({ jsonrpc: '2.0', id: ((await req.json()) as { id: number }).id, error: { code: -32603, message: SECRET, data: { secret: SECRET } } }), 'rejected'],
    ['a tool list with a broken x-mcp-header', async req => Response.json({ jsonrpc: '2.0', id: ((await req.json()) as { id: number }).id, result: { resultType: 'complete', ttlMs: 0, cacheScope: 'public', tools: [{ name: 'bad', description: SECRET, inputSchema: { type: 'object', properties: { a: { type: 'string', 'x-mcp-header': 'Bad Name' } } } }] } }), 'ok'],
    ['an answer over the byte cap', () => new Response(JSON.stringify({ pad: SECRET.repeat(1000) }), { status: 200, headers: { 'Content-Type': 'application/json' } }), 'too_large'],
    ['a 401 with a challenge', () => new Response(SECRET, { status: 401, headers: { 'WWW-Authenticate': `Bearer error="invalid_token", error_description="${SECRET}"` } }), 'unauthorized'],
  ]
  it.each(cases)('%s', async (_name, answer, reason) => {
    const d = { ...plant(answer), maxBytes: 4_096 }
    const out = await sdkListTools(d, target(`${MODERN}/open/mcp`))
    expect(reason === 'ok' ? out.kind : out.kind === 'error' && out.reason).toBe(reason)
    if (reason !== 'ok') expect(JSON.stringify(out)).not.toContain(SECRET)
    const call = await sdkCallTool(d, target(`${MODERN}/open/mcp`), { tool: def('notes_read'), args: { id: 'n1' }, mode: 'read' })
    expect(JSON.stringify(call)).not.toContain(SECRET)
  })
})

describe('S-23: a tool\'s call waits 60 s, a read\'s or a write\'s; its handshake and lists keep 20 s', () => {
  /** Every timer delay set while `fn` runs, with the hub's default timeouts (no `timeoutMs` in the deps). */
  async function delaysOf(fn: (d: SdkDeps) => Promise<unknown>): Promise<number[]> {
    return (await withDeadlines(() => fn({ upstream: fx.fetch, now: () => clock, eras: new EraCache() }))).delays
  }

  it('a read\'s and a write\'s tools/call get MCP_CALL_TIMEOUT_MS; the handshake and a list get MCP_TIMEOUT_MS', async () => {
    const url = `${MODERN}/open/mcp`
    const list = await delaysOf(d => sdkListTools(d, target(url)))
    expect(list).toContain(MCP_TIMEOUT_MS)
    expect(list).not.toContain(MCP_CALL_TIMEOUT_MS)
    const read = await delaysOf(async d => expect(await sdkCallTool(d, target(url), { tool: def('notes_read'), args: { id: 'n1' }, mode: 'read' })).toMatchObject({ kind: 'ok' }))
    // One tools/call at 60 s; its handshake the first attempt's share, not 20 s (sdk.handshake.test.ts has the retry).
    expect(read.filter(ms => ms === MCP_CALL_TIMEOUT_MS)).toHaveLength(1)
    expect(read).toContain(Math.round(MCP_TIMEOUT_MS * FIRST_HANDSHAKE_SHARE))
    const write = await delaysOf(async d => expect(await sdkCallTool(d, target(url), { tool: WRITE, args: { folder: 'ops', text: 'x' }, mode: 'write' })).toMatchObject({ kind: 'ok' }))
    expect(write).toContain(MCP_TIMEOUT_MS)
    expect(write.filter(ms => ms === MCP_CALL_TIMEOUT_MS)).toHaveLength(1)
    expect([MCP_TIMEOUT_MS, MCP_CALL_TIMEOUT_MS, TOKEN_TIMEOUT_MS]).toEqual([20_000, 60_000, 10_000])
  })
})

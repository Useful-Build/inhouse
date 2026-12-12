// The egress's `hub` route (P4 H1) against a fake ReadGateway. Expected bodies are literals written here, never built by
// the code under test. Ways it can fail, written down first:
//  1. the run token reaches a response body, a header or a log line; the hub's data or message reaches a log line, or
//     the hub's text reaches anything but the `tools/call` answer it belongs to (a binding failure's text included);
//  2. a JSON-RPC request is answered with the wrong shape or code (version negotiation, a notification, ping, a batch,
//     bad JSON, bad params, an unknown method, a hub error, a throwing or malformed binding);
//  3. a listed tool carries `_meta` (so `anthropic/alwaysLoad` could load it upfront) or isn't marked read only;
//  4. the scope the hub sees takes anything from the request body, or isn't exactly the grant's run and member;
//  5. a GET, DELETE or other path reaches the hub; a body over 64 KiB is read whole; an Origin or an unsupported
//     protocol version is answered;
//  6. a hub a version ahead (a new field, a new error code) breaks every call; a long hub message reaches the model
//     whole; a value JSON can't carry throws out of the handler;
//  7. a log line names a tool the hub never listed (caller text);
//  8. a call to a tool the hub's read list doesn't name reaches the hub (a write, or a name the model made up), or the
//     check fails open when the list can't be read (N14: the read-list check on every call, the stage gate gone).
import { fc, it } from '@fast-check/vitest'
import { afterEach, beforeEach, describe, expect, vi } from 'vitest'
import type { CallerScope, HubErrorCode, HubResult, ToolInfo } from '../../hub/index/contract.ts'
import type { RunGrant } from '../do/brand-agent/tokens.ts'
import { handleHub, resetKnownToolsForTests, type HubEgressLog, type HubRouteDeps, type ReadGatewayLike } from './hub.ts'
import { recordSpans, stopRecordingSpans } from '../testing/trace.ts'
import { CONNECT_READS_KEEP_MAX, HUB_TURN_CACHE_MAX, HUB_TURN_CACHE_MS, HubTurnCache, hubRouteDeps } from './hub.ts'
import { runs } from '../../shared/testing/prop-runs.ts'
import { SPEED_SWITCHES } from '../speed-switches.ts'
import { countGuard } from '../../shared/testing/count-guard.ts'

// Which tool names a log line may carry is module state (names a list in this isolate gave): no test inherits another's.
beforeEach(() => resetKnownToolsForTests())

const GRANT: RunGrant = {
  turnId: 't_turn1', runId: 'r_run1', chatId: 'chat-a', memberId: 'm_alice', sessionId: '00000000-0000-4000-8000-00000000000a',
  model: 'claude-sonnet-5-5', sideModel: 'claude-haiku-5-5', expiresAtMs: 4_102_444_800_000,
}
const ERROR_CODES: HubErrorCode[] = [
  'invalid_args', 'unknown_tool', 'write_refused', 'not_configured', 'credentials_rejected', 'scope_mismatch', 'key_unavailable',
  'upstream_unavailable', 'upstream_rejected', 'upstream_version_mismatch', 'rate_limited', 'result_too_large', 'internal',
  'state_invalid', 'workspace_mismatch', 'connect_stale', 'connect_refused', 'paused',
]
// The brand's own tools as a hub lists them since M4-T (`source` and `trust` on every tool; a missing `trust` reads as
// untrusted, so a pre-M4-T fake would run the leak guard on every call).
const TOOLS: ToolInfo[] = [
  { name: 'orders_search', connector: 'shopify', description: 'Search orders.', inputSchema: { type: 'object', properties: { q: { type: 'string' } } }, source: 'shopify:store', trust: 'own' },
  { name: 'products_get', connector: 'shopify', description: 'Get a product.', inputSchema: { type: 'object', additionalProperties: false }, source: 'shopify:store', trust: 'own' },
]

interface Fake {
  deps: HubRouteDeps
  scopes: CallerScope[]
  calls: { name: string; args: unknown }[]
  logs: HubEgressLog[]
  list: () => Promise<unknown>
  call: () => Promise<unknown>
}
function fake(): Fake {
  let n = 0
  const f: Fake = {
    scopes: [], calls: [], logs: [],
    list: async () => ({ ok: true, value: TOOLS }),
    call: async () => ({ ok: true, value: { data: { count: 2 } } }),
    deps: undefined as unknown as HubRouteDeps,
  }
  const hub: ReadGatewayLike = {
    listTools: async scope => {
      f.scopes.push(scope)
      return (await f.list()) as HubResult<ToolInfo[]>
    },
    callTool: async (scope, name, args) => {
      f.scopes.push(scope)
      f.calls.push({ name, args })
      return (await f.call()) as HubResult<{ data: unknown }>
    },
  }
  f.deps = { hub, now: () => 1_800_000_000_000, requestId: () => `req-${++n}`, log: e => void f.logs.push(e) }
  return f
}

const rpc = (body: unknown, init: { method?: string; headers?: Record<string, string>; path?: string } = {}) =>
  new Request(`http://egress.internal${init.path ?? '/hub/'}`, {
    method: init.method ?? 'POST',
    headers: { 'content-type': 'application/json', ...init.headers },
    body: (init.method ?? 'POST') === 'POST' ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
  })
const call = async (f: Fake, body: unknown, init?: Parameters<typeof rpc>[1], grant = GRANT) => {
  const res = await handleHub(rpc(body, init), grant, f.deps)
  const text = await res.text()
  return { status: res.status, headers: res.headers, text, body: text === '' ? null : (JSON.parse(text) as unknown) }
}

describe('JSON-RPC mapping against literal pairs (failure 2)', () => {
  it('initialize: a supported version is answered with itself, an unsupported one with 2025-11-25', async () => {
    const f = fake()
    expect((await call(f, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'c', version: '1' } } })).body).toEqual({
      jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'apps', version: '1.0.0' } },
    })
    expect((await call(f, { jsonrpc: '2.0', id: 'a', method: 'initialize', params: { protocolVersion: '1999-01-01' } })).body).toEqual({
      jsonrpc: '2.0', id: 'a', result: { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'apps', version: '1.0.0' } },
    })
    expect((await call(f, { jsonrpc: '2.0', id: 2, method: 'initialize', params: {} })).body).toEqual({
      jsonrpc: '2.0', id: 2, error: { code: -32602, message: 'initialize needs params.protocolVersion' },
    })
    // Each connect reads the hub's list once (as the run, like tools/list); bad params never reach the hub.
    expect(f.scopes).toHaveLength(2)
    expect(f.scopes[0]).toMatchObject({ kind: 'run', runId: 'r_run1', principalId: 'm_alice' })
  })

  // The CLI reports a server whose tools/list fails as connected with no tools, and the run goes on without them; a
  // connect that reads the list turns a broken hub into a failed connect, which the runner's tools check catches.
  it.each([
    ['the binding throws', async () => { throw new Error('hub down') }, 503, 'hub: internal'],
    ['the hub answers internal', async () => ({ ok: false, error: { code: 'internal', message: 'x' } }), 200, 'hub: internal'],
    ['the hub answers upstream_unavailable', async () => ({ ok: false, error: { code: 'upstream_unavailable', message: 'x' } }), 200, 'hub: upstream_unavailable'],
    ['the answer is malformed', async () => ({ ok: true, value: 'not a list' }), 200, 'hub: internal'],
  ])('initialize: a hub that can\'t list its tools (%s) is a failed connect', async (_, list, status, message) => {
    const f = fake()
    f.list = list
    const r = await call(f, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } })
    expect([r.status, r.body]).toEqual([status, { jsonrpc: '2.0', id: 1, error: { code: -32603, message } }])
    expect(f.logs.at(-1)).toMatchObject({ method: 'initialize' })
  })

  it.each([
    ['an empty list (a brand with nothing connected)', async () => ({ ok: true, value: [] })],
    ['not_configured (no store set up)', async () => ({ ok: false, error: { code: 'not_configured', message: 'x' } })],
  ])('initialize: %s connects', async (_, list) => {
    const f = fake()
    f.list = list
    expect((await call(f, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } })).body).toEqual({
      jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'apps', version: '1.0.0' } },
    })
  })

  it('a notification is 202 with no body; ping is {}', async () => {
    const f = fake()
    const n = await call(f, { jsonrpc: '2.0', method: 'notifications/initialized' })
    expect([n.status, n.text]).toEqual([202, ''])
    expect((await call(f, { jsonrpc: '2.0', id: 3, method: 'ping' })).body).toEqual({ jsonrpc: '2.0', id: 3, result: {} })
  })

  it('tools/list: each ToolInfo as name, description, inputSchema and a read-only hint; a cursor is ignored', async () => {
    const f = fake()
    expect((await call(f, { jsonrpc: '2.0', id: 4, method: 'tools/list', params: { cursor: 'x' } })).body).toEqual({
      jsonrpc: '2.0', id: 4, result: { tools: [
        { name: 'orders_search', description: 'Search orders.', inputSchema: { type: 'object', properties: { q: { type: 'string' } } }, annotations: { readOnlyHint: true } },
        { name: 'products_get', description: 'Get a product.', inputSchema: { type: 'object', additionalProperties: false }, annotations: { readOnlyHint: true } },
      ] },
    })
  })

  it('tools/list: a hub error is -32603 naming the code only', async () => {
    const f = fake()
    f.list = async () => ({ ok: false, error: { code: 'not_configured', message: 'Shopify is not connected.' } })
    expect((await call(f, { jsonrpc: '2.0', id: 5, method: 'tools/list' })).body).toEqual({ jsonrpc: '2.0', id: 5, error: { code: -32603, message: 'hub: not_configured' } })
  })

  it('tools/call ok: the data as JSON text', async () => {
    const f = fake()
    expect((await call(f, { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'orders_search', arguments: { q: 'late' } } })).body).toEqual({
      jsonrpc: '2.0', id: 6, result: { content: [{ type: 'text', text: '{"count":2}' }] },
    })
    expect(f.calls).toEqual([{ name: 'orders_search', args: { q: 'late' } }])
    // No arguments: the hub gets {}.
    await call(f, { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'products_get' } })
    expect(f.calls[1]).toEqual({ name: 'products_get', args: {} })
  })

  // What to do next, in Inhouse's words, by the kind of failure (written out here, not read from the code's table).
  const TEMPORARY = "Inhouse: a temporary error. Try this read once more; if it fails again, carry on and tell the person what you couldn't read."
  const SIGN_IN = "Inhouse: the app's connection needs a person to sign in again in Tools. Don't retry; tell the person and carry on with the rest."
  const HINT: Partial<Record<string, string>> = {
    upstream_unavailable: TEMPORARY, internal: TEMPORARY,
    rate_limited: 'Inhouse: the app is busy. Do the rest of the task first, then try this read once more.',
    credentials_rejected: SIGN_IN, connect_stale: SIGN_IN,
    scope_mismatch: "Inhouse: the app's connection doesn't allow this read. Don't retry; tell the person and carry on with the rest.",
    not_configured: "Inhouse: this app isn't connected. Don't retry; tell the person and carry on with the rest.",
    paused: "Inhouse: this app is paused by the team. Don't retry; tell the person and carry on with the rest.",
  }
  it.each(ERROR_CODES)('tools/call %s: a tool execution error with the code and the hub message', async code => {
    const f = fake()
    f.call = async () => ({ ok: false, error: { code, message: 'Fixed text.' } })
    const hint = HINT[code]
    expect((await call(f, { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'orders_search' } })).body).toEqual({
      jsonrpc: '2.0', id: 8, result: { content: [{ type: 'text', text: `${code}: Fixed text.${hint === undefined ? '' : `\n${hint}`}` }], isError: true },
    })
  })

  it('tools/call rate_limited with retryAfterMs: the wait in whole seconds, rounded up', async () => {
    const f = fake()
    f.call = async () => ({ ok: false, error: { code: 'rate_limited', message: 'Shopify is busy.', retryAfterMs: 2_100 } })
    expect((await call(f, { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'orders_search' } })).body).toEqual({
      jsonrpc: '2.0', id: 9, result: { content: [{ type: 'text', text: 'rate_limited: Shopify is busy. (retry after 3 s)\nInhouse: the app is busy. Do the rest of the task first, then try this read once more.' }], isError: true },
    })
  })

  it('a throwing or malformed binding: internal error, never its text; logged binding_failed', async () => {
    const failures = [
      { bad: async () => { throw new Error('binding exploded') }, listStatus: 503 },
      { bad: async () => ({ ok: 'yes' }), listStatus: 200 },
      { bad: async () => ({ ok: false, error: { code: 1, message: 'x' } }), listStatus: 200 },
    ]
    for (const { bad, listStatus } of failures) {
      const f = fake()
      f.call = bad
      expect((await call(f, { jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'orders_search' } })).body).toEqual({
        jsonrpc: '2.0', id: 10, result: { content: [{ type: 'text', text: 'internal: internal error' }], isError: true },
      })
      f.list = bad
      expect(await call(f, { jsonrpc: '2.0', id: 11, method: 'tools/list' })).toMatchObject({
        status: listStatus,
        body: { jsonrpc: '2.0', id: 11, error: { code: -32603, message: 'hub: internal' } },
      })
      expect(f.logs.map(l => l.code)).toEqual(['binding_failed', 'binding_failed'])
    }
  })

  it('a hub a version ahead: extra fields are stripped, not refused', async () => {
    const f = fake()
    f.list = async () => ({ ok: true, value: [{ ...TOOLS[1]!, title: 'Product', icons: [] }], nextCursor: 'x' })
    expect((await call(f, { jsonrpc: '2.0', id: 20, method: 'tools/list' })).body).toEqual({
      jsonrpc: '2.0', id: 20, result: { tools: [{ name: 'products_get', description: 'Get a product.', inputSchema: { type: 'object', additionalProperties: false }, annotations: { readOnlyHint: true } }] },
    })
    f.call = async () => ({ ok: true, value: { data: { count: 2 }, cost: 1 }, trace: 'x' })
    expect((await call(f, { jsonrpc: '2.0', id: 21, method: 'tools/call', params: { name: 'products_get' } })).body).toEqual({
      jsonrpc: '2.0', id: 21, result: { content: [{ type: 'text', text: '{"count":2}' }] },
    })
    f.call = async () => ({ ok: false, error: { code: 'write_refused', message: 'Read only.', hint: 'x' } })
    expect((await call(f, { jsonrpc: '2.0', id: 22, method: 'tools/call', params: { name: 'products_get' } })).body).toEqual({
      jsonrpc: '2.0', id: 22, result: { content: [{ type: 'text', text: 'write_refused: Read only.' }], isError: true },
    })
    expect(f.logs.map(l => l.code)).toEqual(['ok', 'ok', 'write_refused'])
  })

  it('an error code this Worker does not know is answered as internal, logged unknown_hub_code', async () => {
    const f = fake()
    f.call = async () => ({ ok: false, error: { code: 'quota_exceeded', message: 'New text.' } })
    expect((await call(f, { jsonrpc: '2.0', id: 23, method: 'tools/call', params: { name: 'orders_search' } })).body).toEqual({
      jsonrpc: '2.0', id: 23, result: { content: [{ type: 'text', text: 'internal: internal error' }], isError: true },
    })
    f.list = f.call
    expect((await call(f, { jsonrpc: '2.0', id: 24, method: 'tools/list' })).body).toEqual({ jsonrpc: '2.0', id: 24, error: { code: -32603, message: 'hub: internal' } })
    expect(f.logs.map(l => l.code)).toEqual(['unknown_hub_code', 'unknown_hub_code'])
  })

  it('a hub message over 500 characters is cut, with a marker', async () => {
    const f = fake()
    f.call = async () => ({ ok: false, error: { code: 'invalid_args', message: `${'m'.repeat(500)}TAIL` } })
    expect((await call(f, { jsonrpc: '2.0', id: 25, method: 'tools/call', params: { name: 'orders_search' } })).body).toEqual({
      jsonrpc: '2.0', id: 25, result: { content: [{ type: 'text', text: `invalid_args: ${'m'.repeat(500)} [cut]` }], isError: true },
    })
    f.call = async () => ({ ok: false, error: { code: 'invalid_args', message: 'm'.repeat(500) } })
    expect((await call(f, { jsonrpc: '2.0', id: 26, method: 'tools/call', params: { name: 'orders_search' } })).body).toEqual({
      jsonrpc: '2.0', id: 26, result: { content: [{ type: 'text', text: `invalid_args: ${'m'.repeat(500)}` }], isError: true },
    })
  })

  it('data JSON cannot carry (a BigInt, a cycle) is a binding failure, not a throw', async () => {
    const cycle: Record<string, unknown> = {}
    cycle.self = cycle
    for (const data of [10n, cycle]) {
      const f = fake()
      f.call = async () => ({ ok: true, value: { data } })
      const r = await call(f, { jsonrpc: '2.0', id: 27, method: 'tools/call', params: { name: 'orders_search' } })
      expect([r.status, r.body]).toEqual([200, { jsonrpc: '2.0', id: 27, result: { content: [{ type: 'text', text: 'internal: internal error' }], isError: true } }])
      expect(f.logs.map(l => l.code)).toEqual(['binding_failed'])
    }
  })

  it('a log line names a tool only after a hub list named it; else unknown', async () => {
    const f = fake()
    await call(f, { jsonrpc: '2.0', id: 28, method: 'tools/call', params: { name: 'orders_search' } })
    await call(f, { jsonrpc: '2.0', id: 29, method: 'tools/list' })
    await call(f, { jsonrpc: '2.0', id: 30, method: 'tools/call', params: { name: 'orders_search' } })
    await call(f, { jsonrpc: '2.0', id: 31, method: 'tools/call', params: { name: 'not_listed' } })
    expect(f.logs.map(l => [l.method, l.tool ?? null])).toEqual([['tools/call', 'unknown'], ['tools/list', null], ['tools/call', 'orders_search'], ['tools/call', 'unknown']])
  })

  it('unknown method, bad params, a batch, bad JSON', async () => {
    const f = fake()
    expect((await call(f, { jsonrpc: '2.0', id: 12, method: 'resources/list' })).body).toEqual({ jsonrpc: '2.0', id: 12, error: { code: -32601, message: 'Method not found' } })
    const badParams = { code: -32602, message: 'tools/call needs params.name (a string) and params.arguments (an object, if given)' }
    expect((await call(f, { jsonrpc: '2.0', id: 13, method: 'tools/call', params: { arguments: {} } })).body).toEqual({ jsonrpc: '2.0', id: 13, error: badParams })
    expect((await call(f, { jsonrpc: '2.0', id: 14, method: 'tools/call', params: { name: 'x', arguments: [1] } })).body).toEqual({ jsonrpc: '2.0', id: 14, error: badParams })
    expect((await call(f, { jsonrpc: '2.0', id: 15, method: 'tools/call', params: 'x' })).body).toEqual({ jsonrpc: '2.0', id: 15, error: { code: -32602, message: 'params must be an object' } })
    const batch = await call(f, [{ jsonrpc: '2.0', id: 16, method: 'ping' }])
    expect([batch.status, batch.body]).toEqual([400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Batches are not supported: send one message per POST' } }])
    const bad = await call(f, '{"jsonrpc":')
    expect([bad.status, bad.body]).toEqual([400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }])
    expect(f.scopes).toEqual([])
  })
})

describe('the HTTP edges (failure 5)', () => {
  it('GET and DELETE are 405; another path is 404; a non-JSON body is 415; none reaches the hub', async () => {
    const f = fake()
    for (const method of ['GET', 'DELETE']) {
      const r = await call(f, null, { method })
      expect([r.status, r.headers.get('Allow'), r.body]).toEqual([405, 'POST', { error: 'method' }])
    }
    for (const path of ['/hub', '/hub/x', '/hubx/']) expect((await call(f, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { path })).status).toBe(404)
    expect((await call(f, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { headers: { 'content-type': 'text/plain' } })).status).toBe(415)
    expect(f.scopes).toEqual([])
  })

  it('an Origin is 403; an unsupported MCP-Protocol-Version is 400; a supported one passes', async () => {
    const f = fake()
    const o = await call(f, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { headers: { origin: 'https://example.com' } })
    expect([o.status, o.body]).toEqual([403, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Origin not allowed' } }])
    const v = await call(f, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { headers: { 'mcp-protocol-version': '1999-01-01' } })
    expect([v.status, v.body]).toEqual([400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Unsupported MCP-Protocol-Version' } }])
    expect(f.scopes).toEqual([])
    expect((await call(f, { jsonrpc: '2.0', id: 1, method: 'ping' }, { headers: { 'mcp-protocol-version': '2025-11-25' } })).status).toBe(200)
  })

  it('a body over 64 KiB is 413 (declared or streamed); exactly 64 KiB is read', async () => {
    const f = fake()
    const pad = (n: number) => JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', params: { pad: 'x'.repeat(n) } })
    const base = pad(0).length
    expect((await call(f, pad(64 * 1024 - base))).status).toBe(200)
    expect((await call(f, pad(64 * 1024 - base + 1))).status).toBe(413)
    const streamed = new Request('http://egress.internal/hub/', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: new Blob([pad(70_000)]).stream(), duplex: 'half',
    } as RequestInit)
    expect((await handleHub(streamed, GRANT, f.deps)).status).toBe(413)
  })

  it('every answer is application/json and no-store, and carries no hub header', async () => {
    const f = fake()
    for (const body of [{ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'orders_search' } }, '[]']) {
      const r = await call(f, body)
      expect([r.headers.get('content-type'), r.headers.get('cache-control')]).toEqual(['application/json', 'no-store'])
    }
  })
})

describe('no _meta, read-only hint (failure 3)', () => {
  const toolInfo = fc.record({
    name: fc.string({ minLength: 1, maxLength: 40 }),
    connector: fc.string({ maxLength: 20 }),
    description: fc.string({ maxLength: 80 }),
    inputSchema: fc.dictionary(fc.string({ maxLength: 10 }), fc.jsonValue({ maxDepth: 2 })),
  })
  it.prop([fc.array(toolInfo, { maxLength: 12 })])('every listed tool is read only and has no _meta', async tools => {
    const f = fake()
    f.list = async () => ({ ok: true, value: tools })
    const r = (await call(f, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).body as { result: { tools: Record<string, unknown>[] } }
    expect(r.result.tools).toHaveLength(tools.length)
    for (const t of r.result.tools) {
      expect(Object.keys(t).sort()).toEqual(['annotations', 'description', 'inputSchema', 'name'])
      expect(t.annotations).toEqual({ readOnlyHint: true })
      expect(JSON.stringify(t.annotations)).not.toContain('_meta')
    }
  })
})

describe('the scope the hub sees (failure 4)', () => {
  const id = fc.stringMatching(/^[a-z0-9_-]{1,30}$/)
  it.prop([id, id, id, fc.constantFrom('tools/list', 'tools/call')])('exactly the grant run and member, whatever the body says', async (runId, memberId, other, method) => {
    const f = fake()
    const grant = { ...GRANT, runId, memberId }
    const params = { name: 'orders_search', arguments: { runId: other, principalId: other, scope: { kind: 'server', job: other } }, runId: other, principalId: other, scope: { kind: 'server' }, chatId: other }
    await call(f, { jsonrpc: '2.0', id: 1, method, params, runId: other, scope: { kind: 'server', job: other } }, undefined, grant)
    // A call reads the read list first, with a scope of its own.
    const scopes = method === 'tools/call' ? ['req-1', 'req-2'] : ['req-1']
    expect(f.scopes).toEqual(scopes.map(requestId => ({ kind: 'run', runId, principalId: memberId, requestId })))
  })

  it.prop([id, fc.constantFrom('tools/list', 'tools/call'), fc.option(id, { nil: null })])('the acting member is the deps\' word on the grant, never the body\'s; none read, none sent', async (memberId, method, acting) => {
    const f = fake()
    const asked: RunGrant[] = []
    f.deps = { ...f.deps, actingMember: async g => { asked.push(g); return acting } }
    const grant = { ...GRANT, memberId }
    await call(f, { jsonrpc: '2.0', id: 1, method, params: { name: 'orders_search', actingMemberId: 'm_body' }, actingMemberId: 'm_body' }, undefined, grant)
    expect(asked).toEqual([grant])
    expect(f.scopes.length).toBeGreaterThan(0)
    for (const scope of f.scopes) {
      expect(scope).toMatchObject({ kind: 'run', principalId: memberId })
      if (acting === null) expect(scope).not.toHaveProperty('actingMemberId')
      else expect(scope).toHaveProperty('actingMemberId', acting)
    }
    // Deps without the read: no acting member, so no personal connection.
    const bare = fake()
    await call(bare, { jsonrpc: '2.0', id: 1, method, params: { name: 'orders_search' } }, undefined, grant)
    for (const scope of bare.scopes) expect(scope).not.toHaveProperty('actingMemberId')
  })

  it.prop([fc.constantFrom('tools/list', 'tools/call'), fc.uniqueArray(fc.stringMatching(/^mcp:[a-z][a-z0-9]{1,23}$/), { maxLength: 20 })])('the connections switched off for the message are the grant\'s, never the body\'s; none: no field', async (method, off) => {
    const f = fake()
    const grant = { ...GRANT, ...(off.length > 0 ? { connectionsOff: off } : {}) }
    await call(f, { jsonrpc: '2.0', id: 1, method, params: { name: 'orders_search', connectionsOff: ['mcp:body'] }, connectionsOff: ['mcp:body'] }, undefined, grant)
    expect(f.scopes.length).toBeGreaterThan(0)
    for (const scope of f.scopes) {
      if (off.length === 0) expect(scope).not.toHaveProperty('connectionsOff')
      else expect(scope).toHaveProperty('connectionsOff', off)
    }
  })

  it('the turn\'s request id on every call; a fresh one per call for a turn no request sent', async () => {
    const f = fake()
    await call(f, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
    await call(f, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'orders_search' } })
    expect(f.scopes.map(s => (s as { requestId: string }).requestId)).toEqual(['req-1', 'req-2', 'req-3'])
    const sent = fake()
    const grant = { ...GRANT, requestId: 'req-turn' }
    await call(sent, { jsonrpc: '2.0', id: 1, method: 'tools/list', requestId: 'req-body' }, undefined, grant)
    await call(sent, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'orders_search', requestId: 'req-body' } }, undefined, grant)
    expect(sent.scopes.map(s => (s as { requestId: string }).requestId)).toEqual(['req-turn', 'req-turn', 'req-turn'])
  })
})

describe('the canary sweep (failure 1)', () => {
  let printed: string[] = []
  beforeEach(() => {
    printed = []
    for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void printed.push(a.map(x => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')))
  })
  afterEach(() => vi.restoreAllMocks())

  type Outcome = 'ok' | HubErrorCode | 'throw' | 'malformed'
  const outcomes: Outcome[] = ['ok', ...ERROR_CODES, 'throw', 'malformed']
  const requests = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'ping' },
    { jsonrpc: '2.0', id: 3, method: 'tools/list' },
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'orders_search', arguments: { q: 'x' } } },
    { jsonrpc: '2.0', id: 5, method: 'nope' },
    '{bad json',
    [{ jsonrpc: '2.0', id: 6, method: 'ping' }],
  ]
  const canary = fc.stringMatching(/^[a-z0-9]{24}$/).map(s => `canary_${s}`)

  it.prop([canary, canary, canary, fc.constantFrom(...outcomes)], { numRuns: 60 })('the token is nowhere; the hub text only in the tools/call answer, never a log', async (token, hubCanary, nameCanary, outcome) => {
    fc.pre(new Set([token, hubCanary, nameCanary]).size === 3)
    const f = fake()
    // The dispatch is the egress's; this handler gets the request as the runner sent it, token header included.
    f.deps.log = e => console.log(e)
    const answer = async () => {
      if (outcome === 'throw') throw new Error(`exploded ${token} ${hubCanary}`)
      if (outcome === 'malformed') return { ok: true, value: hubCanary, error: hubCanary } as unknown as object
      if (outcome === 'ok') return { ok: true, value: { data: { note: hubCanary } } }
      return { ok: false, error: { code: outcome, message: `Fixed text ${hubCanary}.`, retryAfterMs: 1_000 } }
    }
    f.call = answer
    // The read list answers as the hub does, so every call gets past the read-list check and its answer is the one
    // under test; the list's own failures are the JSON-RPC mapping's tests.
    f.list = async () => ({ ok: true, value: [{ ...TOOLS[0]!, description: 'Search orders.' }] })
    const seen: string[] = []
    for (const body of requests) {
      const r = await call(f, body, { headers: { 'x-inhouse-run-token': token } })
      const headers = JSON.stringify([...r.headers])
      expect(r.text + headers).not.toContain(token)
      expect(headers).not.toContain(hubCanary)
      if (r.text.includes(hubCanary)) seen.push((body as { method?: string }).method ?? '')
    }
    // A tool name the caller made up never reaches a log line (it's caller text), whatever the hub answers.
    const named = await call(f, { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: nameCanary } }, { headers: { 'x-inhouse-run-token': token } })
    expect(named.text).not.toContain(token)
    if (named.text.includes(hubCanary)) seen.push('tools/call')
    for (const big of ['x'.repeat(70_000)]) {
      const r = await call(f, JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: big } }), { headers: { 'x-inhouse-run-token': token } })
      expect(r.status).toBe(413)
      expect(r.text).not.toContain(token)
    }
    const r405 = await call(f, null, { method: 'GET', headers: { 'x-inhouse-run-token': token } })
    expect(r405.text + JSON.stringify([...r405.headers])).not.toContain(token)
    // The hub's text reaches the model only through the tools/call answer it belongs to: data on ok, the fixed message
    // on a hub error. Never on a throw or a malformed answer, never through tools/list.
    // The made-up name isn't on the read list, so it never reaches the hub and its answer holds no hub text.
    expect(seen).toEqual(outcome === 'throw' || outcome === 'malformed' ? [] : ['tools/call'])
    expect(printed.length).toBeGreaterThan(0)
    for (const line of printed) {
      expect(line).not.toContain(token)
      expect(line).not.toContain(hubCanary)
      expect(line).not.toContain(nameCanary)
    }
  })
})

describe('the read-list check: only listed read tools run, on every call (N14, failure 8)', () => {
  const callTool = (name: string, id = 9) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: {} } })
  it('a listed read tool runs: the list is read first, then the call', async () => {
    const f = fake()
    expect((await call(f, callTool('orders_search'))).body).toEqual({ jsonrpc: '2.0', id: 9, result: { content: [{ type: 'text', text: '{"count":2}' }] } })
    expect(f.calls.map(c => c.name)).toEqual(['orders_search'])
    expect(f.scopes).toHaveLength(2)
  })
  it('a write tool the hub would run, and a made-up name, never reach the hub', async () => {
    for (const name of ['orders_cancel', 'products_update', 'slack_post_message', 'shopify_order_tag_add', 'mcp__actions__shopify_order_tag_add']) {
      const f = fake()
      const r = await call(f, callTool(name))
      expect(r.body, name).toEqual({ jsonrpc: '2.0', id: 9, result: { content: [{ type: 'text', text: "not_listed: this tool isn't available to run right now, so it didn't run and nothing outside Inhouse was changed. Only reading tools run here, and only while their app is connected: if the person expected it to work, ask them to check its app in Tools (it may be paused or need a reconnect)." }], isError: true } })
      expect(f.calls, name).toEqual([])
      expect(f.logs.map(l => l.code), name).toEqual(['not_listed'])
    }
  })
  it('fails closed: a failing or malformed list, or a list error, runs nothing', async () => {
    const cases: ((f: Fake) => void)[] = [
      f => { f.list = async () => { throw new Error('binding') } },
      f => { f.list = async () => ({ nope: true }) },
      f => { f.list = async () => ({ ok: false, error: { code: 'internal', message: 'x' } }) },
    ]
    for (const [i, arrange] of cases.entries()) {
      const f = fake()
      arrange(f)
      const r = await call(f, callTool('orders_search'))
      expect(r.body, String(i)).toEqual({ jsonrpc: '2.0', id: 9, result: { content: [{ type: 'text', text: 'internal: the tool list could not be read, so the call did not run' }], isError: true } })
      expect(f.calls, String(i)).toEqual([])
      expect(f.logs.map(l => l.code), String(i)).toEqual(['binding_failed'])
    }
  })
  it('the list is read again on every call: a tool dropped from it stops running', async () => {
    const f = fake()
    await call(f, callTool('orders_search'))
    f.list = async () => ({ ok: true, value: TOOLS.filter(t => t.name !== 'orders_search') })
    const r = await call(f, callTool('orders_search', 10))
    expect(r.body).toMatchObject({ jsonrpc: '2.0', id: 10, result: { isError: true } })
    expect(f.calls.map(c => c.name)).toEqual(['orders_search'])
  })
})

describe("a hub call's timing (numbers only)", () => {
  afterEach(stopRecordingSpans)

  it('times the acting member read, the list and the call on egress.hub; a step that did not run has no number', async () => {
    // A clock each step moves by its own amount, so every number names the one step it measured.
    let clock = 1_000
    const f = fake()
    f.deps = { ...f.deps, now: () => clock, actingMember: async () => ((clock += 3), null) }
    const list = f.list
    f.list = async () => ((clock += 5), list())
    f.call = async () => ((clock += 7), { ok: true, value: { data: { count: 2 } } })
    const rec = recordSpans()
    expect((await call(f, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'orders_search', arguments: { q: 'x' } } })).status).toBe(200)
    expect(rec.one('egress.hub').attrs).toMatchObject({ 'inhouse.t.member_ms': 3, 'inhouse.t.list_ms': 5, 'inhouse.t.call_ms': 7, 'inhouse.ms': 15 })

    const listOnly = recordSpans()
    await call(f, { jsonrpc: '2.0', id: 2, method: 'tools/list' })
    const attrs = listOnly.one('egress.hub').attrs
    expect(attrs).toMatchObject({ 'inhouse.t.member_ms': 3, 'inhouse.t.list_ms': 5 })
    expect(attrs).not.toHaveProperty('inhouse.t.call_ms')
  })
})

describe('the turn cache', () => {
  // Ways it can fail, written first: one turn's listing entry or acting member is served to another turn, another run,
  // another person or another set of switched-off connections; an entry outlives 5 minutes (or a clock that went back);
  // a tool the hub didn't list is remembered as missing; the argument check or a code_run's admission is skipped on a
  // call served from the cache.
  const callBody = (name: string, args: Record<string, unknown> = {}) => ({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })

  function cached(clock: { now: number }) {
    const f = fake()
    const lists: string[] = []
    const acting: RunGrant[] = []
    const listed = new Set(['orders_search', 'products_get'])
    f.list = async () => ({ ok: true, value: TOOLS.filter(t => listed.has(t.name)) })
    f.deps = {
      ...f.deps,
      now: () => clock.now,
      turnCache: new HubTurnCache(),
      actingMember: async g => (acting.push(g), `acting-of-${g.memberId}-${g.turnId}`),
      hub: {
        listTools: async (scope, options) => (lists.push(options?.name ?? '*'), f.scopes.push(scope), (await f.list()) as HubResult<ToolInfo[]>),
        callTool: async (scope, name, args) => (f.scopes.push(scope), f.calls.push({ name, args }), (await f.call()) as HubResult<{ data: unknown }>),
      },
    }
    return { f, lists, acting, listed }
  }

  it('one turn reads the acting member and a tool\'s listing once; the call itself goes to the hub every time', async () => {
    const clock = { now: 1_800_000_000_000 }
    const { f, lists, acting } = cached(clock)
    for (let i = 0; i < 3; i++) expect((await call(f, callBody('orders_search'))).body).toMatchObject({ result: { content: [{ text: '{"count":2}' }] } })
    expect(lists, countGuard('per connected tool call', 'hub listings in a turn of 3 calls', 'server/egress/hub.test.ts')).toEqual(['orders_search'])
    expect(acting, countGuard('per connected tool call', 'acting member reads in a turn of 3 calls', 'server/egress/hub.test.ts')).toHaveLength(1)
    expect(f.calls).toHaveLength(3)
    expect(f.scopes.filter(s => s.actingMemberId === 'acting-of-m_alice-t_turn1')).toHaveLength(4)
  })

  it('a tool the hub did not list is asked again on the next call, and runs once it is listed', async () => {
    const clock = { now: 1_800_000_000_000 }
    const { f, lists, listed } = cached(clock)
    listed.delete('products_get')
    expect((await call(f, callBody('products_get'))).text).toContain('not_listed')
    listed.add('products_get')
    expect((await call(f, callBody('products_get'))).text).not.toContain('not_listed')
    expect(lists).toEqual(['products_get', 'products_get'])
  })

  it('a fresh acting read that differs asks for the listing again, though the old entry is still young', async () => {
    const clock = { now: 1_800_000_000_000 }
    const { f, lists } = cached(clock)
    let who = 'acting-1'
    f.deps = { ...f.deps, actingMember: async () => who }
    expect((await call(f, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status).toBe(200)
    clock.now += HUB_TURN_CACHE_MS - 1
    await call(f, callBody('orders_search'))
    expect(lists).toEqual(['*', 'orders_search'])
    // The acting read (at the start) has expired; the entry (read a moment ago) has not.
    who = 'acting-2'
    clock.now += 1
    await call(f, callBody('orders_search'))
    expect(lists).toEqual(['*', 'orders_search', 'orders_search'])
    expect(f.scopes.at(-1)).toMatchObject({ actingMemberId: 'acting-2' })
  })

  it('the argument check runs on a call served from the cache', async () => {
    const clock = { now: 1_800_000_000_000 }
    const { f, lists } = cached(clock)
    const outside: ToolInfo = { name: 'desk_search', connector: 'mcp', description: 'Search the desk.', inputSchema: { type: 'object' }, source: 'mcp:desk', trust: 'untrusted' }
    f.list = async () => ({ ok: true, value: [outside] })
    f.call = async () => ({ ok: true, value: { data: { texts: ['{"id":"n1"}'], dropped: 0 } } })
    let tainted = false
    f.deps = { ...f.deps, guard: { ownTokens: async () => new Set(), anyTainted: async () => tainted } }
    expect((await call(f, callBody('desk_search', { q: 'anna.order@example.com' }))).body).not.toMatchObject({ result: { isError: true } })
    tainted = true
    const second = await call(f, callBody('desk_search', { q: 'anna.order@example.com' }))
    expect(second.body).toMatchObject({ result: { isError: true } })
    expect(f.logs.at(-1)).toMatchObject({ code: 'leak' })
    expect(lists).toEqual(['desk_search'])
    expect(f.calls).toHaveLength(1)
  })

  const INIT = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } }
  const LIST = { jsonrpc: '2.0', id: 2, method: 'tools/list' }
  const names = (r: { body: unknown }) => (r.body as { result: { tools: { name: string }[] } }).result.tools.map(t => t.name)

  it('a connect reads the hub\'s list once: its tools/list is answered from what initialize read, and the next list reads now', async () => {
    const clock = { now: 1_800_000_000_000 }
    const { f, lists, listed } = cached(clock)
    expect((await call(f, INIT)).status).toBe(200)
    // The hub's list moves after the connect read it: the connect's own tools/list still answers what it read.
    listed.delete('products_get')
    expect(names(await call(f, LIST))).toEqual(['orders_search', 'products_get'])
    expect(lists, countGuard('per tool server connect', 'hub listings in one initialize and its tools/list', 'server/egress/hub.test.ts')).toEqual(['*'])
    expect(names(await call(f, LIST))).toEqual(['orders_search'])
    expect(lists).toEqual(['*', '*'])
  })

  it.each([
    ['the binding throws', async () => { throw new Error('hub down') }],
    ['the hub answers internal', async () => ({ ok: false, error: { code: 'internal', message: 'x' } })],
    ['the answer is malformed', async () => ({ ok: true, value: 'not a list' })],
  ])('a list that can\'t be read (%s) still fails the connect, and leaves nothing: the tools/list after it reads now', async (_, failing) => {
    const clock = { now: 1_800_000_000_000 }
    const { f, lists } = cached(clock)
    const listing = f.list
    f.list = failing
    expect((await call(f, INIT)).body).toMatchObject({ error: { code: -32603 } })
    f.list = listing
    expect(names(await call(f, LIST))).toEqual(['orders_search', 'products_get'])
    expect(lists).toEqual(['*', '*'])
  })

  it('no store set up connects with nothing kept: its tools/list still answers not_configured', async () => {
    const clock = { now: 1_800_000_000_000 }
    const { f } = cached(clock)
    f.list = async () => ({ ok: false, error: { code: 'not_configured', message: 'x' } })
    expect((await call(f, INIT)).body).toMatchObject({ result: { serverInfo: { name: 'apps' } } })
    expect((await call(f, LIST)).body).toEqual({ jsonrpc: '2.0', id: 2, error: { code: -32603, message: 'hub: not_configured' } })
  })

  it.each([
    ['another turn', { turnId: 't_turn2' }],
    ['another run', { runId: 'r_run2' }],
    ['another person', { memberId: 'm_bea' }],
    ['another switched-off set', { connectionsOff: ['mcp:desk'] }],
  ])('%s never takes what a connect read', async (_, other) => {
    const clock = { now: 1_800_000_000_000 }
    const { f, lists } = cached(clock)
    await call(f, INIT)
    await call(f, LIST, undefined, { ...GRANT, ...other })
    expect(lists).toEqual(['*', '*'])
  })

  it('what a connect read is not served past 5 minutes', async () => {
    const clock = { now: 1_800_000_000_000 }
    const { f, lists } = cached(clock)
    await call(f, INIT)
    clock.now += HUB_TURN_CACHE_MS
    await call(f, LIST)
    expect(lists).toEqual(['*', '*'])
  })

  // A random walk of calls over a few turns, runs, people and switched-off sets, the clock moving (backwards too) and the
  // hub's listing changing, against a model of what may be served: the hub is asked exactly when the same grant read that
  // value less than 5 minutes ago (by this clock) is not on record, and every call's acting member is its own grant's.
  const grantArb = fc.record({ turn: fc.constantFrom('t_a', 't_b'), run: fc.constantFrom('r_a', 'r_b'), member: fc.constantFrom('m_alice', 'm_bea'), off: fc.constantFrom<string[]>([], ['mcp:desk'], ['mcp:notes', 'mcp:desk'], ['mcp:desk', 'mcp:notes']) })
  const stepArb = fc.record({ grant: grantArb, method: fc.constantFrom('tools/call', 'initialize', 'tools/list'), tool: fc.constantFrom('orders_search', 'products_get'), listed: fc.boolean(), advance: fc.integer({ min: -60_000, max: 4 * 60_000 }) })
  it.prop([fc.array(stepArb, { minLength: 1, maxLength: 30 })], { numRuns: runs('default') })(
    'never serves one turn\'s listing or acting member to another turn, run, person or switched-off set, and nothing past 5 minutes',
    async steps => {
      const clock = { now: 1_800_000_000_000 }
      const { f, lists, acting, listed } = cached(clock)
      const read = new Map<string, number>()
      // What each grant's last connect read, until a list takes it.
      const connects = new Map<string, { at: number; names: string[] }>()
      const listedNow = () => TOOLS.filter(t => listed.has(t.name)).map(t => t.name)
      const key = (g: RunGrant, what: string) => JSON.stringify([g.turnId, g.runId, g.memberId, [...(g.connectionsOff ?? [])].sort(), what])
      // A lookup that finds a value too old (or from the clock's future) forgets it, as the cache does.
      const fresh = (k: string) => {
        const at = read.get(k)
        if (at === undefined) return false
        if (clock.now >= at && clock.now - at < HUB_TURN_CACHE_MS) return true
        read.delete(k)
        return false
      }
      for (const s of steps) {
        clock.now += s.advance
        if (s.listed) listed.add(s.tool)
        else listed.delete(s.tool)
        const g: RunGrant = { ...GRANT, turnId: s.grant.turn, runId: s.grant.run, memberId: s.grant.member, ...(s.grant.off.length > 0 ? { connectionsOff: s.grant.off } : {}) }
        const [actingBefore, listsBefore, callsBefore] = [acting.length, lists.length, f.calls.length]
        const actingFresh = fresh(key(g, 'acting'))
        if (s.method !== 'tools/call') {
          const k = key(g, 'connect')
          const kept = connects.get(k)
          const r = await call(f, s.method === 'initialize' ? { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } } : { jsonrpc: '2.0', id: 1, method: 'tools/list' }, undefined, g)
          expect(acting.length - actingBefore).toBe(actingFresh ? 0 : 1)
          if (!actingFresh) read.set(key(g, 'acting'), clock.now)
          if (s.method === 'initialize') {
            // A connect reads the list now and keeps it for its grant's next list; like the cache, it drops every read 5 minutes old by this clock (a clock going back doesn't revive one).
            expect(lists.length - listsBefore).toBe(1)
            for (const [ck, c] of connects) if (clock.now - c.at >= HUB_TURN_CACHE_MS) connects.delete(ck)
            connects.set(k, { at: clock.now, names: listedNow() })
          } else {
            // A list takes its own grant's connect read once (when young enough), else reads now.
            connects.delete(k)
            const taken = kept !== undefined && clock.now >= kept.at && clock.now - kept.at < HUB_TURN_CACHE_MS
            expect(lists.length - listsBefore).toBe(taken ? 0 : 1)
            expect((r.body as { result: { tools: { name: string }[] } }).result.tools.map(t => t.name)).toEqual(taken ? kept.names : listedNow())
          }
          continue
        }
        const entryFresh = fresh(key(g, `tool:${s.tool}`))
        const r = await call(f, callBody(s.tool), undefined, g)
        expect(acting.length - actingBefore).toBe(actingFresh ? 0 : 1)
        if (!actingFresh) read.set(key(g, 'acting'), clock.now)
        expect(lists.length - listsBefore).toBe(entryFresh ? 0 : 1)
        const ran = f.calls.length - callsBefore === 1
        // Served from the cache, the call runs whatever the hub lists now; asked, it runs only when listed.
        expect(ran).toBe(entryFresh || s.listed)
        if (!entryFresh && s.listed) read.set(key(g, `tool:${s.tool}`), clock.now)
        if (ran) expect(f.scopes.at(-1)).toMatchObject({ runId: g.runId, principalId: g.memberId, actingMemberId: `acting-of-${g.memberId}-${g.turnId}` })
        else expect(r.text).toContain('not_listed')
      }
    },
  )

  it("a connect while the clock is back keeps another grant's young read for its list (property counterexample)", () => {
    const c = new HubTurnCache()
    c.keepConnect('b', 'listing b', 1000)
    // Another grant connects with the clock 1 ms back: b's read is from its future, not expired.
    c.keepConnect('a', 'listing a', 999)
    expect(c.takeConnect('b', 1000)).toEqual({ value: 'listing b' })
  })

  it('a value read at the 5-minute mark is read again, and so is one the clock went back past', () => {
    const c = new HubTurnCache()
    c.set('k', 'v', 1000)
    expect(c.get('k', 1000 + HUB_TURN_CACHE_MS - 1)).toEqual({ value: 'v' })
    expect(c.get('k', 1000 + HUB_TURN_CACHE_MS)).toBeUndefined()
    c.set('k', 'v', 1000)
    expect(c.get('k', 999)).toBeUndefined()
  })

  it(`keeps at most ${HUB_TURN_CACHE_MAX} values, dropping the expired first and then the oldest`, () => {
    const c = new HubTurnCache()
    c.set('old', 1, 0)
    for (let i = 0; i < HUB_TURN_CACHE_MAX; i++) c.set(`k${i}`, i, HUB_TURN_CACHE_MS)
    expect(c.size).toBe(HUB_TURN_CACHE_MAX)
    expect(c.get('old', HUB_TURN_CACHE_MS)).toBeUndefined()
    c.set('new', 'n', HUB_TURN_CACHE_MS)
    expect(c.size).toBe(HUB_TURN_CACHE_MAX)
    expect(c.get('k0', HUB_TURN_CACHE_MS)).toBeUndefined()
    expect(c.get('new', HUB_TURN_CACHE_MS)).toEqual({ value: 'n' })
  })

  it(`keeps at most ${CONNECT_READS_KEEP_MAX} connect reads whose list never came: the expired go on every connect, then the oldest`, () => {
    const c = new HubTurnCache()
    c.keepConnect('old', 1, 0)
    for (let i = 0; i < CONNECT_READS_KEEP_MAX; i++) c.keepConnect(`k${i}`, i, HUB_TURN_CACHE_MS)
    expect(c.connectSize).toBe(CONNECT_READS_KEEP_MAX)
    expect(c.takeConnect('old', HUB_TURN_CACHE_MS)).toBeUndefined()
    c.keepConnect('new', 'n', HUB_TURN_CACHE_MS)
    expect(c.connectSize).toBe(CONNECT_READS_KEEP_MAX)
    expect(c.takeConnect('k0', HUB_TURN_CACHE_MS)).toBeUndefined()
    expect(c.takeConnect('new', HUB_TURN_CACHE_MS)).toEqual({ value: 'n' })
    // Not only at the cap: a connect drops every expired read.
    c.keepConnect('later', 'l', 2 * HUB_TURN_CACHE_MS)
    expect(c.connectSize).toBe(1)
    // Apart from the turn's other values: connect reads never push those out.
    expect(c.size).toBe(0)
  })

  it('connects whose tools/list never comes leave no more than the bound in the isolate', async () => {
    const clock = { now: 1_800_000_000_000 }
    const { f } = cached(clock)
    // The cap as written in hub.ts: a whole tool list each, so it stays small.
    expect(CONNECT_READS_KEEP_MAX).toBe(64)
    for (let i = 0; i < 84; i++) expect((await call(f, INIT, undefined, { ...GRANT, turnId: `t_left${i}` })).status).toBe(200)
    expect(f.deps.turnCache!.connectSize).toBe(64)
  })

  it('the real route\'s deps share one cache in the isolate while HUB_TURN_CACHE is on, and have none while it is off', () => {
    const hub: ReadGatewayLike = { listTools: async () => ({ ok: true, value: [] }), callTool: async () => ({ ok: true, value: { data: null } }) }
    const a = hubRouteDeps(hub, () => {})
    if (SPEED_SWITCHES.HUB_TURN_CACHE) {
      expect(a.turnCache).toBeInstanceOf(HubTurnCache)
      expect(hubRouteDeps(hub, () => {}).turnCache).toBe(a.turnCache)
    } else expect('turnCache' in a).toBe(false)
  })
})

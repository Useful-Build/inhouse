// A probe refused 401 or 403 (connectors/mcp/sdk.ts `negotiate`), against the fixture servers in plain Node. A 2025
// server may refuse `server/discover`, a method it doesn't know, that way with a good credential; the SDK reads it as an
// auth error, so only the 2025 handshake that follows tells the two apart.
// Ways it can fail (each turns a test here red): the probe's 401 read as a refused credential with no handshake (the
// 2025 server's list and call); the handshake skipped for a 403; a refused credential no longer `unauthorized` (the
// dead-credential rows: every request refused, a modern server's real 401, a server that takes no `initialize`); an
// outage after the probe read as a refused credential; a modern error followed by `initialize`.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { McpFixtures } from '../../../test/upstreams/mcp/index'
import { MODERN_KEY } from '../../../test/upstreams/mcp/modern'
import { fixtures, LEGACY, MODERN } from '../../testing/fixtures/kit'
import type { WireEvent } from '../../oauth/http'
import { EraCache, sdkCallTool, sdkListTools, type McpTarget, type SdkDeps } from './sdk'

let fx: McpFixtures
let deps: SdkDeps
const CONSOLE = ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const
let spies: ReturnType<typeof vi.spyOn>[]

beforeEach(() => {
  fx = fixtures()
  deps = { upstream: fx.fetch, now: () => 1_000_000, eras: new EraCache(), timeoutMs: 2_000 }
  spies = CONSOLE.map(m => vi.spyOn(console, m).mockImplementation(() => {}))
})

afterEach(() => {
  for (const [i, s] of spies.entries()) expect(s, `console.${CONSOLE[i]}`).not.toHaveBeenCalled()
  vi.restoreAllMocks()
})

const URL_2025 = `${LEGACY}/mcp`
const target = (endpoint: string, credential: McpTarget['credential'] = null): McpTarget => ({ endpoint, generation: 1, credential })
const def = (name: string) => ({ name, inputSchema: { type: 'object' as const } })
/** What the operation sent and what came back, request by request. */
const sent = (record: WireEvent[]) => record.map(e => `${e.rpc}:${e.fate}${e.status !== undefined ? `:${e.status}` : ''}`)
const challenge = (status: number, body: string | null = null) =>
  new Response(body, { status, headers: { 'WWW-Authenticate': 'Bearer error="invalid_token"', ...(body !== null ? { 'Content-Type': 'application/json' } : {}) } })

/** The fixtures, with `answer` deciding a request's fate first (by its JSON-RPC method); null sends it on. */
function answering(answer: (rpc: string) => Response | null): SdkDeps {
  return {
    ...deps,
    upstream: async req => {
      const body = req.method === 'POST' ? ((await req.clone().json()) as { method?: string }) : {}
      return answer(body.method ?? '') ?? fx.fetch(req)
    },
  }
}

describe('a 2025 server that refuses the probe for its method, not the credential', () => {
  it.each([401, 403])('a %i to `server/discover` alone: the 2025 handshake follows, the list and the call answer, and the era is cached', async status => {
    const d = answering(rpc => (rpc === 'server/discover' ? challenge(status) : null))
    const list = await sdkListTools(d, target(URL_2025))
    expect(list).toMatchObject({ kind: 'ok', era: 'legacy' })
    expect(list.kind === 'ok' && list.tools.map(t => t.name)).toContain('notes_read')
    expect(sent(list.wire).slice(0, 3)).toEqual([`server/discover:sent:${status}`, 'initialize:sent:200', 'notifications/initialized:sent:202'])
    // The cached era: the next call runs the handshake with no probe.
    const cached = await sdkCallTool(d, target(URL_2025), { tool: def('notes_read'), args: { id: 'n1' }, mode: 'read' })
    expect(cached).toMatchObject({ kind: 'ok', era: 'legacy' })
    expect(cached.wire.filter(e => e.fate === 'sent').map(e => e.rpc)).toEqual(['initialize', 'notifications/initialized', 'tools/call'])
    // A call with no cached era (a fresh object) probes, falls back the same way, and is sent once.
    const fresh = { ...d, eras: new EraCache() }
    const read = await sdkCallTool(fresh, target(URL_2025), { tool: def('notes_read'), args: { id: 'n1' }, mode: 'read' })
    expect(read).toMatchObject({ kind: 'ok', era: 'legacy' })
    expect(read.wire.filter(e => e.fate === 'sent').map(e => e.rpc)).toEqual(['server/discover', 'initialize', 'notifications/initialized', 'tools/call'])
    const write = await sdkCallTool({ ...d, eras: new EraCache() }, target(URL_2025), { tool: def('notes_write'), args: { folder: 'ops', text: 'x' }, mode: 'write' })
    expect(write).toMatchObject({ kind: 'ok', era: 'legacy' })
    expect(fx.legacy.writes).toHaveLength(1)
  })
})

describe('a credential the server refuses is still refused', () => {
  it('every request refused 401: the handshake is refused too, `unauthorized`, for a list and a call (nothing called)', async () => {
    const d = answering(() => challenge(401))
    const list = await sdkListTools(d, target(URL_2025))
    expect(list).toMatchObject({ kind: 'error', reason: 'unauthorized', sent: 'no' })
    expect(sent(list.wire)).toEqual(['server/discover:sent:401', 'initialize:sent:401'])
    const call = await sdkCallTool(d, target(URL_2025), { tool: def('notes_read'), args: { id: 'n1' }, mode: 'read' })
    expect(call).toMatchObject({ kind: 'error', reason: 'unauthorized', sent: 'no' })
    expect(sent(call.wire)).toEqual(['server/discover:sent:401', 'initialize:sent:401'])
  })

  it("a modern server's own 401 to a wrong key: `unauthorized` (its handshake refused the same)", async () => {
    const url = `${MODERN}/key/mcp`
    expect(await sdkListTools(deps, target(url, { header: 'X-Api-Key', value: MODERN_KEY }))).toMatchObject({ kind: 'ok', era: 'modern' })
    const out = await sdkCallTool({ ...deps, eras: new EraCache() }, target(url, { header: 'X-Api-Key', value: 'wrong' }), { tool: def('notes_read'), args: { id: 'n1' }, mode: 'read' })
    expect(out).toMatchObject({ kind: 'error', reason: 'unauthorized', sent: 'no' })
    expect(sent(out.wire)).toEqual(['server/discover:sent:401', 'initialize:sent:401'])
  })

  it.each([
    ['a plain 400', () => new Response(null, { status: 400 })],
    ['a 404', () => new Response(null, { status: 404 })],
    ['a 400 with a modern error', () => Response.json({ jsonrpc: '2.0', id: null, error: { code: -32022, message: 'x', data: { supported: ['2026-07-28'] } } }, { status: 400 })],
  ])('a server that takes no `initialize` (%s): the probe\'s 401 stands, `unauthorized`', async (_name, refusal) => {
    const d = answering(rpc => (rpc === 'server/discover' ? challenge(401) : rpc === 'initialize' ? refusal() : null))
    const list = await sdkListTools(d, target(URL_2025))
    expect(list).toMatchObject({ kind: 'error', reason: 'unauthorized' })
    expect(list.wire.map(e => e.rpc)).toEqual(['server/discover', 'initialize'])
    const call = await sdkCallTool(d, target(URL_2025), { tool: def('notes_read'), args: { id: 'n1' }, mode: 'read' })
    expect(call).toMatchObject({ kind: 'error', reason: 'unauthorized', sent: 'no' })
  })

  it('a 401 that carries a modern error is never followed by `initialize`: `unauthorized`', async () => {
    const body = JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32020, message: 'x' } })
    const list = await sdkListTools(answering(rpc => (rpc === 'server/discover' ? challenge(401, body) : null)), target(URL_2025))
    expect(list).toMatchObject({ kind: 'error', reason: 'unauthorized' })
    expect(list.wire.filter(e => e.fate === 'sent').map(e => e.rpc)).toEqual(['server/discover'])
    expect(fx.log.entries).toEqual([])
  })

  it('an outage on the handshake after the probe proves nothing of the credential: `unavailable` or `rate_limited`, era not cached', async () => {
    for (const [status, reason] of [[503, 'unavailable'], [429, 'rate_limited']] as const) {
      const d = answering(rpc => (rpc === 'server/discover' ? challenge(401) : rpc === 'initialize' ? new Response(null, { status }) : null))
      expect(await sdkListTools(d, target(URL_2025))).toMatchObject({ kind: 'error', reason })
      expect(await sdkCallTool(d, target(URL_2025), { tool: def('notes_read'), args: { id: 'n1' }, mode: 'read' })).toMatchObject({ kind: 'error', reason, sent: 'no' })
      expect(d.eras.get(URL_2025, 1, d.now())).toBeNull()
    }
  })
})

describe('a probe refused for a missing scope, then `initialize` refused', () => {
  const scoped = { 'WWW-Authenticate': 'Bearer error="insufficient_scope", scope="notes:write"' }
  const refusing = (init: ResponseInit): SdkDeps => ({ ...deps, upstream: async req => new Response('', (await req.clone().text()).includes('"server/discover"') ? { status: 403, headers: scoped } : init) })

  it('a plain 403 to `initialize` keeps the scopes the probe named: insufficient_scope, not forbidden', async () => {
    const out = await sdkListTools(refusing({ status: 403 }), target(URL_2025))
    expect(out).toMatchObject({ kind: 'error', reason: 'insufficient_scope', scopes: ['notes:write'] })
    expect(sent(out.wire)).toEqual(['server/discover:sent:403', 'initialize:sent:403'])
  })

  it('both carrying the challenge is insufficient_scope with its scopes; a 401 to `initialize` is the credential', async () => {
    expect(await sdkListTools(refusing({ status: 403, headers: scoped }), target(URL_2025))).toMatchObject({ kind: 'error', reason: 'insufficient_scope', scopes: ['notes:write'] })
    expect(await sdkListTools(refusing({ status: 401 }), target(URL_2025))).toMatchObject({ kind: 'error', reason: 'unauthorized' })
  })
})

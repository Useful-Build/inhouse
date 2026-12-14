// A kept 2025 session and a cached era (connectors/mcp/sdk.ts `EraCache`), against the fixture servers in plain Node.
// Every count is read from the fixtures' own request log (what reached the server).
// Ways it can fail (each turns a test here red): a list that probes with a verdict in the cache, or renews the verdict
// from itself (a server never probed again); a stale verdict kept after a list it failed; a session offered under
// another credential, generation or endpoint, past its idle limit or its lifetime; a read asked `once` sent twice for
// anything but a reused session the server refused without answering the request; a write sent twice at all.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { McpFixtures } from '../../../test/upstreams/mcp/index'
import { fixtures, LEGACY, MODERN } from '../../testing/fixtures/kit'
import { EraCache, ERA_TTL_MS, sdkCallTool, sdkListTools, SESSION_IDLE_MS, type LegacySession, type McpTarget, type SdkDeps } from './sdk'

let fx: McpFixtures
let clock: number
let deps: SdkDeps
const CONSOLE = ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const
let spies: ReturnType<typeof vi.spyOn>[]

beforeEach(() => {
  fx = fixtures()
  clock = 1_000_000
  deps = { upstream: fx.fetch, now: () => clock, eras: new EraCache(), timeoutMs: 2_000 }
  spies = CONSOLE.map(m => vi.spyOn(console, m).mockImplementation(() => {}))
})

afterEach(() => {
  for (const [i, s] of spies.entries()) expect(s, `console.${CONSOLE[i]}`).not.toHaveBeenCalled()
  vi.restoreAllMocks()
})

const URL_2025 = `${LEGACY}/mcp`
const target = (endpoint: string): McpTarget => ({ endpoint, generation: 1, credential: null })
const wire = (url: string) => {
  const u = new URL(url)
  return fx.log.for(u.host, u.pathname).map(e => (e.method === 'POST' ? (e.rpc ?? 'POST') : e.method))
}
const NOTE = { name: 'notes_read', inputSchema: { type: 'object' as const } }

describe('a list uses the era in the cache, as a call does', () => {
  const handshake = ['initialize', 'notifications/initialized', 'tools/list', 'tools/list']

  it('a second list of a 2025 server sends no probe; the verdict is never renewed from itself, so it runs out and the next list probes', async () => {
    expect(await sdkListTools(deps, target(URL_2025))).toMatchObject({ kind: 'ok', era: 'legacy' })
    expect(wire(URL_2025)).toEqual(['server/discover', ...handshake])
    clock += ERA_TTL_MS - 1
    expect(await sdkListTools(deps, target(URL_2025))).toMatchObject({ kind: 'ok', era: 'legacy' })
    expect(wire(URL_2025).slice(5)).toEqual(handshake)
    // An hour after the probe, not after the last list.
    clock += 1
    expect(await sdkListTools(deps, target(URL_2025))).toMatchObject({ kind: 'ok', era: 'legacy' })
    expect(wire(URL_2025).slice(9)).toEqual(['server/discover', ...handshake])
  })

  it('a list on a cached era the server no longer speaks fails and drops the verdict: the next list probes', async () => {
    await sdkListTools(deps, target(`${MODERN}/open/mcp`))
    deps.eras.set(URL_2025, 1, deps.eras.get(`${MODERN}/open/mcp`, 1, clock)!, clock + ERA_TTL_MS)
    expect(await sdkListTools(deps, target(URL_2025))).toMatchObject({ kind: 'error' })
    expect(deps.eras.get(URL_2025, 1, clock)).toBeNull()
    expect(await sdkListTools(deps, target(URL_2025))).toMatchObject({ kind: 'ok', era: 'legacy' })
  })
})

describe('the kept 2025 session', () => {
  it('is offered only for the same endpoint, generation and credential mark, and within the idle limit', () => {
    const eras = new EraCache()
    const session: LegacySession = { endpoint: 'https://a.example/mcp', generation: 3, id: 's1', protocolVersion: '2025-11-25' }
    eras.keep(session, 'm', 1_000)
    expect(eras.session(session.endpoint, 3, 'm', 1_000 + SESSION_IDLE_MS - 1)).toBe(session)
    expect(eras.session(session.endpoint, 3, 'm', 1_000 + SESSION_IDLE_MS)).toBeNull()
    expect(eras.session(session.endpoint, 4, 'm', 1_000)).toBeNull()
    expect(eras.session(session.endpoint, 3, 'other', 1_000)).toBeNull()
    expect(eras.session('https://b.example/mcp', 3, 'm', 1_000)).toBeNull()
    // Only the session named is dropped: a newer one another read kept meanwhile stays.
    eras.forget({ ...session, id: 's0' })
    expect(eras.session(session.endpoint, 3, 'm', 1_000)).toBe(session)
    eras.forget(session)
    expect(eras.session(session.endpoint, 3, 'm', 1_000)).toBeNull()
    // However busy, it is not offered past an era verdict's lifetime from when it was first kept.
    for (let at = 1_000; at < 1_000 + ERA_TTL_MS; at += SESSION_IDLE_MS - 1) eras.keep(session, 'm', at)
    expect(eras.session(session.endpoint, 3, 'm', 1_000 + ERA_TTL_MS - 1)).toBe(session)
    expect(eras.session(session.endpoint, 3, 'm', 1_000 + ERA_TTL_MS)).toBeNull()
  })

  /** The fixtures, with the next `tools/call` that carries a session id answered `status` and `body` instead. */
  const refusingOnce = (status: number, body: (id: unknown) => unknown): { posts: () => number } => {
    const real = deps.upstream
    let posts = 0
    deps = {
      ...deps,
      upstream: async req => {
        const msg = (await req.clone().json()) as { method?: string; id?: unknown }
        if (msg.method !== 'tools/call') return real(req)
        posts++
        return posts === 1 && req.headers.has('Mcp-Session-Id') ? Response.json(body(msg.id), { status }) : real(req)
      },
    }
    return { posts: () => posts }
  }
  const keptSession = async (): Promise<LegacySession> => {
    const first = await sdkCallTool(deps, target(URL_2025), { tool: NOTE, args: { id: 'n1' }, mode: 'read', once: true })
    expect(first.kind === 'ok' && first.session).toBeTruthy()
    return (first as { session: LegacySession }).session
  }

  it.each([400, 401, 404])('a reused session refused %i with no answer to the request: a read asked `once` starts a new session and is sent once more', async status => {
    const session = await keptSession()
    const { posts } = refusingOnce(status, () => ({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'no session' } }))
    const out = await sdkCallTool(deps, target(URL_2025), { tool: NOTE, args: { id: 'n1' }, mode: 'read', once: true, session })
    expect(out).toMatchObject({ kind: 'ok' })
    expect(out.kind === 'ok' && out.session?.id).not.toBe(session.id)
    expect(out.wire.filter(e => e.fate === 'sent').map(e => e.rpc)).toEqual(['tools/call', 'initialize', 'notifications/initialized', 'tools/call'])
    expect(posts()).toBe(2)
  })

  it('a 404 that answers the request itself ran it: 1 POST, never sent again', async () => {
    const session = await keptSession()
    const { posts } = refusingOnce(404, id => ({ jsonrpc: '2.0', id, error: { code: -32000, message: 'note not found' } }))
    expect(await sdkCallTool(deps, target(URL_2025), { tool: NOTE, args: { id: 'n1' }, mode: 'read', once: true, session })).toMatchObject({ kind: 'error', reason: 'rejected', sent: 'unknown' })
    expect(posts()).toBe(1)
  })

  it('a write offered a session starts its own and is 1 POST, whatever comes back', async () => {
    const session = await keptSession()
    const real = deps.upstream
    let posts = 0
    deps = { ...deps, upstream: async req => ((await req.clone().text()).includes('"tools/call"') ? (posts++, new Response('', { status: 404 })) : real(req)) }
    const write = { name: 'notes_write', inputSchema: { type: 'object' as const } }
    const out = await sdkCallTool(deps, target(URL_2025), { tool: write, args: { folder: 'ops', text: 'x' }, mode: 'write', session })
    expect(out).toMatchObject({ kind: 'error', sent: 'unknown' })
    expect(out.wire.filter(e => e.fate === 'sent').map(e => e.rpc)).toEqual(['initialize', 'notifications/initialized', 'tools/call'])
    expect(posts).toBe(1)
  })

  it('a read asked `once` on a reused session the server no longer knows is sent once more too (the 404 says it never ran); any other answer on it is 1 POST', async () => {
    const read = (session: LegacySession | null) => sdkCallTool(deps, target(URL_2025), { tool: NOTE, args: { id: 'n1' }, mode: 'read', once: true, session })
    const first = await read(null)
    const session = first.kind === 'ok' ? first.session : null
    expect(session).not.toBeNull()
    fx.legacy.sessions.clear()
    const before = wire(URL_2025).length
    const out = await read(session)
    expect(out).toMatchObject({ kind: 'ok' })
    expect(wire(URL_2025).slice(before)).toEqual(['tools/call', 'initialize', 'notifications/initialized', 'tools/call'])
    // The new session answers 500 to the call: no second POST, though the session was a reused one.
    const kept = out.kind === 'ok' ? out.session : null
    expect(kept).not.toBeNull()
    const real = deps.upstream
    let posts = 0
    deps = { ...deps, upstream: async req => ((await req.clone().text()).includes('"tools/call"') ? (posts++, new Response('', { status: 500 })) : real(req)) }
    const failed = await read(kept)
    expect(failed).toMatchObject({ kind: 'error', reason: 'unavailable', sent: 'unknown' })
    expect(failed.wire.map(e => e.rpc)).toEqual(['tools/call'])
    expect(posts).toBe(1)
  })

  it('a read asked `once` that starts its own session is 1 POST whatever comes back, a 404 too', async () => {
    let posts = 0
    const real = deps.upstream
    deps = { ...deps, upstream: async req => ((await req.clone().text()).includes('"tools/call"') ? (posts++, new Response('', { status: 404 })) : real(req)) }
    expect(await sdkCallTool(deps, target(URL_2025), { tool: NOTE, args: { id: 'n1' }, mode: 'read', once: true })).toMatchObject({ kind: 'error', sent: 'unknown' })
    expect(posts).toBe(1)
  })
})

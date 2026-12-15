// The first calls of a turn on a stale list (call.ts): two reads that both find the list stale share one list, and a
// call's log line says where its time went. Counts are read from the fixture's own request log.
// Ways it can fail (each turns a test here red): each parallel read listing for itself; a later list handed an old
// answer; a failed call's line without its requests, or with anything but fixed words and numbers; a first read of a
// turn whose refresh or own handshake the server never answers once failing (sdk.handshake.test.ts holds the deadlines).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMcpFixtures, type McpFixtures } from '../../test/upstreams/mcp/index'
import { HOSTS } from '../../test/upstreams/mcp/wire'
import type { Upstream } from '../oauth/http'
import * as G from './gateway'
import { objectOps } from './hooks'
import type { ConnectionRecord } from './record'
import { callFresh, LIST_TTL } from './snapshot'
import { binding, ConnWorld, firstAdmin, server } from './testing/kit'

const URL_2025 = `https://${HOSTS.legacy}/mcp`
const ID = 'mcp:helpdesk'

let fx: McpFixtures
let w: ConnWorld
let through: (req: Request, next: Upstream) => Promise<Response>

beforeEach(() => {
  fx = createMcpFixtures()
  through = (req, next) => next(req)
  w = new ConnWorld(req => through(req, fx.fetch))
  w.ops = objectOps
})
afterEach(() => vi.restoreAllMocks())

const record = (): ConnectionRecord => w.raw(ID) as ConnectionRecord
const count = (rpc: string) => fx.log.for(HOSTS.legacy, '/mcp').filter(e => e.rpc === rpc).length
const read = () => w.core(ID).connectionCall(ID, { kind: 'read', tool: 'notes_read', args: { id: 'secret-n1' } })
const freshRead = () => {
  const core = w.core(ID)
  return callFresh({ read: () => record(), now: () => w.clock.ms, call: req => core.connectionCall(ID, req), commit: () => null }, { kind: 'read', tool: 'notes_read', args: { id: 'n1' } })
}

async function live(): Promise<void> {
  expect((await G.prepareConnection(w.deps(), server, { actor: firstAdmin, slug: 'helpdesk', binding: binding(URL_2025, { path: 'none' }) })).ok).toBe(true)
  expect((await G.listConnectionTools(w.deps(), server, { actor: firstAdmin, accountId: ID })).ok).toBe(true)
  const tool = record().tools.find(t => t.name === 'notes_read')!
  expect(await G.confirmConnectionTools(w.deps(), server, { actor: firstAdmin, accountId: ID, generation: record().generation, ifRev: record().policyRev, tools: [{ name: tool.name, defHash: tool.defHash, mode: 'read' }] })).toMatchObject({ ok: true })
}

describe('two reads on a stale list share one list', () => {
  it('parallel reads list once and both are sent; the next stale read lists again', async () => {
    await live()
    w.clock.ms += LIST_TTL.legacyMs
    const lists = count('tools/list')
    expect(await freshRead()).toMatchObject({ ok: true })
    const one = count('tools/list') - lists
    w.clock.ms += LIST_TTL.legacyMs
    const [a, b] = await Promise.all([freshRead(), freshRead()])
    expect([a.ok, b.ok]).toEqual([true, true])
    expect(count('tools/list')).toBe(lists + one * 2)
    expect(count('tools/call')).toBe(3)
  })

  it('a refresh that failed is shared too and never kept; a list someone asked for always goes to the server itself', async () => {
    await live()
    w.clock.ms += LIST_TTL.legacyMs
    let refused = 0
    through = async (req, next) => ((await req.clone().text()).includes('"tools/list"') ? (refused++, new Response('', { status: 500 })) : next(req))
    const core = w.core(ID)
    await Promise.all([freshRead(), freshRead()])
    const shared = refused
    expect(shared).toBeGreaterThan(0)
    const [c, d] = await Promise.all([core.connectionCall(ID, { kind: 'list' }), core.connectionCall(ID, { kind: 'list' })])
    expect([c.ok, d.ok]).toEqual([false, false])
    expect(refused).toBe(shared * 3)
    through = (req, next) => next(req)
    const lists = count('tools/list')
    expect(await core.connectionCall(ID, { kind: 'list', shared: true })).toMatchObject({ ok: true })
    expect(count('tools/list')).toBeGreaterThan(lists)
  })
})

describe("a call's log line says where its time went", () => {
  const lines = (spy: { mock: { calls: unknown[][] } }) => spy.mock.calls.map(c => JSON.parse(String(c[0])) as Record<string, unknown>).filter(l => l.event === 'mcp_call')

  it('a read names its era, its requests and whether it reused a session; a failed one names each request, never its content', async () => {
    await live()
    const spy = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    expect(await read()).toMatchObject({ ok: true })
    expect(await read()).toMatchObject({ ok: true })
    through = async (req, next) => ((await req.clone().text()).includes('"tools/call"') ? new Response('', { status: 500 }) : next(req))
    expect(await read()).toMatchObject({ ok: false })
    const [first, second, failed] = lines(spy)
    expect(first).toMatchObject({ era: 'legacy', hops: 3, session: 'new', code: 'ok' })
    expect(second).toMatchObject({ era: 'legacy', hops: 1, session: 'reused', code: 'ok' })
    expect(first!.steps).toBeUndefined()
    expect(typeof first!.dnsMs).toBe('number')
    expect(failed).toMatchObject({ hops: 1, session: 'reused' })
    expect(failed!.steps).toMatch(/^call:\w+:response:500@\d+\+\d+$/)
    expect(JSON.stringify(lines(spy))).not.toContain('secret-n1')
  })
})

describe('a server that never answers the first handshake of a turn', () => {
  /** Holds the next `times` `initialize` requests with no answer (until the hub gives up on them). */
  const holdInitialize = (times: number) => {
    let left = times
    through = async (req, next) => {
      if (left > 0 && (await req.clone().text()).includes('"initialize"')) {
        left--
        return new Promise<Response>((_, reject) => req.signal.addEventListener('abort', () => reject(req.signal.reason), { once: true }))
      }
      return next(req)
    }
    return () => times - left
  }

  it("a stale list's refresh whose handshake hangs starts once more: the read is answered", async () => {
    await live()
    w.clock.ms += LIST_TTL.legacyMs
    const held = holdInitialize(1)
    const calls = count('tools/call')
    expect(await freshRead()).toMatchObject({ ok: true })
    expect(held()).toBe(1)
    expect(count('tools/call')).toBe(calls + 1)
    // The refresh itself stored a new whole list: no failed refresh recorded (the read would go out on the old one).
    expect(record().lastError).toBeNull()
    expect(record().list).toMatchObject({ complete: true, fetchedAtMs: w.clock.ms })
  })

  it("a read's own handshake that hangs starts once more on a new connection; its log line counts both attempts' requests", async () => {
    await live()
    const held = holdInitialize(1)
    const calls = count('tools/call')
    const spy = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    expect(await read()).toMatchObject({ ok: true })
    expect(held()).toBe(1)
    expect(count('tools/call')).toBe(calls + 1)
    const line = spy.mock.calls.map(c => JSON.parse(String(c[0])) as Record<string, unknown>).find(l => l.event === 'mcp_call')
    // The held `initialize`; the failed attempt dropped the cached era, so the second probes again: discover,
    // `initialize`, `notifications/initialized` and the call.
    expect(line).toMatchObject({ code: 'ok', session: 'new', era: 'legacy' })
    expect(line!.hops).toBe(5)
  })

  it('a read whose handshake the server never answers, twice, fails as unavailable with no tools/call', async () => {
    await live()
    const held = holdInitialize(2)
    const calls = count('tools/call')
    expect(await read()).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'no' })
    expect(held()).toBe(2)
    expect(count('tools/call')).toBe(calls)
  })
})

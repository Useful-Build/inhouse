// Count guard: what one `tools/list` costs the Worker on the routes the runner's root reads for a kept process (once
// per server on its first turn, after its CLI is up, and once before each later turn's message: runner/src/server/
// kept-tools.ts; the session reconnects only a server whose list gained a tool), through the egress's own dispatch over
// counting fakes. No clock. Ways it can go wrong, written first:
//  - a list makes another BrandAgent call (a second token check, a record) or another hub listing;
//  - the `actions` list's D1 reads go back to waiting on each other (the ceiling, then the connection copy, then the
//    acting member), so one list is three D1 trips in a row before the hub's; or the acting member is read with no
//    connection (a read for nothing, on every list and every connected call);
//  - a reconnect's `initialize` starts costing what a list does on `actions` (it reads nothing);
//  - a write list the hub marked short is kept for the turn (the next list in it stays short) or isn't marked, so the
//    root takes a tool it lacks for removed and ends the kept process; or a call to a tool such a list lacks is told
//    there is no such tool.
// What a kept turn costs the runner (reads, reconnects) is pinned in runner/test/run/keep.test.ts and session-kept.test.ts.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { countGuard } from '../../shared/testing/count-guard.ts'
import { PARTIAL_LIST_META } from '../../shared/list-cut.ts'
import type { CallerScope, HubResult, ToolInfo } from '../../hub/index/contract.ts'
import type { ConnectionWriteTools } from '../do/brand-agent/write-tools.ts'
import { copiedConnection, world } from '../outbox/test-support.ts'
import { actingMemberFor } from '../routines/acting.ts'
import { addPerson } from '../routines/test-kit.ts'
import { countingD1 } from '../testing/counting-d1.ts'
import { connectedCall, connectedWrites, type ActionsRouteDeps } from './actions.ts'
import { HubTurnCache, hubRouteDeps } from './hub.ts'
import type { ReadGatewayLike } from './hub.ts'
import { handleEgress } from './index.ts'
import { egressRequest, GRANT, harness, NO_CAPTURE } from './testing/harness.ts'

const FILE = 'server/egress/tools-list-counts.test.ts'
const PATH = "per tool list the root reads for a kept process"
const json = { 'content-type': 'application/json' }
const LIST = { jsonrpc: '2.0', id: 1, method: 'tools/list' }
const INITIALIZE = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'cli', version: '0' } } }
const NOTES: ConnectionWriteTools = {
  accountId: 'mcp:notes', label: 'Notes desk', generation: 7, policyRev: 3, paused: false, live: true, trusted: false,
  writeTools: [{ name: 'notes_write', mode: 'ask', hubName: 'notes_notes_write', defHash: 'b'.repeat(64), description: 'Add a note.', inputSchema: { type: 'object' } }],
}

beforeEach(async () => {
  await world(env.DB)
  await addPerson(GRANT.memberId, 'member')
})

async function actionsSetup() {
  const h = await harness()
  const d1 = countingD1(env.DB)
  h.rpc.writeToolsAnswer = [NOTES]
  const actions: ActionsRouteDeps = { db: d1.db, rpc: h.rpc, now: () => 0, sleep: async () => {}, requestId: () => 'req-1', log: e => void h.logs.push(e) }
  return { h, d1, deps: { ...h.deps, actions } }
}

describe('`actions`: one list', () => {
  it.each([
    ['a brand with a connected tool', 'mcp:notes', 4, 2, ['checkRunToken', 'writeTools']],
    ['a brand with none (no acting member read, the hub not asked)', null, 3, 1, ['checkRunToken']],
  ] as const)('%s: the ceiling and whether this is a fix\'s task beside the connection copy, then the acting member only for a connection, and the BrandAgent calls it always made', async (_what, connection, reads, inARow, calls) => {
    await copiedConnection(env.DB, connection)
    const { h, d1, deps } = await actionsSetup()
    const res = await handleEgress(egressRequest('/actions/', { body: LIST, headers: json }), deps, NO_CAPTURE)
    expect(res.status).toBe(200)
    const names = ((await res.json()) as { result: { tools: { name: string }[] } }).result.tools.map(t => t.name)
    expect(names.includes('notes_notes_write')).toBe(connection !== null)
    expect(d1.n.reads, countGuard(PATH, '`actions` D1 reads (the ceiling, whether this is a fix\'s task, the connection copy, the acting member only with a connection)', FILE)).toBe(reads)
    expect(d1.n.inARow, countGuard(PATH, '`actions` D1 reads in a row (the ceiling and the fix beside the connection copy)', FILE)).toBe(inARow)
    expect(h.rpc.calls.map(c => c.method), countGuard(PATH, '`actions` BrandAgent calls (the token check, the hub\'s write tools)', FILE)).toEqual(calls)
  })

  it.each([
    ['a connection', 'mcp:notes', 2],
    ['none', null, 1],
  ] as const)('the connected writes (a connected call, a script proposal) with %s: the acting member read only for a connection', async (_what, connection, reads) => {
    await copiedConnection(env.DB, connection)
    const { d1, deps } = await actionsSetup()
    await connectedWrites(deps.actions, { ownerId: GRANT.memberId, chatId: GRANT.chatId, connectionsOff: [] })
    expect(d1.n.reads, countGuard(PATH, '`actions` connected-writes D1 reads (the connection copy, then the acting member only with one)', FILE)).toBe(reads)
  })

  it("a write list the hub marked short is said short and read again on the turn's next list; the whole one is kept, unmarked", async () => {
    await copiedConnection(env.DB, 'mcp:notes')
    const { h, deps } = await actionsSetup()
    const cached = { ...deps, actions: { ...deps.actions, turnCache: new HubTurnCache() } }
    const list = async () => ((await (await handleEgress(egressRequest('/actions/', { body: LIST, headers: json }), cached, NO_CAPTURE)).json()) as { result: { tools: { name: string }[]; _meta?: unknown } }).result
    const reads = () => h.rpc.calls.filter(c => c.method === 'writeTools').length
    h.rpc.writeToolsPartial = true
    const short = await list()
    expect(short._meta).toEqual({ [PARTIAL_LIST_META]: true })
    expect(short.tools.map(t => t.name)).toContain('notes_notes_write')
    h.rpc.writeToolsPartial = false
    const whole = await list()
    expect(whole).not.toHaveProperty('_meta')
    await list()
    expect(reads(), countGuard(PATH, "`actions` hub write-list reads in one turn (a short one isn't kept, the whole one is)", FILE)).toBe(2)
  })

  it("a call to a write tool a short list lacks is refused for now, not as no such tool; a whole list's lack still is", async () => {
    await copiedConnection(env.DB, 'mcp:notes')
    const { h, deps } = await actionsSetup()
    const run = { ownerId: GRANT.memberId, chatId: GRANT.chatId, connectionsOff: [] }
    h.rpc.writeToolsAnswer = []
    h.rpc.writeToolsPartial = true
    expect(await connectedCall(deps.actions, run, 'notes_notes_write', {})).toEqual({ refused: expect.objectContaining({ isError: true, structuredContent: expect.objectContaining({ error: 'unavailable' }) }) })
    h.rpc.writeToolsPartial = false
    expect(await connectedCall(deps.actions, run, 'notes_notes_write', {})).toBeNull()
  })

  it('a call to a write tool of a switched-off connection says so, on a short list and a whole one', async () => {
    await copiedConnection(env.DB, 'mcp:notes')
    const { h, deps } = await actionsSetup()
    const run = { ownerId: GRANT.memberId, chatId: GRANT.chatId, connectionsOff: ['mcp:notes'] }
    h.rpc.writeToolsAnswer = []
    const off = { refused: expect.objectContaining({ isError: true, structuredContent: expect.objectContaining({ error: 'connection_off' }) }) }
    for (const partial of [true, false]) {
      h.rpc.writeToolsPartial = partial
      expect(await connectedCall(deps.actions, run, 'notes_notes_write', {})).toEqual(off)
    }
    expect(await connectedCall(deps.actions, { ...run, connectionsOff: ['mcp:note'] }, 'notes_notes_write', {})).toBeNull()
  })

  it('a reconnect\'s `initialize` reads nothing and asks the BrandAgent only for the token', async () => {
    const { h, d1, deps } = await actionsSetup()
    expect((await handleEgress(egressRequest('/actions/', { body: INITIALIZE, headers: json }), deps, NO_CAPTURE)).status).toBe(200)
    expect(d1.n.reads, countGuard(PATH, '`actions` initialize D1 reads', FILE)).toBe(0)
    expect(h.rpc.calls.map(c => c.method), countGuard(PATH, '`actions` initialize BrandAgent calls', FILE)).toEqual(['checkRunToken'])
  })
})

describe('`apps` (the hub): one list', () => {
  it('one token check, one hub listing and one acting-member read; a reconnect\'s `initialize` then list costs the listing once', async () => {
    const d1 = countingD1(env.DB)
    let lists = 0
    const hub: ReadGatewayLike = {
      listTools: async (_scope: CallerScope) => (lists++, { ok: true, value: [{ name: 'desk_search', connector: 'mcp', description: 'A tool.', inputSchema: { type: 'object' }, source: 'mcp:desk', trust: 'own' }] } satisfies HubResult<ToolInfo[]>),
      callTool: async () => ({ ok: true, value: { data: {} } }),
    }
    const guard = { ownTokens: async () => new Set<string>(), anyTainted: async () => false }
    const h = await harness()
    const deps = { ...h.deps, hub: { ...hubRouteDeps(hub, () => {}, guard, g => actingMemberFor(d1.db, { ownerId: g.memberId, chatId: g.chatId })), turnCache: new HubTurnCache() } }
    expect((await handleEgress(egressRequest('/hub/', { body: LIST, headers: json }), deps, NO_CAPTURE)).status).toBe(200)
    expect(lists, countGuard(PATH, '`apps` hub listings per list', FILE)).toBe(1)
    expect(d1.n.reads, countGuard(PATH, '`apps` D1 reads per list (the acting member)', FILE)).toBe(1)
    expect(h.rpc.calls.map(c => c.method), countGuard(PATH, '`apps` BrandAgent calls per list', FILE)).toEqual(['checkRunToken'])
    // What a reconnect adds on top, the cost the tools check saves when the list didn't move: its `initialize` reads the
    // list and its `tools/list` is answered from that read.
    for (const body of [INITIALIZE, LIST]) expect((await handleEgress(egressRequest('/hub/', { body, headers: json }), deps, NO_CAPTURE)).status).toBe(200)
    expect(lists, countGuard(PATH, '`apps` hub listings after a reconnect\'s initialize and list (one for both)', FILE)).toBe(2)
    expect(d1.n.reads, countGuard(PATH, '`apps` acting-member reads in one turn (the turn cache)', FILE)).toBe(1)
  })
})

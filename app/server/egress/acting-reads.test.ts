// What a former Admin's agent may read through a connection of their own the hub hasn't removed yet: nothing. On the
// real D1 and the real acting read (routines/acting.ts), over a hub that keeps its own two rules as connections/read.ts
// does: a personal connection is its owner's alone, and one in the scope's `connectionsOff` isn't there, in a script too.
// Ways it can fail, written down first:
//  1. a Member's agent is offered their own connection's read tools, or a call or a script reaches it;
//  2. the member read ahead of the first call comes without what is off, so that call reads through it;
//  3. an Admin's own, or a team connection, a Member's included, is lost;
//  4. what the message switched off is dropped for it, or a list kept from before the role change is served after it;
//  5. a read of the member that fails lets the call go on.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { CallerScope, HubErrorCode, HubResult, ToolInfo } from '../../hub/index/contract.ts'
import type { RunGrant } from '../do/brand-agent/tokens.ts'
import { ADMIN, ASKER, fresh, world } from '../outbox/test-support.ts'
import { actingFor } from '../routines/acting.ts'
import { readActingAhead } from './acting-ahead.ts'
import { runOf } from './actions.ts'
import { HUB_TURN_CACHE_MS, HubTurnCache, handleHub, type HubRouteDeps, type ReadGatewayLike } from './hub.ts'

const db = env.DB
const T0 = 1_800_000_000_000
/** Who owns each connection at the hub: null is the whole team's. */
const OWNERS: Record<string, string | null> = { 'mcp:membersown': ASKER, 'mcp:adminsown': ADMIN, 'mcp:team': null, 'mcp:desk': null }
const read = (accountId: string): string => `${accountId.slice(4)}_search`

function setup(memberId: string, connectionsOff?: string[]) {
  const reached: string[] = []
  const there = (scope: CallerScope, id: string): boolean =>
    (OWNERS[id] === null || OWNERS[id] === scope.actingMemberId) && !(scope.kind === 'run' && scope.connectionsOff?.includes(id))
  const listed = (scope: CallerScope): ToolInfo[] => [
    ...Object.keys(OWNERS).filter(id => there(scope, id)).map(id => ({ name: read(id), connector: 'mcp', description: 'Search.', inputSchema: { type: 'object' }, source: id, trust: 'trusted' as const })),
    { name: 'code_run', connector: 'code', description: 'Run a script.', inputSchema: { type: 'object' }, source: 'code', trust: 'own' },
  ]
  const unknown = { ok: false as const, error: { code: 'unknown_tool' as HubErrorCode, message: 'unknown tool' } }
  const hub: ReadGatewayLike = {
    listTools: async (scope, options): Promise<HubResult<ToolInfo[]>> => ({ ok: true, value: listed(scope).filter(t => options?.name === undefined || t.name === options.name) }),
    callTool: async (scope, name, args) => {
      // The script reads the connection its code names.
      const id = name === 'code_run' ? (args as { code: string }).code : Object.keys(OWNERS).find(o => read(o) === name)!
      if (!there(scope, id)) return unknown
      reached.push(id)
      return { ok: true, value: { data: name === 'code_run' ? 'read' : { texts: ['read'], dropped: 0 } } }
    },
  }
  const clock = { now: T0 }
  let reads = 0
  const deps: HubRouteDeps = {
    hub, now: () => clock.now, requestId: () => fresh('req'), log: () => {}, turnCache: new HubTurnCache(),
    actingMember: g => (reads++, actingFor(db, runOf(g))),
  }
  const grant: RunGrant = {
    turnId: fresh('t'), runId: 'r_reads', chatId: 'c_reads', memberId, sessionId: '00000000-0000-4000-8000-0000000000e5', model: 'claude-sonnet-5-6',
    sideModel: 'claude-haiku-5-5', expiresAtMs: T0 + 3_600_000, ...(connectionsOff ? { connectionsOff } : {}),
  }
  const post = async (method: string, params: Record<string, unknown>) => {
    const res = await handleHub(new Request('https://egress.invalid/hub/', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    }), grant, deps)
    return ((await res.json()) as { result: { tools: { name: string }[]; isError?: boolean } }).result
  }
  return {
    deps, grant, clock, reached, memberReads: () => reads,
    connect: () => post('initialize', { protocolVersion: '2025-11-25' }),
    list: async () => (await post('tools/list', {})).tools.map(t => t.name).filter(n => n !== 'code_run').sort(),
    call: async (id: string) => (await post('tools/call', { name: read(id), arguments: {} })).isError !== true,
    script: async (id: string) => (await post('tools/call', { name: 'code_run', arguments: { code: id } })).isError !== true,
  }
}

beforeEach(async () => {
  await world(db)
  await db.prepare('DELETE FROM tool_connections').run()
  for (const [id, owner] of Object.entries(OWNERS)) {
    await db.prepare(
      `INSERT INTO tool_connections (account_id, slug, name, about, transport, path, state, trusted, admin_may_sign_in, paused, generation, policy_rev, synced_at_ms, owner, owner_known, req_id)
       VALUES (?, ?, 'Tool', '', 'https', 'none', 'live', 1, 0, 0, 1, 1, 1, ?, 1, 'req_test')`).bind(id, id.slice(4), owner).run()
  }
})

describe("a former Admin's own connection the hub still holds", () => {
  it("isn't offered, called or read by a script; the team's tools are, as before", async () => {
    const w = setup(ASKER)
    expect(await w.list()).toEqual(['desk_search', 'team_search'])
    expect(await w.call('mcp:membersown')).toBe(false)
    expect(await w.script('mcp:membersown')).toBe(false)
    expect(w.reached).toEqual([])
    expect(await w.call('mcp:team')).toBe(true)
    expect(await w.script('mcp:team')).toBe(true)
    expect(w.reached).toEqual(['mcp:team', 'mcp:team'])
    // One lookup, kept for the turn.
    expect(w.memberReads()).toBe(1)
  })

  it('is off from the member read ahead too: the first call makes no read of its own and is refused', async () => {
    const w = setup(ASKER)
    await readActingAhead(w.grant, w.deps)
    expect(await w.script('mcp:membersown')).toBe(false)
    expect(await w.call('mcp:membersown')).toBe(false)
    expect(w.reached).toEqual([])
    expect(w.memberReads()).toBe(1)
  })

  it('is off beside what the message switched off, never in its place', async () => {
    const w = setup(ASKER, ['mcp:desk', 'mcp:membersown'])
    expect(await w.list()).toEqual(['team_search'])
    expect(await w.script('mcp:desk')).toBe(false)
  })
})

describe("an active Admin's own connection", () => {
  it('is offered, called and read by a script as before; nobody else\'s is', async () => {
    const w = setup(ADMIN)
    expect(await w.list()).toEqual(['adminsown_search', 'desk_search', 'team_search'])
    expect(await w.call('mcp:adminsown')).toBe(true)
    expect(await w.script('mcp:adminsown')).toBe(true)
    expect(await w.call('mcp:membersown')).toBe(false)
    expect(w.reached).toEqual(['mcp:adminsown', 'mcp:adminsown'])
  })

  it('made a Member mid-turn: once the member is read again, neither the kept list nor the kept entry serves it', async () => {
    const w = setup(ADMIN)
    // The member read first, the list and the tool's entry kept a while after it: they are still young when it expires.
    await readActingAhead(w.grant, w.deps)
    w.clock.now += HUB_TURN_CACHE_MS - 1
    await w.connect()
    expect(await w.call('mcp:adminsown')).toBe(true)
    await db.prepare("UPDATE members SET role = 'member' WHERE id = ?").bind(ADMIN).run()
    w.clock.now += 1
    expect(await w.list()).toEqual(['desk_search', 'team_search'])
    expect(await w.call('mcp:adminsown')).toBe(false)
    expect(w.reached).toEqual(['mcp:adminsown'])
  })
})

it('a member read that fails stops the call before the hub: nothing is listed or read', async () => {
  for (const act of ['list', 'call', 'script'] as const) {
    const w = setup(ASKER)
    w.deps.actingMember = async () => { throw new Error('D1 is away') }
    await expect(w[act]('mcp:membersown')).rejects.toThrow('D1 is away')
    expect(w.reached).toEqual([])
  }
})

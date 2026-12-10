// Count guard: what one connected tool call costs the Worker, through the egress's own dispatch, over counting fakes
// (the BrandAgent calls, the hub's listings and calls, the acting member's D1 read, the leak guard's lookups). No clock.
// Ways it can go wrong, written first:
//  - a tool call makes another BrandAgent call (a token check, a record) or another D1 read before it reaches the hub;
//  - the listing or the acting member is read again for every call of one turn (the turn cache is gone);
//  - the call's audit entry is stored with more than the one BrandAgent call, or a call waits on a second one;
//  - a call to an own or trusted tool starts looking up the leak guard's tokens.
// The audit entry's wait on the runner's side (acked before the Worker's answer unless the call can propose a write) is
// pinned in runner/test/run/audit-background.test.ts. The cache's own rules are pinned in hub.test.ts ("the turn cache").
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { countGuard } from '../../shared/testing/count-guard.ts'
import type { CallerScope, HubResult, ToolInfo } from '../../hub/index/contract.ts'
import { actingMemberFor } from '../routines/acting.ts'
import { addPerson } from '../routines/test-kit.ts'
import { countingD1 } from '../testing/counting-d1.ts'
import { handleEgress } from './index.ts'
import { HubTurnCache, hubRouteDeps } from './hub.ts'
import type { ReadGatewayLike } from './hub.ts'
import { egressRequest, GRANT, harness, NO_CAPTURE } from './testing/harness.ts'

const FILE = 'server/egress/hub-counts.test.ts'
const PATH = 'per connected tool call'
/** Calls of one turn: the cache serves the second and third. */
const CALLS = 3

const tool = (name: string, trust: ToolInfo['trust']): ToolInfo =>
  ({ name, connector: 'mcp', description: 'A tool.', inputSchema: { type: 'object' }, source: 'mcp:desk', trust })
const callBody = (name: string) => ({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { q: 'anna.order@example.com' } } })
const auditBody = (n: number) => ({ turnId: GRANT.turnId, n, entry: { hook: 'PreToolUse', toolName: 'mcp__apps__desk_search', toolUseId: `tu_${n}`, decision: 'allow', input: { q: 'x' } } })

/** What the hub was asked, and the egress's dependencies over it. */
async function setup(trust: ToolInfo['trust']) {
  await addPerson(GRANT.memberId, 'member')
  const d1 = countingD1(env.DB)
  const asked = { lists: 0, calls: 0, ownTokens: 0, anyTainted: 0 }
  const hub: ReadGatewayLike = {
    listTools: async (_scope: CallerScope) => (asked.lists++, { ok: true, value: [tool('desk_search', trust)] } satisfies HubResult<ToolInfo[]>),
    callTool: async () => (asked.calls++, { ok: true, value: { data: { count: 2 } } }),
  }
  const guard = {
    ownTokens: async () => (asked.ownTokens++, new Set<string>()),
    anyTainted: async () => (asked.anyTainted++, false),
  }
  const h = await harness()
  h.deps = {
    ...h.deps,
    hub: { ...hubRouteDeps(hub, () => {}, guard, g => actingMemberFor(d1.db, { ownerId: g.memberId, chatId: g.chatId })), turnCache: new HubTurnCache() },
  }
  return { h, asked, d1 }
}

/** `CALLS` tool calls of one turn, each followed by its audit entry, as the runner sends them. */
async function oneTurnOfCalls(h: Awaited<ReturnType<typeof setup>>['h']) {
  for (let n = 0; n < CALLS; n++) {
    const res = await handleEgress(egressRequest('/hub/', { body: callBody('desk_search'), headers: { 'content-type': 'application/json' } }), h.deps, NO_CAPTURE)
    expect(res.status).toBe(200)
    const audit = await handleEgress(egressRequest('/audit/', { body: auditBody(n), headers: { 'content-type': 'application/json' } }), h.deps, NO_CAPTURE)
    expect(audit.status).toBe(204)
  }
}

describe('a connected tool call, three in one turn', () => {
  it('reads the hub\'s listing and the acting member once, calls the hub every time, and makes 3 BrandAgent calls per call and its entry', async () => {
    const { h, asked, d1 } = await setup('own')
    await oneTurnOfCalls(h)
    expect(asked.lists, countGuard(PATH, 'hub listings in a turn of 3 calls', FILE)).toBe(1)
    expect(d1.n.reads, countGuard(PATH, 'D1 reads (the acting member) in a turn of 3 calls', FILE)).toBe(1)
    expect(asked.calls, countGuard(PATH, 'calls to the hub in a turn of 3 calls', FILE)).toBe(CALLS)
    // One token check on the hub route and one on the audit route, and the entry's one write: 3 per call, none awaited twice.
    expect(h.rpc.calls.map(c => c.method), countGuard(PATH, 'BrandAgent calls', FILE))
      .toEqual(Array.from({ length: CALLS }, () => ['checkRunToken', 'checkRunToken', 'writeToolCall']).flat())
    expect(h.waits, countGuard(PATH, 'background tasks started by the Worker (it starts none)', FILE)).toHaveLength(0)
    expect(asked.ownTokens + asked.anyTainted, countGuard(PATH, 'leak guard lookups for an own tool', FILE)).toBe(0)
  })

  it('an untrusted tool makes the leak guard\'s 2 lookups per call and no more hub round trips or reads', async () => {
    const { h, asked, d1 } = await setup('untrusted')
    await oneTurnOfCalls(h)
    expect(asked.ownTokens, countGuard(PATH, 'leak guard own-token lookups for an untrusted tool in 3 calls', FILE)).toBe(CALLS)
    expect(asked.anyTainted, countGuard(PATH, 'leak guard taint lookups for an untrusted tool in 3 calls', FILE)).toBe(CALLS)
    expect(asked.lists + asked.calls, countGuard(PATH, 'hub round trips for an untrusted tool in 3 calls (1 listing, 3 calls)', FILE)).toBe(1 + CALLS)
    expect(d1.n.reads, countGuard(PATH, 'D1 reads (the acting member) for an untrusted tool in 3 calls', FILE)).toBe(1)
  })
})

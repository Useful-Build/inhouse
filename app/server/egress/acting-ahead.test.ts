// A turn's acting member is read ahead of its first tool call (acting-ahead.ts), through the egress's own dispatch,
// over fakes and barriers. No clock. Ways it can go wrong, written first:
//  - the first tool call of a turn still reads the acting member itself, on top of its wait for the token check;
//  - the read ahead holds up the call that started it, or its failure fails that call or the tool call;
//  - a prestart token, or a refused one, starts a read; a turn's calls landing together start more than one;
//  - the member read for one turn or person is served to another.
import { describe, expect, it } from 'vitest'
import type { CallerScope, HubResult, ToolInfo } from '../../hub/index/contract.ts'
import type { RunGrant } from '../do/brand-agent/tokens.ts'
import { readActingAhead } from './acting-ahead.ts'
import { HubTurnCache, turnKey, type HubRouteDeps, type ReadGatewayLike } from './hub.ts'
import { handleEgress } from './index.ts'
import { deferred, egressRequest, FakeEgressRpc, GRANT, harness, NO_CAPTURE } from './testing/harness.ts'

const tool: ToolInfo = { name: 'desk_search', connector: 'mcp', description: 'A tool.', inputSchema: { type: 'object' }, source: 'mcp:desk', trust: 'own' }
/** A connection of theirs that is off for them. */
const OFF = ['mcp:own']
const json = { 'content-type': 'application/json' }
const toolCall = () => egressRequest('/hub/', { body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'desk_search', arguments: {} } }, headers: json })
/** A call of the turn that is no tool call: the audit record the runner sends before one. */
const earlier = (n = 0) =>
  egressRequest('/audit/', { body: { turnId: GRANT.turnId, n, entry: { hook: 'PreToolUse', toolName: 'mcp__apps__desk_search', toolUseId: `tu_${n}`, decision: 'allow', input: {} } }, headers: json })

/** The egress over a hub that records what it was asked, with `read` as the acting member's read. */
async function setup(read: (grant: RunGrant) => Promise<string | null>, grant: RunGrant = GRANT, rpc?: FakeEgressRpc) {
  const h = await harness(rpc ? { rpc } : {}, grant)
  const asked: { reads: RunGrant[]; scopes: CallerScope[] } = { reads: [], scopes: [] }
  const hub: ReadGatewayLike = {
    listTools: async scope => (asked.scopes.push(scope), { ok: true, value: [tool] } satisfies HubResult<ToolInfo[]>),
    callTool: async scope => (asked.scopes.push(scope), { ok: true, value: { data: null } }),
  }
  const cache = new HubTurnCache()
  const hubDeps: HubRouteDeps = { hub, now: () => 0, requestId: () => 'req-1', log: () => undefined, turnCache: cache, actingMember: async g => (asked.reads.push(g), { reads: await read(g), off: OFF }) }
  h.deps = { ...h.deps, hub: hubDeps }
  return { h, asked, cache, hubDeps }
}

describe('the acting member, read ahead of the first tool call', () => {
  it('a turn\'s earlier call reads it in the background, and the first tool call makes no read of its own', async () => {
    const { h, asked } = await setup(async () => 'm_alice')
    expect((await handleEgress(earlier(), h.deps, NO_CAPTURE)).status).toBe(204)
    expect(asked.reads).toHaveLength(1)
    await Promise.all(h.waits)
    expect((await handleEgress(toolCall(), h.deps, NO_CAPTURE)).status).toBe(200)
    expect(asked.reads).toHaveLength(1)
    // The hub is asked as the member read ahead, for the listing and for the call.
    expect(asked.scopes.map(s => s.actingMemberId)).toEqual(['m_alice', 'm_alice'])
    // And without the connection the read ahead found off for them.
    expect(asked.scopes.map(s => (s.kind === 'run' ? s.connectionsOff : 'no run'))).toEqual([OFF, OFF])
  })

  it('the call that starts the read never waits for it', async () => {
    const gate = deferred<string | null>()
    const { h, asked } = await setup(() => gate.promise)
    expect((await handleEgress(earlier(), h.deps, NO_CAPTURE)).status).toBe(204)
    expect(asked.reads).toHaveLength(1)
    gate.resolve(null)
    await Promise.all(h.waits)
  })

  it('a turn\'s calls landing together start one read', async () => {
    const gate = deferred<string | null>()
    const { h, asked } = await setup(() => gate.promise)
    await Promise.all([handleEgress(earlier(0), h.deps, NO_CAPTURE), handleEgress(earlier(1), h.deps, NO_CAPTURE)])
    expect(asked.reads).toHaveLength(1)
    gate.resolve('m_alice')
    await Promise.all(h.waits)
    await handleEgress(earlier(2), h.deps, NO_CAPTURE)
    expect(asked.reads).toHaveLength(1)
  })

  it('a read that fails is logged by its name, fails no call and keeps nothing: the tool call reads for itself', async () => {
    let fail = true
    const { h, asked } = await setup(async () => {
      if (fail) throw new TypeError('private detail')
      return 'm_alice'
    })
    expect((await handleEgress(earlier(), h.deps, NO_CAPTURE)).status).toBe(204)
    await Promise.all(h.waits)
    expect(h.logs.filter(l => l.event === 'egress_acting_ahead_failed')).toEqual([{ event: 'egress_acting_ahead_failed', error: 'TypeError', runner: 'runner-0' }])
    fail = false
    expect((await handleEgress(toolCall(), h.deps, NO_CAPTURE)).status).toBe(200)
    expect(asked.reads).toHaveLength(2)
    expect(asked.scopes.map(s => s.actingMemberId)).toEqual(['m_alice', 'm_alice'])
  })

  it('a refused token starts no read', async () => {
    const rpc = new FakeEgressRpc()
    rpc.checkRunToken = async () => ({ refused: 'revoked' })
    const { h, asked } = await setup(async () => 'm_alice', GRANT, rpc)
    expect((await handleEgress(earlier(), h.deps, NO_CAPTURE)).status).toBe(401)
    expect(asked.reads).toHaveLength(0)
    expect(h.waits).toHaveLength(0)
  })

  it('a prestart token starts no read: it has no turn and calls no tool', async () => {
    const { asked, hubDeps } = await setup(async () => 'm_alice')
    expect(readActingAhead({ ...GRANT, turnId: 'prestart-1', runId: 'prestart-1', listOnly: true }, hubDeps)).toBeNull()
    expect(asked.reads).toHaveLength(0)
  })

  it('is kept for its own turn, run and person only, under the key the tool call reads', async () => {
    const { asked, cache, hubDeps } = await setup(async g => `acting-of-${g.memberId}`)
    await readActingAhead(GRANT, hubDeps)
    expect(cache.get(turnKey(GRANT, 'acting'), 0)).toEqual({ value: { reads: 'acting-of-m_alice', off: OFF } })
    for (const other of [{ ...GRANT, turnId: 't_turn2' }, { ...GRANT, runId: 'r_run2' }, { ...GRANT, memberId: 'm_bob' }, { ...GRANT, connectionsOff: ['mcp:desk'] }]) {
      expect(cache.get(turnKey(other, 'acting'), 0)).toBeUndefined()
      await readActingAhead(other, hubDeps)
    }
    expect(asked.reads).toHaveLength(5)
    // Kept already: nothing more to read.
    expect(readActingAhead(GRANT, hubDeps)).toBeNull()
  })

  it('without the turn cache or a reader there is nothing to read ahead', async () => {
    const { asked, hubDeps } = await setup(async () => 'm_alice')
    const { turnCache: _cache, ...uncached } = hubDeps
    const { actingMember: _read, ...unread } = hubDeps
    expect(readActingAhead(GRANT, uncached)).toBeNull()
    expect(readActingAhead(GRANT, unread)).toBeNull()
    expect(asked.reads).toHaveLength(0)
  })
})

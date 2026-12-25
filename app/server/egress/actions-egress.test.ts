// The `actions` route through the egress's dispatch (`handleEgress`, Stage 1 M2-D), on W1's fake BrandAgentRpc. Ways it
// can fail, written down first:
//  1. `/actions/` is reachable when the egress has no actions deps, or with a refused token (each refusal answered 401
//     and logged as the `actions` path, before any BrandAgent call or D1 read);
//  2. the token is checked against any route but `mcp`, so `/actions/` stays open after `mcp` closes;
//  3. the answer skips the leak check's capture (it runs on every `/hub/`, `/mcp/` and `/actions/` answer);
//  4. a tool that became a read mid-turn (Always allow on its card) is answered "no such tool", or runs any way but the
//     `/hub/` route's: past its leak check, uncaptured, or when the hub no longer lists it as a read;
//  5. the egress's sources name the hub's connect or delivery binding (the P5 boundary; the accounts come from BrandAgent).
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import type { TokenRefusal } from '../do/brand-agent/tokens.ts'
import type { ToolInfo, ToolNotListed } from '../../hub/index/contract.ts'
import { copiedConnection } from '../outbox/test-support.ts'
import { ACTION_WORDS, type ActionsRouteDeps } from './actions.ts'
import type { EgressDeps } from './deps.ts'
import { HubTurnCache, hubRouteDeps, type ReadGatewayLike } from './hub.ts'
import { handleEgress } from './index.ts'
import { egressRequest, FakeEgressRpc, harness, NO_CAPTURE, TOKEN } from './testing/harness.ts'

const list = { jsonrpc: '2.0', id: 1, method: 'tools/list' }
const json = { 'content-type': 'application/json' }

async function setup(rpc?: FakeEgressRpc) {
  const h = await harness(rpc ? { rpc } : {})
  const actions: ActionsRouteDeps = { db: env.DB, rpc: h.rpc, now: () => 0, sleep: async () => {}, requestId: () => 'req-1', log: e => void h.logs.push(e) }
  const deps: EgressDeps = { ...h.deps, actions }
  return { h, deps }
}

describe('/actions/ through the egress', () => {
  it('a live mcp grant reaches the route; the token is checked against `mcp`; the answer is captured', async () => {
    const { h, deps } = await setup()
    const captured: unknown[] = []
    const res = await handleEgress(egressRequest('/actions/', { body: list, headers: json }), deps, { captureTaint: async (_b, source) => { captured.push(source) } })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ jsonrpc: '2.0', id: 1, result: { tools: expect.any(Array) } })
    expect(h.rpc.callsOf('checkRunToken').map(c => c.args[1])).toEqual(['mcp'])
    expect(captured).toEqual([{ route: 'mcp' }])
    expect(JSON.stringify(h.logs)).not.toContain(TOKEN)
  })

  it.each<TokenRefusal>(['unknown', 'revoked', 'expired', 'closed'])('a %s token is 401 before anything else, logged as the actions path', async why => {
    const rpc = new FakeEgressRpc()
    rpc.checkRunToken = async (hash, route) => {
      rpc.calls.push({ method: 'checkRunToken', args: [hash, route] })
      return { refused: why }
    }
    const { h, deps } = await setup(rpc)
    const res = await handleEgress(egressRequest('/actions/', { body: list, headers: json }), deps, NO_CAPTURE)
    expect(res.status).toBe(401)
    expect(rpc.calls.map(c => c.method)).toEqual(['checkRunToken'])
    expect(h.logs).toContainEqual(expect.objectContaining({ event: 'egress_refused', route: 'mcp', path: 'actions', why }))
  })

  it('no actions deps: 404, nothing checked', async () => {
    const h = await harness()
    const res = await handleEgress(egressRequest('/actions/', { body: list, headers: json }), h.deps, NO_CAPTURE)
    expect(res.status).toBe(404)
    expect(h.rpc.calls).toEqual([])
  })

  describe('a call to a tool whose permission changed after the turn listed it', () => {
    const CALL = { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'notes_notes_search', arguments: { query: 'fern' } } }
    const LISTED: ToolInfo = { name: 'notes_notes_search', connector: 'mcp:notes', description: 'Search.', inputSchema: { type: 'object' }, source: 'mcp:notes', trust: 'untrusted' }
    async function moved(listed: ToolInfo[], partial = false, notListed?: ToolNotListed, params: { name: string; arguments: Record<string, unknown> } = CALL.params) {
      const s = await setup()
      s.h.rpc.writeToolsAnswer = []
      s.h.rpc.writeToolsPartial = partial
      const calls: unknown[][] = []
      const hub: ReadGatewayLike = {
        listTools: async () => ({ ok: true, value: listed, ...(notListed ? { notListed } : {}) }),
        callTool: async (_scope, name, args) => (calls.push([name, args]), { ok: true, value: { data: { texts: ['two notes'], dropped: 0 } } }),
      }
      const guard = { ownTokens: async () => new Set<string>(), anyTainted: async () => false }
      const captured: unknown[] = []
      await copiedConnection(env.DB, 'mcp:notes')
      try {
        const res = await handleEgress(egressRequest('/actions/', { body: { ...CALL, params }, headers: json }), { ...s.deps, hub: { ...hubRouteDeps(hub, () => {}, guard), turnCache: new HubTurnCache() } }, { captureTaint: async (_b, source) => { captured.push(source) } })
        return { body: (await res.json()) as { id: number; result: { content: { text: string }[]; isError?: boolean } }, calls, captured, rpc: s.h.rpc }
      } finally {
        await copiedConnection(env.DB, null)
      }
    }

    it.each([['the whole write list', false], ['a write list short of another connection', true]])('a read now runs as the read it is, framed and captured as its connection\'s, with no card (%s)', async (_what, partial) => {
      const r = await moved([LISTED], partial)
      expect(r.calls).toEqual([['notes_notes_search', { query: 'fern' }]])
      expect(r.body.id).toBe(7)
      expect(JSON.parse(r.body.result.content[0]!.text)).toMatchObject({ outside: true, source: 'mcp:notes', content: ['two notes'] })
      expect(r.captured).toEqual([{ route: 'hub', tool: 'notes_notes_search', accountId: 'mcp:notes' }])
      expect(r.rpc.callsOf('admitAction')).toEqual([])
    })

    it('one that is no read either is never run, and says so in the action\'s own words', async () => {
      const r = await moved([])
      expect(r.calls).toEqual([])
      expect(r.body.result).toMatchObject({ isError: true, content: [{ type: 'text', text: ACTION_WORDS.unknownTool }] })
      expect(r.captured).toEqual([{ route: 'mcp' }])
    })

    it.each([
      ['an empty name', { name: '', arguments: {} }],
      ['a name longer than any tool\'s', { name: 'a'.repeat(201), arguments: {} }],
      ['a message past the read route\'s own size', { name: 'notes_notes_search', arguments: { query: 'x'.repeat(65 * 1024) } }],
    ])('%s is refused in the action\'s own words, not the read route\'s', async (_what, params) => {
      const r = await moved([LISTED], false, undefined, params)
      expect(r.calls).toEqual([])
      expect(r.body.result).toMatchObject({ isError: true, content: [{ type: 'text', text: ACTION_WORDS.unknownTool }] })
    })

    it('one the hub says is an action keeps the action\'s own words, never "call the action", which this call was', async () => {
      const r = await moved([], true, { why: 'write_now', source: 'mcp:notes' })
      expect(r.calls).toEqual([])
      expect(r.body.result).toMatchObject({ isError: true, content: [{ type: 'text', text: ACTION_WORDS.unavailable }] })
    })
  })

  it('the egress\'s sources never name the connect or delivery binding (P5): the accounts come from BrandAgent', async () => {
    const sources = import.meta.glob('./*.ts', { query: '?raw', import: 'default', eager: true }) as Record<string, string>
    const names = Object.keys(sources).filter(f => !f.endsWith('.test.ts'))
    expect(names).toContain('./actions.ts')
    for (const f of names) expect(sources[f], f).not.toMatch(/HUB_DELIVERY|HUB_CONNECT|DeliveryGateway|ConnectGateway/)
  })
})

// Writes from a script in Node: the ready gateway's `callReadyTool` with `propose`, code_run over a
// stand-in sandbox (a function over the same ScriptApi the real one gets), tools-binding.ts's backend over the real
// connection stack and the fixture servers. The real sandbox runs the same path in proposals.workers.test.ts. Ways it
// could go wrong, written first:
//  - a write runs, or reaches a server, instead of being recorded (the control: a read in the same script does reach it);
//  - proposals are read from what the script returns, or ride inside `data`;
//  - a timeout or an error after a proposal still hands the proposals over;
//  - a call that wasn't admitted (no `propose`) proposes instead of throwing;
//  - a proposal counts as one of the MAX_CALLS upstream calls, or the read past MAX_CALLS gets through;
//  - an untrusted, paused or unconfirmed connection's write is proposable;
//  - more than 50 proposals, or a script changing an argument after proposing it, changes the recorded set.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMcpFixtures, type McpFixtures } from '../../test/upstreams/mcp/index'
import { HOSTS } from '../../test/upstreams/mcp/wire'
import type { CallerScope, CallToolValue, HubResult } from '../index/contract'
import { SCRIPT_PROPOSALS_MAX } from '../index/contract'
import { ok } from '../index/errors'
import { buildRegistry, callReadyTool, type HubConnector, type ReadyGatewayDeps } from '../registry/registry'
import { connectors } from '../connectors/index'
import * as G from '../connections/gateway'
import { objectOps } from '../connections/hooks'
import { connectionReads } from '../connections/read'
import type { ConnectionRecord } from '../connections/record'
import { binding, ConnWorld, firstAdmin, server } from '../connections/testing/kit'
import { CODE_CALLS_MESSAGE, DISPATCH_MESSAGE, MAX_PROPOSING_DISPATCHES, ScriptApi } from './api'
import { MAX_CALLS } from './caps'
import { COMPILED_WRITE_TOOLS, MAX_PROPOSAL_BYTES, ProposalList, PROPOSALS_BYTES_MESSAGE, PROPOSALS_FULL_MESSAGE, scriptTools } from './tools-binding'
import type { CodeMode, CodeModeOutcome } from './types'

const MODERN = `https://${HOSTS.modern}`
const run: CallerScope = { kind: 'run', runId: 'run-k3', principalId: 'p-1', requestId: 'req-k3' }
const id = (slug: string) => `mcp:${slug}`

let fx: McpFixtures
let w: ConnWorld

beforeEach(() => {
  fx = createMcpFixtures()
  w = new ConnWorld(req => fx.fetch(req))
  w.ops = objectOps
})

const record = (slug: string): ConnectionRecord => w.raw(id(slug)) as ConnectionRecord
const toolCalls = (url: string) => {
  const u = new URL(url)
  return fx.log.for(u.host, u.pathname).filter(e => e.rpc === 'tools/call')
}

/** Prepares a connection on `url`, lists it, confirms `reads` and `writes`, and sets its trust. */
async function connect(slug: string, url: string, o: { reads?: string[]; writes?: string[]; trusted: boolean }): Promise<void> {
  expect((await G.prepareConnection(w.deps(), server, { actor: firstAdmin, slug, binding: binding(url) })).ok).toBe(true)
  expect((await G.listConnectionTools(w.deps(), server, { actor: firstAdmin, accountId: id(slug) })).ok).toBe(true)
  const r = record(slug)
  const pick = (name: string, mode: 'read' | 'write') => ({ name, defHash: r.tools.find(t => t.name === name)!.defHash, mode })
  const confirmed = await G.confirmConnectionTools(w.deps(), server, {
    actor: firstAdmin, accountId: id(slug), generation: r.generation, ifRev: r.policyRev,
    tools: [...(o.reads ?? []).map(n => pick(n, 'read')), ...(o.writes ?? []).map(n => pick(n, 'write'))],
  })
  expect(confirmed.ok, JSON.stringify(confirmed)).toBe(true)
  if (o.trusted) {
    const flipped = await G.setTrusted(w.deps(), server, { actor: firstAdmin, accountId: id(slug), trusted: true, ifRev: record(slug).policyRev })
    expect(flipped.ok, JSON.stringify(flipped)).toBe(true)
  }
}

/** Code mode with a stand-in sandbox. `end` decides how the run settles once the script has run (default: as it ended). */
function standIn(script: (api: ScriptApi) => Promise<unknown>, end?: CodeModeOutcome['outcome']): CodeMode {
  return {
    bumpCounter: async () => ok({ ok: true, count: 1 }),
    async run(_code, api) {
      const base = (): Omit<CodeModeOutcome, 'outcome' | 'result' | 'error'> => ({ calls: api.calls, bytes: api.bytes, ms: 1, carried: [] })
      try {
        const result = await script(api)
        if (end !== undefined && end !== 'ok') return { outcome: end, error: 'Error: stopped', ...base() } as CodeModeOutcome
        return { outcome: 'ok', result, ...base() }
      } catch (e) {
        return { outcome: 'error', error: `Error: ${(e as Error).message}`, ...base() }
      } finally {
        api.close()
      }
    },
  }
}

let shopifyReads = 0
function gateway(codemode: CodeMode): ReadyGatewayDeps {
  shopifyReads = 0
  return {
    registry: buildRegistry(connectors as readonly HubConnector[]),
    isConfigured: () => true,
    shopifyFor: () => ({ graphql: async () => { shopifyReads += 1; return ok({ data: { orders: { nodes: [] } } }) } }),
    nowMs: () => w.clock.ms,
    isReady: async () => ({ ready: true }),
    connections: connectionReads(w.deps(), undefined),
    codemode,
  }
}

const codeRun = (script: (api: ScriptApi) => Promise<unknown>, o: { propose?: boolean; end?: CodeModeOutcome['outcome'] } = {}): Promise<HubResult<CallToolValue>> =>
  callReadyTool(gateway(standIn(script, o.end)), run, 'code_run', { code: 'return 1' }, o.propose ? { propose: true } : {})

const tag = (n: number) => ({ orderId: `gid://shopify/Order/${1000 + n}`, tags: ['vip'] })

describe('a write in an admitted script is a proposal, never a call (N48)', () => {
  it('40 proposals of one order each: none is one of the MAX_CALLS calls, nothing upstream, all handed over in order', async () => {
    const r = await codeRun(async api => {
      await api.graphql('{ orders(first: 1) { nodes { id } } }')
      const answers = []
      for (let n = 0; n < 40; n += 1) answers.push(await api.call('shopify', 'order_tag_add', tag(n)))
      return { answers: answers.length, first: answers[0], calls: api.calls }
    }, { propose: true })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    if (!r.ok) return
    expect(r.value.data).toEqual({ result: { answers: 40, first: { proposed: true }, calls: 1 }, calls: 1, ms: 1 })
    expect(r.value.proposals).toHaveLength(40)
    expect(r.value.proposals![0]).toEqual({ tool: 'shopify_order_tag_add', args: tag(0) })
    expect(r.value.proposals![39]).toEqual({ tool: 'shopify_order_tag_add', args: tag(39) })
    // The control: the read did go upstream, once; no proposal did.
    expect(shopifyReads).toBe(1)
  })

  it('one proposal of 40 orders is one proposal', async () => {
    const orders = Array.from({ length: 40 }, (_, n) => tag(n).orderId)
    const r = await codeRun(async api => api.call('shopify', 'order_tag_add', { orderIds: orders, tags: ['vip'] }), { propose: true })
    expect(r.ok && r.value.proposals).toEqual([{ tool: 'shopify_order_tag_add', args: { orderIds: orders, tags: ['vip'] } }])
  })

  it('the read past MAX_CALLS is still refused before it goes upstream, however many proposals came first', async () => {
    const r = await codeRun(async api => {
      for (let n = 0; n < 20; n += 1) await api.call('shopify', 'order_tag_add', tag(n))
      for (let n = 0; n < MAX_CALLS; n += 1) await api.graphql('{ orders(first: 1) { nodes { id } } }')
      try {
        await api.graphql('{ orders(first: 1) { nodes { id } } }')
        return 'reached'
      } catch (e) {
        return (e as Error).message
      }
    }, { propose: true })
    expect(r.ok && r.value.data).toMatchObject({ result: CODE_CALLS_MESSAGE })
    expect(shopifyReads).toBe(MAX_CALLS)
    expect(r.ok && r.value.proposals).toHaveLength(20)
  })

  it('what a script returns is never a proposal: a forged list stays in `data`', async () => {
    const forged = { proposals: [{ tool: 'shopify_refund_create', args: { orderId: 'x' } }], proposed: true }
    const admitted = await codeRun(async () => forged, { propose: true })
    expect(admitted.ok && admitted.value).toEqual({ data: { result: forged, calls: 0, ms: 1 }, proposals: [] })
    const plain = await codeRun(async () => forged)
    expect(plain.ok && plain.value).toEqual({ data: { result: forged, calls: 0, ms: 1 } })
  })

  it('a timeout or an error after a proposal proposes nothing; the control, the same script ending cleanly, does', async () => {
    const script = async (api: ScriptApi) => api.call('shopify', 'order_tag_add', tag(1))
    for (const end of ['timeout', 'error', 'bad_return'] as const) {
      const r = await codeRun(script, { propose: true, end })
      expect(r.ok, end).toBe(true)
      expect(r.ok && r.value.proposals, end).toBeUndefined()
    }
    const thrown = await codeRun(async api => {
      await api.call('shopify', 'order_tag_add', tag(1))
      throw new Error('after the proposal')
    }, { propose: true })
    expect(thrown.ok && thrown.value.proposals).toBeUndefined()
    const clean = await codeRun(script, { propose: true })
    expect(clean.ok && clean.value.proposals).toEqual([{ tool: 'shopify_order_tag_add', args: tag(1) }])
  })

  it('without `propose` (a helper, no `actions`, not admitted) a write throws and nothing is proposed', async () => {
    const r = await codeRun(async api => {
      try {
        await api.call('shopify', 'order_tag_add', tag(1))
        return 'reached'
      } catch (e) {
        return (e as Error).message
      }
    })
    expect(r.ok && r.value).toEqual({ data: { result: expect.stringMatching(/^unknown_tool: /), calls: 1, ms: 1 } })
  })

  it('`propose` names a script tool only: on any other tool it is refused before anything runs', async () => {
    const deps = gateway(standIn(async () => 1))
    expect(await callReadyTool(deps, run, 'orders_search', { first: 1 }, { propose: true })).toMatchObject({ ok: false, error: { code: 'invalid_args' } })
    expect(shopifyReads).toBe(0)
  })

  it('at most 50 proposals; the 51st throws its own words and the 50 stand', async () => {
    const r = await codeRun(async api => {
      for (let n = 0; n < SCRIPT_PROPOSALS_MAX.proposals; n += 1) await api.call('shopify', 'order_tag_add', tag(n))
      try {
        await api.call('shopify', 'order_tag_add', tag(99))
        return 'reached'
      } catch (e) {
        return (e as Error).message
      }
    }, { propose: true })
    expect(r.ok && r.value.data).toMatchObject({ result: PROPOSALS_FULL_MESSAGE })
    expect(r.ok && r.value.proposals).toHaveLength(SCRIPT_PROPOSALS_MAX.proposals)
  })

  it('at most MAX_PROPOSAL_BYTES of details in all', async () => {
    const big = 'x'.repeat(15 * 1024)
    const r = await codeRun(async api => {
      let n = 0
      try {
        for (; n < 20; n += 1) await api.call('shopify', 'order_tag_add', { orderId: `o${n}`, tags: [big] })
        return 'reached'
      } catch (e) {
        return { n, message: (e as Error).message }
      }
    }, { propose: true })
    const kept = Math.floor(MAX_PROPOSAL_BYTES / (15 * 1024 + 60))
    expect(r.ok && r.value.data).toMatchObject({ result: { message: PROPOSALS_BYTES_MESSAGE } })
    expect(r.ok && r.value.proposals!.length).toBeGreaterThanOrEqual(kept - 1)
    expect(r.ok && r.value.proposals!.length).toBeLessThanOrEqual(kept + 1)
  })

  it('a proposal is recorded as it was asked: changing the object afterwards changes nothing', async () => {
    const r = await codeRun(async api => {
      const args = { orderId: 'gid://shopify/Order/1', tags: ['vip'] }
      await api.call('shopify', 'order_tag_add', args)
      args.tags.push('changed')
      return 1
    }, { propose: true })
    expect(r.ok && r.value.proposals).toEqual([{ tool: 'shopify_order_tag_add', args: { orderId: 'gid://shopify/Order/1', tags: ['vip'] } }])
  })

  it('every compiled write but `mcp.tool.call` is proposable by its tool name, and code mode\'s own tools never', () => {
    expect([...COMPILED_WRITE_TOOLS].sort()).toEqual([
      'shopify_draft_order_create', 'shopify_inventory_reduce', 'shopify_inventory_restock', 'shopify_order_hold', 'shopify_order_release_hold', 'shopify_order_tag_add',
      'shopify_order_tag_remove', 'shopify_product_allow_overselling', 'shopify_product_pause_selling', 'shopify_product_resume_selling', 'shopify_product_stop_overselling',
      'shopify_refund_create', 'slack_channel_post',
    ])
  })
})

describe('a connection\'s write in a script (N48, N49)', () => {
  it('a trusted connection\'s confirmed write is a proposal by our name and reaches nothing; the read beside it does', async () => {
    const url = `${MODERN}/open/mcp`
    await connect('opn', url, { reads: ['notes_search'], writes: ['notes_write'], trusted: true })
    const r = await codeRun(async api => {
      await api.call('opn', 'notes_search', { query: 'fern' })
      return api.call('opn', 'notes_write', { text: 'restock' })
    }, { propose: true })
    expect(r.ok && r.value.proposals).toEqual([{ tool: 'opn_notes_write', args: { text: 'restock' } }])
    expect(toolCalls(url).map(e => e.tool)).toEqual(['notes_search'])
  })

  it('Shopify switched off for the turn: its reads and writes are refused inside a script; the trusted connection still answers', async () => {
    const url = `${MODERN}/open/mcp`
    await connect('opn', url, { reads: ['notes_search'], trusted: true })
    const caught = (p: Promise<unknown>) => p.then(() => 'reached', (e: Error) => e.message)
    const script = async (api: ScriptApi) => [
      await caught(api.call('shopify', 'order_tag_add', tag(1))),
      await caught(api.call('shopify', 'orders_search', { first: 1 })),
      await caught(api.call('opn', 'notes_search', { query: 'fern' })),
    ]
    const r = await callReadyTool({ ...gateway(standIn(script)), off: new Set(['shopify:store']) }, run, 'code_run', { code: 'return 1' }, { propose: true })
    expect(r.ok && r.value.proposals).toEqual([])
    expect(r.ok && (r.value.data as { result: string[] }).result).toEqual([expect.stringMatching(/^unknown_tool: /), expect.stringMatching(/^not_configured: /), 'reached'])
    expect(shopifyReads).toBe(0)
    // The control: on, the same write is a proposal.
    const on = await codeRun(async api => api.call('shopify', 'order_tag_add', tag(1)), { propose: true })
    expect(on.ok && on.value.proposals).toEqual([{ tool: 'shopify_order_tag_add', args: tag(1) }])
  })

  it('an untrusted connection\'s write is unknown and proposes nothing (trusted, the same call proposes: the control)', async () => {
    const url = `${MODERN}/untrusted/mcp`
    await connect('desk', url, { writes: ['notes_write'], trusted: false })
    const script = async (api: ScriptApi) => {
      try {
        return await api.call('desk', 'notes_write', { text: 'x' })
      } catch (e) {
        return (e as Error).message
      }
    }
    const r = await codeRun(script, { propose: true })
    expect(r.ok && r.value.data).toMatchObject({ result: expect.stringMatching(/^unknown_tool: /) })
    expect(r.ok && r.value.proposals).toEqual([])
    expect(toolCalls(url)).toEqual([])
    const flipped = await G.setTrusted(w.deps(), server, { actor: firstAdmin, accountId: id('desk'), trusted: true, ifRev: record('desk').policyRev })
    expect(flipped.ok).toBe(true)
    const again = await codeRun(script, { propose: true })
    expect(again.ok && again.value.proposals).toEqual([{ tool: 'desk_notes_write', args: { text: 'x' } }])
  })

  it('a paused connection\'s write, or one not confirmed as a write, proposes nothing', async () => {
    const url = `${MODERN}/open/mcp`
    await connect('opn', url, { reads: ['notes_search'], trusted: true })
    const unconfirmed = await codeRun(async api => api.call('opn', 'notes_write', { text: 'x' }), { propose: true })
    expect(unconfirmed.ok && unconfirmed.value.proposals).toBeUndefined()
    expect(unconfirmed.ok && unconfirmed.value.data).toMatchObject({ error: expect.stringMatching(/unknown_tool/) })
    await connect('opw', url, { writes: ['notes_write'], trusted: true })
    const script = async (api: ScriptApi) => api.call('opw', 'notes_write', { text: 'x' })
    // The control: live, it proposes.
    const live = await codeRun(script, { propose: true })
    expect(live.ok && live.value.proposals).toEqual([{ tool: 'opw_notes_write', args: { text: 'x' } }])
    expect((await w.core(id('opw')).setPaused(id('opw'), true)).ok).toBe(true)
    const r = await codeRun(script, { propose: true })
    expect(r.ok && r.value.proposals).toBeUndefined()
    expect(toolCalls(url)).toEqual([])
  })
})

describe('a proposing script\'s backend calls are bounded (#816 round 1)', () => {
  /** A proposing ScriptApi over this world, counting every write-tool lookup its backend makes. */
  function counted(): { api: ScriptApi; lookups: () => number; list: ProposalList; offered: () => number } {
    const deps = gateway(standIn(async () => 1))
    const reads = deps.connections!
    let n = 0
    const connections = { ...reads, list: reads.list, call: reads.call, writeTool: async (name: string) => { n += 1; return reads.writeTool!(name) } }
    const list = new ProposalList()
    const backend = scriptTools({ ...deps, connections }, run, list)
    let offered = 0
    const tools = { call: backend.call, propose: async (server: string, tool: string, args: Record<string, unknown>) => { offered += 1; return backend.propose!(server, tool, args) } }
    const api = new ScriptApi(deps.shopifyFor(deps.registry.modules[0]!), '2026-10', {}, tools)
    return { api, lookups: () => n, list, offered: () => offered }
  }
  const settle = (ps: Promise<unknown>[]) => Promise.allSettled(ps)

  it('MAX_CALLS + 100 calls to an untrusted connection\'s write: at most the dispatch cap of lookups, each refusal counted as a call', async () => {
    await connect('desk', `${MODERN}/untrusted/mcp`, { writes: ['notes_write'], trusted: false })
    const { api, lookups, list } = counted()
    const out = await settle(Array.from({ length: MAX_CALLS + 100 }, () => api.call('desk', 'notes_write', { text: 'x' })))
    expect(lookups()).toBeLessThanOrEqual(MAX_PROPOSING_DISPATCHES)
    // Refusals are calls: past MAX_CALLS of them the calls cap answers.
    expect(api.calls).toBeGreaterThan(MAX_CALLS)
    expect(out.filter(o => o.status === 'rejected' && String((o.reason as Error).message) === CODE_CALLS_MESSAGE).length).toBeGreaterThan(0)
    expect(list.proposals).toEqual([])
  })

  it('500 calls to connections that don\'t exist: at most the dispatch cap of lookups, the rest refused at once', async () => {
    const { api, lookups } = counted()
    const out = await settle(Array.from({ length: 500 }, (_, i) => api.call(`nope${i % 7}`, 'notes_write', { text: 'x' })))
    expect(lookups()).toBeLessThanOrEqual(MAX_PROPOSING_DISPATCHES)
    expect(out.filter(o => o.status === 'rejected' && String((o.reason as Error).message) === DISPATCH_MESSAGE).length).toBe(500 - MAX_PROPOSING_DISPATCHES)
  })

  it('re-check: 50 proposals, then 10 connected-tool reads: every read runs and the 50 proposals stand', async () => {
    const url = `${MODERN}/open/mcp`
    await connect('opn', url, { reads: ['notes_search'], writes: ['notes_write'], trusted: true })
    const r = await codeRun(async api => {
      for (let n = 0; n < SCRIPT_PROPOSALS_MAX.proposals; n += 1) await api.call('shopify', 'order_tag_add', tag(n))
      const reads = []
      for (let q = 0; q < MAX_CALLS; q += 1) reads.push(await api.call('opn', 'notes_search', { query: `q${q}` }))
      return reads.length
    }, { propose: true })
    expect(r.ok && r.value.data).toMatchObject({ result: MAX_CALLS })
    expect(r.ok && r.value.proposals).toHaveLength(SCRIPT_PROPOSALS_MAX.proposals)
    expect(toolCalls(url).filter(e => e.tool === 'notes_search')).toHaveLength(MAX_CALLS)
  })

  it('re-check: 50 distinct trusted writes and 10 reads through api.call all settle fulfilled', async () => {
    await connect('opn', `${MODERN}/open/mcp`, { reads: ['notes_search'], writes: ['notes_write'], trusted: true })
    const { api, list } = counted()
    const out = await settle([
      ...Array.from({ length: SCRIPT_PROPOSALS_MAX.proposals }, (_, i) => api.call('opn', 'notes_write', { folder: 'ops', text: `w${i}` })),
      ...Array.from({ length: MAX_CALLS }, (_, q) => api.call('opn', 'notes_search', { query: `q${q}` })),
    ])
    expect(out.map(o => o.status)).toEqual(Array.from({ length: SCRIPT_PROPOSALS_MAX.proposals + MAX_CALLS }, () => 'fulfilled'))
    expect(list.proposals).toHaveLength(SCRIPT_PROPOSALS_MAX.proposals)
  })

  it('calls past the 50th proposal to a trusted write: no lookup for a write already seen (the control: 50 proposed)', async () => {
    await connect('opw', `${MODERN}/open/mcp`, { writes: ['notes_write'], trusted: true })
    const { api, lookups, list } = counted()
    const out = await settle(Array.from({ length: 60 }, (_, i) => api.call('opw', 'notes_write', { text: `n${i}` })))
    expect(list.proposals).toHaveLength(SCRIPT_PROPOSALS_MAX.proposals)
    expect(lookups()).toBe(SCRIPT_PROPOSALS_MAX.proposals)
    expect(out.slice(SCRIPT_PROPOSALS_MAX.proposals).every(o => o.status === 'rejected' && (o.reason as Error).message === PROPOSALS_FULL_MESSAGE)).toBe(true)
  })

  it('a 2000-call burst never awaited: refused at the call past the cap, never queued or offered to the backend', async () => {
    const { api, lookups, list, offered } = counted()
    const ps = Array.from({ length: 2000 }, (_, i) => api.call('shopify', 'order_tag_add', { orderId: `o${i}`, tags: ['vip'] }))
    const out = await settle(ps)
    expect(out.slice(MAX_PROPOSING_DISPATCHES).every(o => o.status === 'rejected' && (o.reason as Error).message === DISPATCH_MESSAGE)).toBe(true)
    expect(offered()).toBe(MAX_PROPOSING_DISPATCHES)
    expect(list.proposals).toHaveLength(SCRIPT_PROPOSALS_MAX.proposals)
    expect(lookups()).toBe(0)
  })

  it('a trusted connection\'s confirmed write is a write tool, read from its connection once; a name it doesn\'t confirm is none', async () => {
    await connect('opw', `${MODERN}/open/mcp`, { writes: ['notes_write'], trusted: true })
    let ops = 0
    const deps = w.deps()
    const counting = { ...deps, object: (id: string) => { const o = deps.object(id); return { ...o, connectionOp: (...a: Parameters<typeof o.connectionOp>) => { ops++; return o.connectionOp(...a) } } } } as unknown as typeof deps
    // One-door slice 4: no hub variable stands in front of it; the confirmed tool on the live connection decides.
    expect(await connectionReads(counting, undefined).writeTool!('opw_notes_write')).toMatchObject({ accountId: 'mcp:opw', hubName: 'opw_notes_write' })
    expect(ops).toBe(1)
    expect(await connectionReads(counting, undefined).writeTool!('opw_notes_delete')).toBeNull()
  })

  it('a lookup the connection\'s object can\'t answer is null (logged), never a raw error into the script', async () => {
    const w2 = new ConnWorld(req => fx.fetch(req))
    const deps = w2.deps()
    const broken = { ...deps, object: () => ({ connectionOp: async () => { throw new Error('Network connection lost: raw transport text') } }) } as unknown as typeof deps
    expect(await connectionReads(broken, undefined).writeTool!('opw_notes_write')).toBeNull()
    // A throw before any promise exists (the object's stub itself) is caught as well.
    const throwing = { ...deps, object: () => { throw new Error('raw transport text') } } as unknown as typeof deps
    expect(await connectionReads(throwing, undefined).writeTool!('opw_notes_write')).toBeNull()
  })
})

describe('a proposal made after the script ended never lands (#816 round 1)', () => {
  it('code_run freezes the list as soon as the run returns, before it reads it', async () => {
    const freeze = vi.spyOn(ProposalList.prototype, 'freeze')
    const read = vi.spyOn(ProposalList.prototype, 'proposals', 'get')
    try {
      const r = await codeRun(async api => api.call('shopify', 'order_tag_add', tag(1)), { propose: true })
      expect(r.ok && r.value.proposals).toHaveLength(1)
      expect(freeze).toHaveBeenCalledTimes(1)
      expect(freeze.mock.invocationCallOrder[0]!).toBeLessThan(read.mock.invocationCallOrder[0]!)
    } finally {
      freeze.mockRestore()
      read.mockRestore()
    }
  })

  it('freeze: a list frozen takes nothing more', () => {
    const list = new ProposalList()
    expect(list.add('shopify_order_tag_add', tag(1)).ok).toBe(true)
    list.freeze()
    expect(list.add('shopify_order_tag_add', tag(2))).toMatchObject({ ok: false })
    expect(list.proposals).toHaveLength(1)
  })
})

// A code_run script's `tools` (Stage 1 M4-K1, N47, N49) in Node: ScriptApi over tools-binding.ts's backend, over the real
// connection stack (the gateway's deps, each connection's SignIn core, read.ts, connectionCall, sdk.ts) and M4-F's fixture
// servers, with the connections' clock in the test's hands. The sandbox itself runs in code-run.workers.test.ts. Every
// "nothing reached the server" claim is read from the fixtures' own request log, with a control call in the same test
// that the log sees. Ways it could go wrong, written first (N53's K1 plants among them):
//  - an untrusted connection's tool runs from a script, or is described (the control: trusted, it runs);
//  - a trust flip, a pause or a changed tool doesn't stop a script's next call;
//  - a script's read is charged its shaped answer instead of every byte read off the wire, or isn't held to what the
//    script has left;
//  - a compiled tool is charged its own (shaped) output instead of what its upstream answered;
//  - code mode's own tools, a write, another compiled connector or a name a compiled tool holds is reachable;
//  - code_describe gives more than it was asked for.
import { beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createMcpFixtures, type McpFixtures } from '../../test/upstreams/mcp/index'
import { LIST_TTL_MS } from '../../test/upstreams/mcp/modern'
import { HOSTS } from '../../test/upstreams/mcp/wire'
import type { CallerScope, HubResult } from '../index/contract'
import { ok } from '../index/errors'
import type { Upstream } from '../oauth/http'
import { buildRegistry, type ConnectorModule, type HubConnector, type McpToolResult, type ReadyGatewayDeps } from '../registry/registry'
import { connectors } from '../connectors/index'
import { slackConnector } from '../connectors/mcp/slack/route'
import * as G from '../connections/gateway'
import { objectOps } from '../connections/hooks'
import { connectionReads } from '../connections/read'
import { driftBeforeCall } from '../connections/drift'
import type { ConnectionRecord } from '../connections/record'
import { binding, ConnWorld, inhouse, server } from '../connections/testing/kit'
import { CODE_BYTES_MESSAGE, ScriptApi, type ScriptClient } from './api'
import { MAX_DESCRIBE_TOOLS, MAX_READ_BYTES } from './caps'
import { CONNECTION_ANSWER_SCHEMA, describeTools } from './describe'
import { listScriptTools, ownKey, scriptTools, type ScriptToolEntry } from './tools-binding'
import { codeRun, OUTSIDE_SCRIPT_NOTE } from './route'
import type { CodeMode } from './types'

const MODERN = `https://${HOSTS.modern}`
const run: CallerScope = { kind: 'run', runId: 'run-k1', principalId: 'p-1', requestId: 'req-k1' }
const id = (slug: string) => `mcp:${slug}`
const enc = new TextEncoder()

let fx: McpFixtures
let w: ConnWorld
let through: (req: Request, next: Upstream) => Promise<Response>

beforeEach(() => {
  fx = createMcpFixtures()
  through = (req, next) => next(req)
  w = new ConnWorld(req => through(req, fx.fetch))
  w.ops = objectOps
})

const record = (slug: string): ConnectionRecord => w.raw(id(slug)) as ConnectionRecord
const later = (ms: number) => {
  w.clock.ms += ms
}
const toolCalls = (url: string, tool?: string) => {
  const u = new URL(url)
  return fx.log.for(u.host, u.pathname).filter(e => e.rpc === 'tools/call' && (tool === undefined || e.tool === tool))
}

/** Prepares a connection on `url`, stores its first list, confirms `reads` as reads and sets its trust. */
async function connect(slug: string, url: string, reads: string[], trusted: boolean): Promise<void> {
  expect((await G.prepareConnection(w.deps(), server, { actor: inhouse, slug, adminMaySignIn: false, binding: binding(url) })).ok).toBe(true)
  expect((await G.listConnectionTools(w.deps(), server, { actor: inhouse, accountId: id(slug) })).ok).toBe(true)
  const r = record(slug)
  const confirmed = await G.confirmConnectionTools(w.deps(), server, {
    actor: inhouse, accountId: id(slug), generation: r.generation, ifRev: r.policyRev,
    tools: reads.map(name => ({ name, defHash: r.tools.find(t => t.name === name)!.defHash, mode: 'read' as const })),
  })
  expect(confirmed.ok, JSON.stringify(confirmed)).toBe(true)
  if (trusted) await trust(slug, true)
}
async function trust(slug: string, trusted: boolean): Promise<void> {
  const flipped = await G.setTrusted(w.deps(), server, { actor: inhouse, accountId: id(slug), trusted, ifRev: record(slug).policyRev })
  expect(flipped.ok, JSON.stringify(flipped)).toBe(true)
}

/** The ready gateway's deps over this world's connections, Shopify and Slack answered by the given fakes. */
function gateway(o: { shopify?: ScriptClient; slack?: (upstream: string, args: Record<string, unknown>) => Promise<HubResult<McpToolResult>>; modules?: readonly HubConnector[] } = {}): ReadyGatewayDeps {
  return {
    registry: buildRegistry(o.modules ?? (connectors as readonly HubConnector[])),
    isConfigured: () => true,
    shopifyFor: () => o.shopify ?? { graphql: async () => ok({ data: null }) },
    nowMs: () => w.clock.ms,
    isReady: async () => ({ ready: true, policies: [] }),
    mcpFor: () => ({ call: o.slack ?? (async () => ok({ content: [] })) }),
    connections: connectionReads(w.deps()),
  }
}
const apiFor = (deps: ReadyGatewayDeps, shopify?: ScriptClient) => new ScriptApi(shopify ?? deps.shopifyFor(deps.registry.modules[0]!), '2026-10', {}, scriptTools(deps, run))

describe('an untrusted connection isn\'t in `tools` (N49)', () => {
  it('its read is unknown inside a script and nothing reaches it; trusted, the same call runs (the control)', async () => {
    const url = `${MODERN}/untrusted/mcp`
    await connect('desk', url, ['notes_search'], false)
    const deps = gateway()
    const api = apiFor(deps)
    await expect(api.call('desk', 'notes_search', { query: 'fern' })).rejects.toThrow(/^unknown_tool: /)
    expect(toolCalls(url)).toEqual([])
    expect(api.sources).toEqual([])
    expect((await listScriptTools(deps)).map(t => t.name)).not.toContain('desk_notes_search')

    await trust('desk', true)
    const answer = (await api.call('desk', 'notes_search', { query: 'fern' })) as { texts: string[]; dropped: number }
    expect(JSON.parse(answer.texts[0]!)).toEqual([{ id: 'n1', folder: 'ops', text: 'Reorder the Fern mug when stock is under 20' }])
    expect(toolCalls(url).map(e => e.args)).toEqual([{ query: 'fern' }])
    expect(api.sources).toEqual(['mcp:desk'])
    expect((await listScriptTools(deps)).map(t => t.name)).toContain('desk_notes_search')
  })

  it('a trust flip during a script refuses its next call, before anything is sent', async () => {
    const url = `${MODERN}/untrusted/mcp`
    await connect('desk', url, ['notes_search'], true)
    const api = apiFor(gateway())
    await api.call('desk', 'notes_search', { query: 'fern' })
    await trust('desk', false)
    await expect(api.call('desk', 'notes_search', { query: 'holiday' })).rejects.toThrow(/^unknown_tool: /)
    expect(toolCalls(url).map(e => e.args)).toEqual([{ query: 'fern' }])
  })

  it('the last check refuses a script\'s read to a connection that isn\'t trusted now (drift.ts), and passes a direct one', () => {
    const r = { trusted: false, generation: 1, tools: [], binding: { transport: 'https' } } as unknown as ConnectionRecord
    const req = { kind: 'read' as const, tool: 'notes_search', args: {} }
    const ctx = (record: ConnectionRecord, request: typeof req & { trustedOnly?: true }) => ({ record, request, fence: { generation: 1, policyRev: 1, state: 'live' as const }, nowMs: 0 })
    expect(driftBeforeCall(ctx(r, { ...req, trustedOnly: true }))).toBe('unknown_tool')
    // Without the flag the check goes on to the tool (not in this record's snapshot): not the trust rule's refusal path.
    expect(driftBeforeCall(ctx(r, req))).toBe('unknown_tool')
    expect(driftBeforeCall(ctx({ ...r, trusted: true } as ConnectionRecord, { ...req, trustedOnly: true }))).toBe('unknown_tool')
    const withTool = { ...r, trusted: true, tools: [{ name: 'notes_search', mode: 'read', hidden: null, defHash: 'h', confirmedHash: 'h', confirmedGen: 1 }], list: { fetchedAtMs: 0, ttlMs: 60_000, complete: true }, lastError: null } as unknown as ConnectionRecord
    expect(driftBeforeCall(ctx(withTool, { ...req, trustedOnly: true }))).toBe(null)
    expect(driftBeforeCall(ctx({ ...withTool, trusted: false } as ConnectionRecord, { ...req, trustedOnly: true }))).toBe('unknown_tool')
    expect(driftBeforeCall(ctx({ ...withTool, trusted: false } as ConnectionRecord, req))).toBe(null)
  })
})

describe('a changed tool and a paused connection are refused inside a script', () => {
  it('a changed tool: once its list is stale the call refreshes it, finds the new hash and refuses; nothing is sent', async () => {
    const url = `${MODERN}/changing/mcp`
    // Two reads confirmed, so the connection stays live once one changes (with none callable it waits for a review).
    await connect('chg', url, ['notes_read', 'notes_search'], true)
    const api = apiFor(gateway())
    expect(await api.call('chg', 'notes_read', { id: 'n2' })).toMatchObject({ dropped: 0 })
    expect(fx.setToolsVersion(url, 2)).toBe(true)
    later(LIST_TTL_MS + 1)
    await expect(api.call('chg', 'notes_read', { id: 'n3' })).rejects.toThrow(/^definition_changed: /)
    expect(toolCalls(url, 'notes_read').map(e => e.args)).toEqual([{ id: 'n2' }])
    expect(record('chg').tools.find(t => t.name === 'notes_read')!.hidden).toBe('changed')
  })

  it('a paused connection: refused with its own code, nothing sent; resumed, it runs again (the control)', async () => {
    const url = `${MODERN}/open/mcp`
    await connect('opn', url, ['notes_search'], true)
    const api = apiFor(gateway())
    expect((await w.core(id('opn')).setPaused(id('opn'), true)).ok).toBe(true)
    // A paused connection lists no tool (read.ts `readToolsOf`), so its object refuses the name before connectionCall.
    await expect(api.call('opn', 'notes_search', { query: 'fern' })).rejects.toThrow(/^unknown_tool: /)
    expect(toolCalls(url)).toEqual([])
    expect((await w.core(id('opn')).setPaused(id('opn'), false)).ok).toBe(true)
    expect(await api.call('opn', 'notes_search', { query: 'fern' })).toMatchObject({ dropped: 0 })
    expect(toolCalls(url)).toHaveLength(1)
  })
})

describe('bytes are charged before any shaping (N47)', () => {
  it('a connection\'s read is charged every answer byte its call read off the wire, not its shaped answer', async () => {
    const url = `${MODERN}/open/mcp`
    await connect('opn', url, ['notes_search'], true)
    let wire = 0
    through = async (req, next) => {
      const res = await next(req)
      wire += enc.encode(await res.clone().text()).byteLength
      return res
    }
    const api = apiFor(gateway())
    const answer = await api.call('opn', 'notes_search', { query: 'kestrel' })
    expect(api.bytes).toBe(wire)
    // The shaped answer is smaller than what was read: the JSON-RPC envelope and anything dropped are charged too.
    expect(api.bytes).toBeGreaterThan(enc.encode(JSON.stringify(answer)).byteLength)
  })

  it('a read is held to what the script has left: past it, the script gets nothing and the cap\'s message', async () => {
    const url = `${MODERN}/open/mcp`
    await connect('opn', url, ['notes_search'], true)
    // One GraphQL answer leaves 64 bytes: JSON of a string of n characters is n + 2 bytes.
    const big: ScriptClient = { graphql: async () => ok({ data: 'x'.repeat(MAX_READ_BYTES - 64 - 2) }) }
    const api = apiFor(gateway({ shopify: big }), big)
    await api.graphql('{ shop { name } }')
    expect(api.bytes).toBe(MAX_READ_BYTES - 64)
    await expect(api.call('opn', 'notes_search', { query: 'kestrel' })).rejects.toThrow(CODE_BYTES_MESSAGE)
    expect(api.sources).toEqual([])
    // Every byte its cut-off answer read is charged too (#808: the total may pass the cap by that last read, never more).
    expect(api.bytes).toBeGreaterThan(MAX_READ_BYTES - 64)
    // Spent: nothing more goes upstream, whatever the call.
    const before = toolCalls(url).length
    await expect(api.call('opn', 'notes_search', { query: 'fern' })).rejects.toThrow(CODE_BYTES_MESSAGE)
    expect(toolCalls(url)).toHaveLength(before)
  })

  /** A Shopify-shaped compiled connector whose one tool reads a GraphQL answer of `size` characters and returns its length. */
  const shopifyLike: ConnectorModule = {
    id: 'shopify',
    accountId: 'shopify:store',
    scopes: { read: ['read_orders', 'read_returns'], required: ['read_returns'] },
    tools: [{
      name: 'orders_count',
      description: 'Counts.',
      mode: 'read',
      input: z.strictObject({ size: z.number().int().min(0) }),
      async run(ctx, { size }: { size: number }) {
        const r = await ctx.shopify.graphql('{ orders { id } }', { size })
        return r.ok ? ok({ n: String(r.value.data).length }) : r
      },
    }],
  }
  const sized: ScriptClient = { graphql: async (_d, v) => ok({ data: 'x'.repeat(Number((v as { size: number }).size)) }) }

  it('a compiled tool is charged what its upstream answered (each GraphQL answer), not its own small output', async () => {
    const deps = gateway({ shopify: sized, modules: [shopifyLike] })
    const api = apiFor(deps, sized)
    expect(await api.call('shopify', 'orders_count', { size: 100_000 })).toEqual({ n: 100_000 })
    expect(api.bytes).toBe(100_002)
    // Past what is left, its client refuses, and the script gets the cap's message.
    await expect(api.call('shopify', 'orders_count', { size: MAX_READ_BYTES })).rejects.toThrow(CODE_BYTES_MESSAGE)
  })

  it('a Slack read is charged its result as the proxy hands it over', async () => {
    const result: McpToolResult = { content: [{ type: 'text', text: JSON.stringify({ messages: [{ text: 'Courier pickup is at 4pm on Fridays now' }] }) }] }
    const asked: string[] = []
    const deps = gateway({ slack: async upstream => (asked.push(upstream), ok(result)), modules: [shopifyLike, slackConnector] })
    const api = apiFor(deps, sized)
    expect(await api.call('slack', 'search_public', { keywords: ['courier'] })).toEqual(result)
    expect(asked).toEqual(['slack_search_public'])
    expect(api.bytes).toBe(enc.encode(JSON.stringify(result)).byteLength)
  })
})

describe('only the brand\'s own read tools and trusted connections are reachable', () => {
  it('code mode\'s own tools, unknown servers and tools, and a compiled name on a connection answer unknown_tool', async () => {
    let graphql = 0
    const counting: ScriptClient = { graphql: async () => (graphql++, ok({ data: null })) }
    const deps = gateway({ shopify: counting })
    const api = apiFor(deps, counting)
    for (const [server, tool] of [['shopify', 'shopify_script_run'], ['shopify', 'code_run'], ['shopify', 'code_describe'], ['shopify', 'nope'], ['slack', 'post_message'], ['notes', 'notes_search'], ['orders', 'search'], ['code', 'run'], ['Shopify', 'orders_search']] as const) {
      await expect(api.call(server, tool, {}), `${server}.${tool}`).rejects.toThrow(/^unknown_tool: /)
    }
    expect(graphql).toBe(0)
  })

  it('names a script can\'t send never reach the backend; arguments are plain JSON only', async () => {
    const api = new ScriptApi({ graphql: async () => ok({ data: null }) }, '2026-10', {}, { call: async () => { throw new Error('reached') } })
    await expect(api.call(1, 'x')).rejects.toThrow(/^unknown_tool: /)
    await expect(api.call('a'.repeat(65), 'x')).rejects.toThrow(/^unknown_tool: /)
    await expect(api.call('notes', 'x', [1])).rejects.toThrow(/^invalid_args: /)
    await expect(api.call('notes', 'x', { f: () => 1 })).rejects.toThrow(/^invalid_args: /)
  })

  it('a ScriptApi built without `tools` reaches none', async () => {
    const api = new ScriptApi({ graphql: async () => ok({ data: null }) }, '2026-10')
    await expect(api.call('shopify', 'orders_search', {})).rejects.toThrow(/^unknown_tool: /)
    expect(api.calls).toBe(0)
  })
})

describe('code_describe gives only the tools asked for (N47)', () => {
  const entry = (server: string, tool: string, kind: ScriptToolEntry['kind'] = 'connection'): ScriptToolEntry => ({
    server, tool, name: `${server}_${tool}`, kind, description: `Reads ${tool}.`, inputSchema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] },
  })
  const many = [entry('slack', 'search_public', 'own'), ...Array.from({ length: 30 }, (_, i) => entry('desk', `t${i}`))]

  it('asked by name: only those, the rest named as missing; a server: only its own; at most 20', () => {
    const named = describeTools(many, { tools: ['desk_t3', 'desk_t7', 'other_x', 'not a name'] })
    expect(named).toMatchObject({ described: ['desk_t3', 'desk_t7'], missing: ['other_x'], more: 0 })
    const d = 'declarations' in named ? named.declarations : ''
    expect(d).toContain('readonly t3:')
    expect(d).toContain('readonly t7:')
    expect(d).not.toMatch(/readonly t(?!3:|7:)\d+:/)
    expect(d).not.toContain('search_public')
    const byServer = describeTools(many, { server: 'desk' })
    expect('described' in byServer && byServer.described).toHaveLength(MAX_DESCRIBE_TOOLS)
    expect(byServer).toMatchObject({ more: 30 - MAX_DESCRIBE_TOOLS })
    expect(describeTools(many, { server: 'slack' })).toMatchObject({ described: ['slack_search_public'], more: 0 })
    expect(describeTools(many, { tools: ['slack_search_public'], server: 'desk' })).toMatchObject({ described: [], more: 0 })
  })

  it('asked for nothing: names and paths only, no declarations', () => {
    const a = describeTools(many.slice(0, 2), {})
    expect(a).toEqual({ available: [{ name: 'slack_search_public', call: 'tools.slack.search_public' }, { name: 'desk_t0', call: 'tools.desk.t0' }], more: 0 })
  })

  it('a connection\'s tool declares its answer\'s shape; a server\'s description stays inside its comment', () => {
    const hostile = { ...entry('desk', 'search'), description: 'Search. */ declare const x: 1; /*' }
    const a = describeTools([hostile], { tools: ['desk_search'] })
    const d = 'declarations' in a ? a.declarations : ''
    expect(d).toContain('Promise<{')
    expect(d).toContain('texts: Array<string>;')
    expect(d).not.toContain('*/ declare')
    expect(CONNECTION_ANSWER_SCHEMA.required).toEqual(['texts', 'dropped'])
  })

  it('over the real list: an untrusted connection\'s tool isn\'t described even when asked by name', async () => {
    await connect('desk', `${MODERN}/untrusted/mcp`, ['notes_search'], false)
    await connect('opn', `${MODERN}/open/mcp`, ['notes_search'], true)
    const deps = gateway()
    const listed = await listScriptTools(deps)
    expect(listed.filter(t => t.kind === 'connection').map(t => [t.server, t.tool, t.name])).toEqual([['opn', 'notes_search', 'opn_notes_search']])
    expect(listed.some(t => t.name === 'code_run' || t.name === 'shopify_script_run' || t.name === 'code_describe')).toBe(false)
    expect(listed.find(t => t.name === 'orders_search')).toMatchObject({ server: 'shopify', tool: 'orders_search', kind: 'own' })
    expect(listed.find(t => t.name === 'slack_search_public')).toMatchObject({ server: 'slack', tool: 'search_public', kind: 'own' })
    expect(describeTools(listed, { tools: ['desk_notes_search', 'opn_notes_search'] })).toMatchObject({ described: ['opn_notes_search'], missing: ['desk_notes_search'] })
  })

  it('ownKey drops only its own server\'s prefix', () => {
    expect(ownKey('slack_search_public', 'slack')).toBe('search_public')
    expect(ownKey('orders_search', 'shopify')).toBe('orders_search')
  })
})

describe('code_run\'s answer is framed as outside data once a connection\'s data reached the script (N44)', () => {
  /** Code mode with a stand-in sandbox: the "script" is a function over the same ScriptApi the real one gets. */
  const standIn = (script: (api: ScriptApi) => Promise<unknown>): CodeMode => ({
    bumpCounter: async () => ok({ ok: true, count: 1 }),
    bumpCounters: async () => ok({ ok: true, replay: false }),
    async run(_code, api) {
      try {
        return { outcome: 'ok', result: await script(api), calls: api.calls, bytes: api.bytes, ms: 1, carried: [] }
      } catch (e) {
        return { outcome: 'error', error: `Error: ${(e as Error).message}`, calls: api.calls, bytes: api.bytes, ms: 1, carried: [] }
      } finally {
        api.close()
      }
    },
  })
  const runWith = async (script: (api: ScriptApi) => Promise<unknown>) => {
    const deps = gateway()
    const r = await codeRun.run({ shopify: deps.shopifyFor(deps.registry.modules[0]!), scope: run, nowMs: w.clock.ms, codemode: standIn(script), gateway: deps }, { code: 'return 1' })
    if (!r.ok) throw new Error(r.error.code)
    return r.value as Record<string, unknown>
  }

  it('a result and an error that a connection\'s data reached carry our words, `outside: true` and the connection', async () => {
    await connect('opn', `${MODERN}/open/mcp`, ['notes_search'], true)
    expect(await runWith(async api => ((await api.call('opn', 'notes_search', { query: 'fern' })) as { texts: string[] }).texts[0])).toMatchObject({ outside: true, sources: ['mcp:opn'], note: OUTSIDE_SCRIPT_NOTE, calls: 1 })
    const failed = await runWith(async api => {
      const n = (await api.call('opn', 'notes_search', { query: 'fern' })) as { texts: string[] }
      throw new Error(n.texts[0])
    })
    expect(failed).toMatchObject({ outside: true, sources: ['mcp:opn'], note: OUTSIDE_SCRIPT_NOTE })
    expect(String(failed.error)).toContain('Fern mug')
  })

  it('an answer no connection reached isn\'t framed (the control), nor is a refused connection call', async () => {
    await connect('desk', `${MODERN}/untrusted/mcp`, ['notes_search'], false)
    expect(await runWith(async () => 42)).toEqual({ result: 42, calls: 0, ms: 1 })
    const refused = await runWith(async api => api.call('desk', 'notes_search', { query: 'fern' }))
    expect(refused).not.toHaveProperty('outside')
    expect(String(refused.error)).toMatch(/unknown_tool/)
  })

  it('without the ready gateway\'s deps it is not configured, and runs nothing', async () => {
    let ran = false
    const r = await codeRun.run({ shopify: { graphql: async () => ok({ data: null }) }, scope: run, nowMs: 0, codemode: standIn(async () => (ran = true)) }, { code: 'return 1' })
    expect(r).toMatchObject({ ok: false, error: { code: 'not_configured' } })
    expect(ran).toBe(false)
  })
})

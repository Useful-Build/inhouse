// What an unattended call may list and run (Stage 1 M5-P1a, N64), over the hub's real connector list and fakes for the
// upstreams (Slack's MCP proxy and channel check, Shopify's client, a connections half). Ways it can go wrong, written
// first (N72's P1a plants among them):
//  1. a tool outside the set is listed or runs: a Slack search, the channel lists, the members, a profile, code mode, an
//     untrusted connection's tool (a search tool or profiles left in);
//  2. a Slack read runs for a channel that isn't in the list, or isn't public, unshared, unarchived and readable now;
//  3. a channel turned private after it was listed still reads (the check cached past the call);
//  4. a connection read runs without `trustedOnly`, so a trust flip between the list and the call isn't refused;
//  5. a poll's allowlist doesn't bound the set;
//  6. the context is dropped inside a script (code mode's calls reach the ungated deps);
//  7. a refusal still sends something upstream;
//  8. without the context, anything changes (the control: the search tools list and run as before).
// Expected sets are literals written here, never read from the code under test.
import fc from 'fast-check'
import { test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { CallerScope, HubResult, SlackChannel, UnattendedOptions } from '../index/contract'
import { err, ok } from '../index/errors'
import { connectors } from '../connectors/index'
import { shopifyConnector } from '../connectors/shopify/route'
import { SLACK_KNOWN_WRITES, slackTools } from '../connectors/mcp/slack/route'
import { listScriptTools, scriptTools } from '../codemode/tools-binding'
import { buildRegistry, callReadyTool, listReadyTools, type ConnectionReads, type ConnectionReadTool, type McpConnectorModule, type ReadyGatewayDeps, type ScriptReadOptions } from './registry'
import { inUnattendedSet, malformedUnattended, restrictConnections, restrictedDeps, UNATTENDED_OWN_READS, unattendedGate } from './unattended'

const scope: CallerScope = { kind: 'run', runId: 'run-u', principalId: 'p-u', requestId: 'req-u' }
const registry = buildRegistry(connectors)

/** The unattended set's compiled tools, written out (N64). */
const SET_COMPILED = ['inventory_levels_get', 'order_get', 'orders_search', 'products_search', 'refunds_search', 'returns_search', 'slack_read_channel', 'slack_read_thread']
const CHANNEL_TOOLS = ['slack_read_channel', 'slack_read_thread']
/** Every compiled tool outside the set, written out. */
const OUTSIDE_COMPILED = [
  'code_describe', 'code_run', 'slack_list_channel_members', 'slack_list_user_channels', 'slack_read_user_profile',
  'slack_search_channels', 'slack_search_public', 'slack_search_public_and_private',
]

/** The channels Slack knows, by what a background read must make of them. */
const CHANNELS: Record<string, SlackChannel> = {
  C0PUBLIC01: { id: 'C0PUBLIC01', name: 'stock', isMember: true, shared: false, archived: false, private: false },
  C0PUBLIC02: { id: 'C0PUBLIC02', name: 'supply', isMember: true, shared: false, archived: false, private: false },
  C0SHARED01: { id: 'C0SHARED01', name: 'partner', isMember: true, shared: true, archived: false, private: false },
  C0ARCHIV01: { id: 'C0ARCHIV01', name: 'old', isMember: true, shared: false, archived: true, private: false },
  C0NOTMEM01: { id: 'C0NOTMEM01', name: 'elsewhere', isMember: false, shared: false, archived: false, private: false },
  G0PRIVAT01: { id: 'G0PRIVAT01', name: 'finance', isMember: true, shared: false, archived: false, private: true },
}
const READABLE = new Set(['C0PUBLIC01', 'C0PUBLIC02'])
const CHANNEL_IDS = [...Object.keys(CHANNELS), 'C0UNKNOWN1']
const LISTABLE_IDS = CHANNEL_IDS.filter(c => c.startsWith('C'))

const connTool = (name: string, trusted: boolean): ConnectionReadTool => ({ name, accountId: `mcp:${name.split('_')[0]}`, trusted, description: name, inputSchema: { type: 'object' } })
const CONNECTION_NAMES = ['crm_find', 'notes_search', 'wiki_page']

/** One world: the fakes and what reached each upstream. */
function world(trust: Record<string, boolean>, channels: Record<string, SlackChannel> = CHANNELS) {
  const sent = { mcp: [] as { upstream: string; args: Record<string, unknown> }[], shopify: 0, channelChecks: [] as string[], connection: [] as { name: string; opts: ScriptReadOptions | undefined }[], counters: 0, scripts: 0 }
  const connections: ConnectionReads = {
    list: async name => CONNECTION_NAMES.filter(n => name === undefined || n === name).map(n => connTool(n, trust[n] === true)),
    call: async (name, _args, opts) => {
      sent.connection.push({ name, opts })
      if (!CONNECTION_NAMES.includes(name)) return err('unknown_tool', name)
      // As the connection's object answers (read.ts readCallOp): a script's or background read of an untrusted connection.
      if (opts?.trustedOnly && trust[name] !== true) return err('unknown_tool', name)
      return ok({ texts: [`${name} answer`], dropped: 0, ...(opts?.budget ? { bytes: 10 } : {}) })
    },
    writeTool: async () => null,
  }
  const deps: ReadyGatewayDeps = {
    registry,
    isConfigured: () => true,
    shopifyFor: () => ({ graphql: async () => { sent.shopify++; return err('upstream_unavailable') } }),
    nowMs: () => 0,
    isReady: async () => ({ ready: true, policies: ['privateSearch'] }),
    mcpFor: (_c: McpConnectorModule) => ({ call: async (upstream, args) => { sent.mcp.push({ upstream, args }); return ok({ content: [{ type: 'text', text: 'messages' }] }) } }),
    connections,
    // M5-P1b: code mode wired, so code_run under a gate meets its own check (a run's scope is never a poll), not a missing seam.
    codemode: {
      bumpCounter: async () => { sent.counters++; return ok({ ok: true, count: 1 }) },
      bumpCounters: async () => { sent.counters++; return ok({ ok: true, replay: false }) },
      run: async () => { sent.scripts++; return { outcome: 'ok', result: null, calls: 0, bytes: 0, ms: 0, carried: [] } },
    },
  }
  const channelInfo = async (id: string): Promise<HubResult<SlackChannel>> => {
    sent.channelChecks.push(id)
    const c = channels[id]
    return c ? ok({ ...c }) : err('upstream_rejected')
  }
  const gated = (o: UnattendedOptions) => restrictedDeps(deps, unattendedGate(o, channelInfo))
  return { deps, gated, sent }
}

const argsFor = (name: string, channel: string): Record<string, unknown> =>
  name === 'slack_read_thread' ? { channel_id: channel, message_ts: '1763800000.000100' } : name === 'slack_read_channel' ? { channel_id: channel } : name.startsWith('slack_search') ? { keywords: ['late'] } : name === 'code_run' ? { code: 'return 1' } : {}

const ALL_NAMES = [...SET_COMPILED, ...OUTSIDE_COMPILED, ...SLACK_KNOWN_WRITES, ...CONNECTION_NAMES, 'orders_update', 'nosuch_tool']
const context = fc.record({
  slackChannels: fc.subarray(LISTABLE_IDS),
  tools: fc.option(fc.subarray(ALL_NAMES), { nil: undefined }),
})
const trustArb = fc.record(Object.fromEntries(CONNECTION_NAMES.map(n => [n, fc.boolean()]))) as fc.Arbitrary<Record<string, boolean>>
const asOptions = (c: { slackChannels: string[]; tools: string[] | undefined }): UnattendedOptions => (c.tools === undefined ? { slackChannels: c.slackChannels } : { slackChannels: c.slackChannels, tools: c.tools })
const allowed = (c: { tools: string[] | undefined }, name: string) => c.tools === undefined || c.tools.includes(name)

describe('the set is what N64 names (failure 1)', () => {
  it('compiled tools in the set, by name; Slack marks exactly its two channel reads; every Shopify read is in', () => {
    expect([...registry.tools.values()].filter(inUnattendedSet).map(t => t.name).sort()).toEqual(SET_COMPILED)
    expect([...registry.tools.values()].filter(t => !inUnattendedSet(t)).map(t => t.name).sort()).toEqual(OUTSIDE_COMPILED)
    expect(slackTools.filter(t => t.unattended !== undefined).map(t => [t.name, t.unattended!.channelArg])).toEqual([['slack_read_channel', 'channel_id'], ['slack_read_thread', 'channel_id']])
    expect(shopifyConnector.tools.map(t => t.name).sort()).toEqual([...UNATTENDED_OWN_READS].sort())
  })

  it('a malformed Slack mark fails the registry at startup: outside Slack, or naming a field that isn\'t a string of the input', () => {
    const slack = connectors.find(c => c.id === 'slack') as McpConnectorModule
    const entry = slack.tools.find(t => t.name === 'slack_read_channel')!
    const withEntry = (e: object, profile: 'slack' | 'generic' = 'slack') => buildRegistry([{ ...slack, profile, tools: [{ ...entry, ...e }] }])
    expect(() => withEntry({})).not.toThrow()
    expect(() => withEntry({}, 'generic')).toThrow(/unattended outside Slack/)
    expect(() => withEntry({ unattended: { channelArg: 'cursor_x' } })).toThrow(/unattended channel argument/)
    expect(() => withEntry({ input: z.strictObject({ channel_id: z.number() }), unattended: { channelArg: 'channel_id' } })).toThrow(/unattended channel argument/)
  })
})

describe('listing (failures 1, 5)', () => {
  test.prop([context, trustArb, fc.option(fc.constantFrom(...ALL_NAMES), { nil: undefined })], { numRuns: 200 })(
    'only the set is listed: its compiled tools and the trusted connections, within the allowlist; one name only itself',
    async (c, trust, name) => {
      const { gated, sent } = world(trust)
      const expected = [...SET_COMPILED, ...CONNECTION_NAMES.filter(n => trust[n])].filter(n => allowed(c, n) && (name === undefined || n === name)).sort()
      const listed = await listReadyTools(gated(asOptions(c)), name === undefined ? {} : { name })
      expect(listed.map(t => t.name).sort()).toEqual(expected)
      for (const t of listed) expect(t.trust === 'own' || t.trust === 'trusted', t.name).toBe(true)
      // Listing asks nothing upstream.
      expect(sent).toMatchObject({ mcp: [], shopify: 0, channelChecks: [], connection: [] })
    },
  )
})

describe('calling (failures 1, 2, 4, 5, 7)', () => {
  test.prop([context, trustArb, fc.constantFrom(...ALL_NAMES), fc.constantFrom(...CHANNEL_IDS)], { numRuns: 400 })(
    'a call runs only inside the set, the allowlist and (Slack) a listed channel readable now; a refusal sends nothing upstream',
    async (c, trust, name, channel) => {
      const { gated, sent } = world(trust)
      const r = await callReadyTool(gated(asOptions(c)), scope, name, argsFor(name, channel))
      const isConnection = CONNECTION_NAMES.includes(name)
      for (const call of sent.connection) expect(call.opts?.trustedOnly, 'every connection read is trustedOnly').toBe(true)
      if (CHANNEL_TOOLS.includes(name)) {
        const runs = allowed(c, name) && c.slackChannels.includes(channel) && READABLE.has(channel)
        expect(r.ok, JSON.stringify(r)).toBe(runs)
        expect(sent.mcp.length).toBe(runs ? 1 : 0)
        if (!r.ok) expect(r.error.code).toBe('unattended_refused')
        // The live check is asked only for a listed channel, once.
        expect(sent.channelChecks).toEqual(allowed(c, name) && c.slackChannels.includes(channel) ? [channel] : [])
      } else if (SET_COMPILED.includes(name)) {
        // Shopify's: the gate lets it through to the tool (the fake upstream refuses; any outcome but the gate's).
        if (allowed(c, name)) expect(r.ok ? 'ok' : r.error.code).not.toBe('unattended_refused')
        else {
          expect(r).toMatchObject({ ok: false, error: { code: 'unattended_refused' } })
          expect(sent.shopify).toBe(0)
        }
      } else if (isConnection) {
        const runs = allowed(c, name) && trust[name] === true
        expect(r.ok, JSON.stringify(r)).toBe(runs)
        if (!allowed(c, name)) expect(sent.connection).toEqual([])
      } else {
        expect(r.ok).toBe(false)
        if (!r.ok) expect(['unattended_refused', 'write_refused', 'unknown_tool']).toContain(r.error.code)
        // M5-P1b: code_run with an allowlist passes the gate to its own check, which refuses a run's scope before any count.
        if (name === 'code_run') expect(r).toMatchObject({ ok: false, error: { code: 'unattended_refused' } })
        expect(sent).toMatchObject({ counters: 0, scripts: 0 })
        expect(sent.mcp).toEqual([])
        expect(sent.shopify).toBe(0)
        expect(sent.channelChecks).toEqual([])
      }
      if (!r.ok) expect(sent.mcp).toEqual([])
    },
  )

  it('no proposals under the gate', async () => {
    const { gated, sent } = world({})
    expect(await callReadyTool(gated({ slackChannels: [] }), scope, 'code_run', { code: 'return 1' }, { propose: true })).toMatchObject({ ok: false, error: { code: 'unattended_refused' } })
    expect(sent.shopify).toBe(0)
  })
})

describe('the channel check (failures 2, 3)', () => {
  it('a channel turned private after it was listed is refused at the next read; the control reads before it turned', async () => {
    const channels = { ...CHANNELS }
    const { gated, sent } = world({}, channels)
    const o = { slackChannels: ['C0PUBLIC01'] }
    expect((await listReadyTools(gated(o))).map(t => t.name)).toContain('slack_read_channel')
    expect(await callReadyTool(gated(o), scope, 'slack_read_channel', { channel_id: 'C0PUBLIC01' })).toMatchObject({ ok: true })
    channels.C0PUBLIC01 = { ...channels.C0PUBLIC01!, private: true }
    expect(await callReadyTool(gated(o), scope, 'slack_read_channel', { channel_id: 'C0PUBLIC01' })).toMatchObject({ ok: false, error: { code: 'unattended_refused' } })
    expect(sent.mcp.length).toBe(1)
  })

  it('one check per channel per call (a script\'s reads share it); the next call checks again', async () => {
    const { deps, sent } = world({})
    let checks = 0
    const gate = unattendedGate({ slackChannels: ['C0PUBLIC01'] }, async id => { checks++; return ok({ ...CHANNELS[id]! }) })
    const once = restrictedDeps(deps, gate)
    for (let i = 0; i < 3; i++) expect((await callReadyTool(once, scope, 'slack_read_channel', { channel_id: 'C0PUBLIC01' })).ok).toBe(true)
    expect(checks).toBe(1)
    const next = restrictedDeps(deps, unattendedGate({ slackChannels: ['C0PUBLIC01'] }, async id => { checks++; return ok({ ...CHANNELS[id]! }) }))
    expect((await callReadyTool(next, scope, 'slack_read_channel', { channel_id: 'C0PUBLIC01' })).ok).toBe(true)
    expect(checks).toBe(2)
    expect(sent.mcp.length).toBe(4)
  })

  it('closed on doubt: a check that throws, fails, or answers another channel refuses the read', async () => {
    const { deps, sent } = world({})
    const answers: ((id: string) => Promise<HubResult<SlackChannel>>)[] = [
      async () => { throw new Error('down') },
      async () => err('upstream_unavailable'),
      async () => ok({ ...CHANNELS.C0PUBLIC02! }),
    ]
    for (const answer of answers) {
      const r = await callReadyTool(restrictedDeps(deps, unattendedGate({ slackChannels: ['C0PUBLIC01'] }, answer)), scope, 'slack_read_channel', { channel_id: 'C0PUBLIC01' })
      expect(r).toMatchObject({ ok: false, error: { code: 'unattended_refused' } })
    }
    expect(sent.mcp).toEqual([])
  })
})

describe('a trust flip between the list and the call (failure 4)', () => {
  it('a connection listed while trusted and untrusted at the call is refused in its object; trusted, it reads', async () => {
    const trust: Record<string, boolean> = { crm_find: true }
    const { gated, sent } = world(trust)
    const o = { slackChannels: [] }
    expect((await listReadyTools(gated(o))).map(t => t.name)).toContain('crm_find')
    expect(await callReadyTool(gated(o), scope, 'crm_find', {})).toMatchObject({ ok: true })
    trust.crm_find = false
    expect(await callReadyTool(gated(o), scope, 'crm_find', {})).toMatchObject({ ok: false })
    expect(sent.connection.map(c => c.opts?.trustedOnly)).toEqual([true, true])
  })
})

describe('the restricted connections half on its own (failure 4)', () => {
  it('every read through it is trustedOnly whatever its caller asked, an allowlist bounds it, and it offers no writes', async () => {
    const asked: (ScriptReadOptions | undefined)[] = []
    const inner: ConnectionReads = { list: async () => [connTool('crm_find', true), connTool('notes_search', false)], call: async (_n, _a, opts) => { asked.push(opts); return ok({ texts: [], dropped: 0 }) }, writeTool: async () => null }
    const half = restrictConnections(unattendedGate({ slackChannels: [], tools: ['crm_find', 'notes_search'] }, async () => err('internal')), inner)
    await half.call('crm_find', {})
    await half.call('crm_find', {}, { budget: { bytes: 10, ms: 10 } })
    expect(asked).toEqual([{ trustedOnly: true }, { budget: { bytes: 10, ms: 10 }, trustedOnly: true }])
    expect(await half.call('wiki_page', {})).toMatchObject({ ok: false, error: { code: 'unattended_refused' } })
    expect(asked.length).toBe(2)
    expect((await half.list()).map(t => t.name)).toEqual(['crm_find'])
    expect(half.writeTool).toBeUndefined()
  })
})

describe('inside a script (failure 6)', () => {
  it('a script\'s tools under the gate are the set: a Slack search refused, a listed channel read, an untrusted connection out', async () => {
    const { gated, sent } = world({ crm_find: true, notes_search: false })
    const deps = gated({ slackChannels: ['C0PUBLIC01'] })
    const names = (await listScriptTools(deps)).map(t => t.name).sort()
    expect(names).toEqual([...SET_COMPILED, 'crm_find'].sort())
    const tools = scriptTools(deps, scope)
    const budget = { bytes: 1_000_000, ms: 10_000 }
    expect(await tools.call('slack', 'search_public', { keywords: ['late'] }, budget)).toMatchObject({ ok: false, error: { code: 'unattended_refused' } })
    expect(await tools.call('slack', 'read_user_profile', {}, budget)).toMatchObject({ ok: false, error: { code: 'unattended_refused' } })
    expect(await tools.call('slack', 'read_channel', { channel_id: 'C0PRIVAT99' }, budget)).toMatchObject({ ok: false })
    expect(sent.mcp).toEqual([])
    // Control: the listed channel reads from inside the script.
    expect(await tools.call('slack', 'read_channel', { channel_id: 'C0PUBLIC01' }, budget)).toMatchObject({ ok: true })
    expect(sent.mcp.length).toBe(1)
    expect(await tools.call('notes', 'search', {}, budget)).toMatchObject({ ok: false })
    expect(await tools.call('crm', 'find', {}, budget)).toMatchObject({ ok: true })
  })
})

describe('without the context (failure 8, the control)', () => {
  it('the ungated deps list and run the search tools as before, and never ask for a channel check', async () => {
    const { deps, sent } = world({ notes_search: false })
    const names = (await listReadyTools(deps)).map(t => t.name)
    for (const n of [...OUTSIDE_COMPILED, 'notes_search']) expect(names, n).toContain(n)
    expect(await callReadyTool(deps, scope, 'slack_search_public', { keywords: ['late'] })).toMatchObject({ ok: true })
    expect(await callReadyTool(deps, scope, 'slack_read_channel', { channel_id: 'C0UNKNOWN1' })).toMatchObject({ ok: true })
    expect(sent.channelChecks).toEqual([])
    expect(sent.connection).toEqual([])
    expect(await callReadyTool(deps, scope, 'notes_search', {})).toMatchObject({ ok: true })
    expect(sent.connection.map(c => c.opts)).toEqual([undefined])
  })

  it('a malformed context is told apart from none', () => {
    for (const bad of [{ unattended: undefined }, { unattended: null }, { unattended: {} }, { unattended: { slackChannels: ['G0PRIVAT01'] } }, { unattended: { slackChannels: [], extra: 1 } }])
      expect(malformedUnattended(bad), JSON.stringify(bad)).toBe(true)
    for (const fine of [undefined, {}, { name: 'orders_search' }, { unattended: { slackChannels: [] } }, { unattended: { slackChannels: ['C0PUBLIC01'], tools: ['orders_search'] } }])
      expect(malformedUnattended(fine), JSON.stringify(fine)).toBe(false)
  })
})

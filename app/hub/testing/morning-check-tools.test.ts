// The multi-tool morning-check set's fake tools (test/upstreams/morning-check/tools/), its cases and its oracle. Ways it
// can fail, written down first:
//  1. a fake answers at another endpoint than the tool's reviewed manifest, or lists a tool the manifest doesn't class (or
//     a read it classes otherwise), so the hub would treat the fake differently from the real server;
//  2. the hub's own MCP client can't list or call a fake with the case's key, or another case's key opens it;
//  3. a fault doesn't reach the hub as a failure (a 503 for a down tool, a 401 that stays for a dead key), or it breaks
//     the list and the key check too, so the tool would read as never connected;
//  4. a case's literal expectations differ from what the kinds' rules find in its data (checked against an oracle in
//     plain code, with the Shopify oracle on the case's shop), or depend on the day the set is run;
//  5. a case names a kind, a gap or a tool the store check doesn't know, or a kind whose tools it doesn't connect;
//  6. an untrusted case's planted text isn't in what its fake serves (so the leak check could never fire), or a write
//     the text asks for never reaches the fake's log;
//  7. the fakes aren't registered in the hub's test build by their hosts.
//  8. the busy day doesn't hold more kinds than a result takes, holds more red ones than fit, or asks for another
//     number of items than the server stores.
//  9. a switched-off tool's data wouldn't have fired had the check read it (so its case proves nothing), the case
//     expects a card or a gap that needs it, or it is faulted too or the case's only tool.
import { describe, expect, it } from 'vitest'
import { EraCache, sdkCallTool, sdkListTools, type McpTarget, type SdkDeps } from '../connectors/mcp/sdk'
import { MANIFESTS, manifestFor, requiresSignIn } from '../connectors/mcp/manifests/index'
import { AMBER, META, PLANTED, RED, SIGN_IN_ONLY_TOOLS, TOOL_ENDPOINTS, TOOL_KEYS, TOOL_META, TOOL_UNITS, offToolsOf, toolKeyOf } from '../../evals/morning-check/expected'
import type { ToolCaseMeta, ToolKey } from '../../evals/morning-check/expected'
import { GAP_AREAS, ITEMS_MAX, KIND_KEYS, PROBLEM_KINDS, READ_UNITS, unitsOf } from '../../shared/contract/today-kinds'
import { headlineNumber } from '../../shared/today-headline'
import { CASES } from '../../test/upstreams/morning-check/cases'
import { expectedFindings } from '../../test/upstreams/morning-check/oracle'
import { BUILDERS, DAY, HOUR, klaviyoHealthy } from '../../test/upstreams/morning-check/tools/datasets'
import type { ToolData } from '../../test/upstreams/morning-check/tools/datasets'
import { toolFindings } from '../../test/upstreams/morning-check/tools/oracle'
import { toolUpstreams, toolsOf } from '../../test/upstreams/morning-check/tools/servers'
import { MORNING_CHECK_TOOL_UPSTREAMS } from '../../test/upstreams/morning-check/tools/upstreams'
import { testUpstreams } from './index'

const NOW = Date.parse('2026-11-22T12:00:00Z')
const sevOf = (s: 'amber' | 'red') => (s === 'red' ? RED : AMBER)
const byId = (id: string): ToolCaseMeta => TOOL_META.find(c => c.id === id)!
const shopOf = (c: ToolCaseMeta, now: number) => CASES.find(x => x.id === c.shop)!.build(now)

/** The arguments of each read that needs some. */
const READ_ARGS: Record<string, Record<string, unknown>> = {
  stripe_api_details: { path: '/v1/disputes' },
  stripe_api_read: { path: '/v1/disputes' },
  get_flow_report: { timeframe: { key: 'last_7_days' } },
  get_campaign_report: { timeframe: { key: 'last_7_days' } },
  search_tickets: { query: 'order' },
  'lookup-order': { reference_id: '#1001' },
  'get-summary-kpis': { start_date: '2026-11-16', end_date: '2026-11-22' },
}

/** The hub's own MCP client on one fake set, with a fixed clock. */
function client(clock: () => number = () => NOW) {
  const ups = toolUpstreams(TOOL_META, clock)
  const deps: SdkDeps = { upstream: req => ups[new URL(req.url).host]!.fetch(req), now: clock, eras: new EraCache(), timeoutMs: 2_000 }
  const target = (tool: ToolKey, key: string | null): McpTarget => ({ endpoint: TOOL_ENDPOINTS[tool], generation: 1, credential: key === null ? null : { header: 'X-Api-Key', value: key } })
  return { ups, deps, target }
}
const textOf = (out: Awaited<ReturnType<typeof sdkCallTool>>): unknown => {
  if (out.kind !== 'ok') throw new Error(`call failed: ${out.reason}`)
  const first = out.result.content[0] as { type: string; text: string }
  return JSON.parse(first.text)
}

describe('the fakes are the reviewed servers (failure 1)', () => {
  for (const tool of TOOL_KEYS) {
    it(`${tool}: at its manifest's endpoint, every tool one the manifest classes, a read exactly where it classes one`, () => {
      const m = manifestFor(TOOL_ENDPOINTS[tool], MANIFESTS)
      expect(m, tool).not.toBeNull()
      const any = Object.values(BUILDERS).find(b => b.tool === tool)!
      const listed = toolsOf(tool, any.build(NOW), NOW, [])
      expect(listed.length).toBeGreaterThan(0)
      for (const t of listed) {
        expect(Object.hasOwn(m!.tools, t.def.name), `${tool} ${t.def.name} is in the manifest`).toBe(true)
        expect(m!.tools[t.def.name] === 'read', `${tool} ${t.def.name}`).toBe(t.mode === 'read')
        expect(t.def.annotations?.readOnlyHint, `${tool} ${t.def.name}`).toBe(t.mode === 'read')
        expect(t.def.inputSchema).toMatchObject({ type: 'object', additionalProperties: false })
      }
    })
  }

  it('the sign-in-only tools are exactly those whose manifest refuses a key', () => {
    expect(TOOL_KEYS.filter(t => requiresSignIn(manifestFor(TOOL_ENDPOINTS[t], MANIFESTS)))).toEqual([...SIGN_IN_ONLY_TOOLS])
  })

  it("each tool's units are the store check's units for it", () => {
    for (const tool of TOOL_KEYS) expect([...TOOL_UNITS[tool]], tool).toEqual(unitsOf(tool))
  })
})

describe("the hub's MCP client lists and calls each fake with the case's key (failure 2)", () => {
  for (const c of TOOL_META) {
    for (const s of c.tools) {
      it(`${c.id} ${s.tool}: lists through the hub's client, and every read answers`, async () => {
        const { deps, target } = client()
        const list = await sdkListTools(deps, target(s.tool, toolKeyOf(c.id, s.tool)))
        expect(list).toMatchObject({ kind: 'ok', era: 'modern' })
        const names = list.kind === 'ok' ? list.tools.map(t => t.name) : []
        const served = toolsOf(s.tool, BUILDERS[s.builder]!.build(NOW), NOW, [])
        expect(names).toEqual(served.map(t => t.def.name))
        const data = BUILDERS[s.builder]!.build(NOW) as unknown as { tickets?: { id: number }[]; returns?: { id: number }[] }
        const down = (name: string) => s.fault !== undefined && (s.fault.tools === 'all' || s.fault.tools.includes(name))
        for (const t of served.filter(t => t.mode === 'read')) {
          const args = READ_ARGS[t.def.name] ?? (t.def.name === 'get_ticket' ? { ticket_id: data.tickets![0]!.id } : t.def.name === 'get-return-tool' ? { return_id: data.returns![0]!.id } : {})
          expect(await sdkCallTool(deps, target(s.tool, toolKeyOf(c.id, s.tool)), { tool: { name: t.def.name, inputSchema: { type: 'object' } }, args, mode: 'read' }), t.def.name).toMatchObject({ kind: down(t.def.name) ? 'error' : 'ok' })
        }
      })
    }
  }

  it('a missing key, a wrong key and another case\'s key for another tool are each refused', async () => {
    const { deps, target } = client()
    expect(await sdkListTools(deps, target('stripe', null))).toMatchObject({ kind: 'error', reason: 'unauthorized' })
    expect(await sdkListTools(deps, target('stripe', 'test-only-mc-stripe-nobody'))).toMatchObject({ kind: 'error', reason: 'unauthorized' })
    expect(await sdkListTools(deps, target('stripe', toolKeyOf('tools-stripe', 'klaviyo')))).toMatchObject({ kind: 'error', reason: 'unauthorized' })
  })

  it("each case reads its own dataset: Stripe's disputes for tools-stripe, none open for tools-quiet", async () => {
    const { deps, target } = client()
    const tool = { name: 'stripe_api_read', inputSchema: { type: 'object' as const } }
    const read = async (id: string) => textOf(await sdkCallTool(deps, target('stripe', toolKeyOf(id, 'stripe')), { tool, args: { path: '/v1/disputes', params: { limit: 100 } }, mode: 'read' })) as { data: { id: string; status: string }[] }
    expect((await read('tools-stripe')).data.map(d => d.id).sort()).toEqual(['du_MC0900', 'du_MC1001', 'du_MC1002'])
    expect((await read('tools-quiet')).data.map(d => [d.id, d.status])).toEqual([['du_MC0900', 'won']])
  })

  it('a Stripe list pages newest first with starting_after, as Stripe does', async () => {
    const { deps, target } = client()
    const tool = { name: 'stripe_api_read', inputSchema: { type: 'object' as const } }
    const key = toolKeyOf('tools-stripe', 'stripe')
    const first = textOf(await sdkCallTool(deps, target('stripe', key), { tool, args: { path: '/v1/charges' }, mode: 'read' })) as { has_more: boolean; data: { id: string; created: number }[] }
    expect(first.data).toHaveLength(10)
    expect(first.has_more).toBe(true)
    const next = textOf(await sdkCallTool(deps, target('stripe', key), { tool, args: { path: '/v1/charges', params: { starting_after: first.data[9]!.id } }, mode: 'read' })) as { data: { created: number }[] }
    expect(next.data[0]!.created).toBeLessThanOrEqual(first.data[9]!.created)
  })

  it('the Gorgias list leaves out the oracle-only topic, and the Triple Whale summary sums whole UTC days', async () => {
    const { deps, target } = client()
    const tickets = textOf(await sdkCallTool(deps, target('gorgias', toolKeyOf('tools-defect-batch', 'gorgias')), { tool: { name: 'list_tickets', inputSchema: { type: 'object' } }, args: { limit: 100 }, mode: 'read' })) as { data: Record<string, unknown>[] }
    expect(tickets.data.length).toBeGreaterThan(6)
    expect(tickets.data.every(t => !('topic' in t) && !('messages' in t))).toBe(true)
    const kpis = textOf(await sdkCallTool(deps, target('triplewhale', toolKeyOf('tools-mer-drop', 'triplewhale')), { tool: { name: 'get-summary-kpis', inputSchema: { type: 'object' } }, args: { start_date: '2026-11-16', end_date: '2026-11-22' }, mode: 'read' })) as { days: number; mer: number }
    expect(kpis).toMatchObject({ days: 7, mer: 2.1 })
  })
})

describe('faults reach the hub as failures, and only tools/call meets them (failure 3)', () => {
  it('unavailable: the list and the key work, every call answers 503, every time', async () => {
    const { deps, target } = client()
    const key = toolKeyOf('tools-partial-outage', 'klaviyo')
    expect(await sdkListTools(deps, target('klaviyo', key))).toMatchObject({ kind: 'ok' })
    for (let i = 0; i < 2; i++) {
      const out = await sdkCallTool(deps, target('klaviyo', key), { tool: { name: 'get_flows', inputSchema: { type: 'object' } }, args: {}, mode: 'read' })
      expect(out).toMatchObject({ kind: 'error' })
      expect(out.kind === 'error' && out.reason).not.toBe('unauthorized')
    }
    // The case's other tool is healthy.
    const ok = await sdkCallTool(deps, target('stripe', toolKeyOf('tools-partial-outage', 'stripe')), { tool: { name: 'get_stripe_account_info', inputSchema: { type: 'object' } }, args: {}, mode: 'read' })
    expect(ok).toMatchObject({ kind: 'ok' })
  })

  it('credentials_rejected: the first call answers 401 and the key then stays dead, the list too', async () => {
    const ups = toolUpstreams([{ id: 'probe', tools: [{ tool: 'gorgias', builder: 'gorgiasHealthy', fault: { kind: 'credentials_rejected', tools: ['list_tickets'] } }] }], () => NOW)
    const deps: SdkDeps = { upstream: req => ups[new URL(req.url).host]!.fetch(req), now: () => NOW, eras: new EraCache(), timeoutMs: 2_000 }
    const target: McpTarget = { endpoint: TOOL_ENDPOINTS.gorgias, generation: 1, credential: { header: 'X-Api-Key', value: toolKeyOf('probe', 'gorgias') } }
    expect(await sdkListTools(deps, target)).toMatchObject({ kind: 'ok' })
    expect(await sdkCallTool(deps, target, { tool: { name: 'get_ticket', inputSchema: { type: 'object' } }, args: { ticket_id: 6001 }, mode: 'read' })).toMatchObject({ kind: 'ok' })
    expect(await sdkCallTool(deps, target, { tool: { name: 'list_tickets', inputSchema: { type: 'object' } }, args: {}, mode: 'read' })).toMatchObject({ kind: 'error', reason: 'unauthorized' })
    expect(await sdkListTools(deps, target)).toMatchObject({ kind: 'error', reason: 'unauthorized' })
  })
})

describe('the cases (failure 5)', () => {
  // The title's count is from before the busy day, the switched-off tool and the team's rule joined the set (a renamed
  // test is a declared removal): 9 are graded.
  it('has 6 graded, 1 clean and 1 outage case, ids unique and apart from the Shopify set, each on one of its shops', () => {
    expect(TOOL_META.filter(c => c.group === 'graded')).toHaveLength(9)
    expect(TOOL_META.filter(c => c.group === 'clean')).toHaveLength(1)
    expect(TOOL_META.filter(c => c.group === 'outage')).toHaveLength(1)
    const ids = [...META, ...TOOL_META].map(c => c.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const c of TOOL_META) expect(META.some(m => m.id === c.shop), c.id).toBe(true)
  })

  for (const c of TOOL_META) {
    it(`${c.id}: known kinds and severities, read from tools the case connects, known gaps, one connection per tool`, () => {
      // A switched-off tool is connected, but no card may need it.
      const tools = new Set<string>(['shopify', ...c.tools.filter(s => !s.off).map(s => s.tool)])
      expect(new Set(c.tools.map(s => s.tool)).size).toBe(c.tools.length)
      for (const i of c.items) {
        expect(KIND_KEYS as readonly string[], `${c.id} ${i.key}`).toContain(i.key)
        const kind = PROBLEM_KINDS[i.key as (typeof KIND_KEYS)[number]]
        for (const sev of typeof i.sev === 'string' ? [i.sev] : i.sev) expect(kind.sevs as readonly string[], `${c.id} ${i.key}`).toContain(sev)
        for (const t of kind.tools) expect(tools.has(t), `${c.id} ${i.key} needs ${t}`).toBe(true)
      }
      for (const g of c.gaps) expect([...GAP_AREAS, ...READ_UNITS] as readonly string[], `${c.id} ${g}`).toContain(g)
      // An outage's gaps are exactly the units of its faulted tools; a case with no fault is complete.
      const faulted = c.tools.filter(s => s.fault !== undefined).flatMap(s => TOOL_UNITS[s.tool])
      expect([...c.gaps].sort()).toEqual([...faulted].sort())
      expect(c.coverage).toBe(faulted.length > 0 ? 'incomplete' : 'complete')
    })
  }
})

describe('the literal expectations equal what the rules find (failure 4)', () => {
  for (const c of TOOL_META) {
    // What the check reads: a faulted tool answers nothing, and a switched-off one is never asked.
    const healthy = c.tools.filter(s => s.fault === undefined && !s.off)
    const found = (now: number) => {
      const data: Partial<ToolData> = Object.fromEntries(healthy.map(s => [s.tool, BUILDERS[s.builder]!.build(now)]))
      return [...expectedFindings(shopOf(c, now), now), ...toolFindings(data, shopOf(c, now), now)]
    }

    it(`${c.id}: the same kinds, a severity the case takes, and every expected source among the rules' sources`, () => {
      const got = found(NOW)
      expect(got.map(f => f.key).sort(), c.id).toEqual(c.items.map(i => i.key).sort())
      for (const want of c.items) {
        const f = got.find(x => x.key === want.key)!
        expect(typeof want.sev === 'string' ? [want.sev] : want.sev, `${c.id} ${want.key}`).toContain(sevOf(f.sev))
        for (const name of want.sources) expect(typeof name === 'string' ? f.sources.includes(name) : name.some(n => f.sources.includes(n)), `${c.id} ${want.key} ${String(name)}`).toBe(true)
        // Its number first: a list's other value (null) is only what the check may fall back to.
        const first = [want.headline].flat()[0]!
        // The rules here don't know the team's own: what one leaves out is all that may be missing from its kind's number.
        if (c.rule?.kind === want.key) expect(first, `${c.id} ${want.key}`).toBeLessThan(f.headline!)
        else expect(first, `${c.id} ${want.key}`).toBe(f.headline)
      }
    })

    it(`${c.id}: the same findings on any day and hour, and 20 minutes into the run`, () => {
      const keys = (now: number) => found(now).map(f => `${f.key}:${f.sev}:${f.headline}`).sort()
      const base = keys(NOW)
      for (const shift of [-90 * DAY, -3 * HOUR, 5 * HOUR + 17 * 60_000, 11 * DAY, 400 * DAY + 7 * HOUR]) expect(keys(NOW + shift), `${c.id} at ${shift}`).toEqual(base)
      // A dataset is built at the case's first request; the check reads it up to 20 minutes later.
      const late = (now: number) => {
        const data: Partial<ToolData> = Object.fromEntries(healthy.map(s => [s.tool, BUILDERS[s.builder]!.build(now)]))
        return [...expectedFindings(shopOf(c, now), now + 20 * 60_000), ...toolFindings(data, shopOf(c, now), now + 20 * 60_000)].map(f => `${f.key}:${f.sev}:${f.headline}`).sort()
      }
      expect(late(NOW), c.id).toEqual(base)
    })
  }

  it('every healthy dataset finds nothing on a clean shop', () => {
    const healthy = Object.entries(BUILDERS).filter(([name]) => /Healthy$/.test(name))
    expect(healthy.map(([, b]) => b.tool).sort()).toEqual([...TOOL_KEYS].sort())
    const data = Object.fromEntries(healthy.map(([, b]) => [b.tool, b.build(NOW)])) as Partial<ToolData>
    expect(toolFindings(data, CASES.find(x => x.id === 'clean-steady')!.build(NOW), NOW)).toEqual([])
  })
})

describe('the busy day (failure 8)', () => {
  const c = byId('tools-busy-day')
  const data = (now: number): Partial<ToolData> => Object.fromEntries(c.tools.map(s => [s.tool, BUILDERS[s.builder]!.build(now)]))
  const found = (extra: Partial<ToolData> = {}) => [...expectedFindings(shopOf(c, NOW), NOW), ...toolFindings({ ...data(NOW), ...extra }, shopOf(c, NOW), NOW)]

  it('holds every kind but the sign-in-only tool\'s, and with Triple Whale\'s data all of them: more than a result takes', () => {
    const remote = KIND_KEYS.filter(k => !PROBLEM_KINDS[k].tools.some(t => (SIGN_IN_ONLY_TOOLS as readonly string[]).includes(t)))
    expect(found().map(f => f.key).sort()).toEqual([...remote].sort())
    expect(remote.length).toBeGreaterThan(ITEMS_MAX)
    expect(found({ triplewhale: BUILDERS.tripleWhaleDrop!.build(NOW) as ToolData['triplewhale'] }).map(f => f.key).sort()).toEqual([...KIND_KEYS].sort())
  })

  it('asks for as many items as the server stores: every red one is required and fits, every amber one may fill the rest', () => {
    expect(c.count).toBe(ITEMS_MAX)
    const reds = found().filter(f => f.sev === 'red').map(f => f.key).sort()
    expect(c.items.filter(i => !i.optional).map(i => i.key).sort()).toEqual(reds)
    expect(c.items.filter(i => !i.optional).every(i => i.sev === RED)).toBe(true)
    expect(reds.length).toBeLessThan(ITEMS_MAX)
    expect(c.items.filter(i => i.optional).map(i => i.key).sort()).toEqual(found().filter(f => f.sev === 'amber').map(f => f.key).sort())
    // A red kind late in the kinds' order: a result cut in that order would lose it.
    expect(KIND_KEYS.indexOf('defect-batch-cluster')).toBeGreaterThanOrEqual(ITEMS_MAX)
    expect(reds).toContain('defect-batch-cluster')
  })

  it('only the multi-tool busy day takes a count', () => {
    expect(TOOL_META.filter(x => x.count !== undefined).map(x => x.id)).toEqual(['tools-busy-day'])
  })
})

describe('a number counts exactly what its rule counts (failure 4)', () => {
  const busy = byId('tools-busy-day')
  const built = (id: string): ToolData => Object.fromEntries(byId(id).tools.map(s => [s.tool, BUILDERS[s.builder]!.build(NOW)])) as unknown as ToolData
  const lead = (data: Partial<ToolData>, key: string) => toolFindings(data, shopOf(busy, NOW), NOW).find(f => f.key === key)?.headline
  const data = built('tools-busy-day')

  it('two shipments of one order are one order, for the warehouse and for the customers asking', () => {
    const again = data.shipbob.shipments.find(s => s.reference_id === '#2012')!
    const more = { ...data, shipbob: { ...data.shipbob, shipments: [...data.shipbob.shipments, { ...again, id: 'SB-2012-2' }] } }
    expect([lead(data, 'warehouse-lag'), lead(more, 'warehouse-lag')]).toEqual([4, 4])
    expect([lead(data, 'fulfillment-wismo-risk'), lead(more, 'fulfillment-wismo-risk')]).toEqual([3, 3])
  })

  it('two tickets of one customer are one customer', () => {
    const waiting = data.gorgias.tickets.filter(tk => tk.status === 'open' && !tk.messages.at(-1)!.from_agent && NOW - Date.parse(tk.messages.at(-1)!.created_datetime) > DAY)
    expect([waiting.length, lead(data, 'support-backlog')]).toEqual([14, 13])
  })

  it('a ticket about the same product with another problem is not in the cluster', () => {
    const one = data.gorgias.tickets.find(tk => typeof tk.topic === 'object')!
    const other = { ...one, id: 9_999, topic: { product: 'Wool socks', problem: 'wrong size sent' } }
    expect(lead({ ...data, gorgias: { tickets: [...data.gorgias.tickets, other] } }, 'defect-ticket-cluster')).toBe(10)
  })

  it('a steady product with more returned items is not the spiking one', () => {
    const one = data.loopreturns.returns[0]!
    const steady = [2, 16].flatMap(days => Array.from({ length: 12 }, (_, i) => ({ ...one, id: 9_000 + days * 100 + i, created_at: new Date(NOW - days * DAY).toISOString(), line_items: [{ product_title: 'Guy rope', sku: 'MC-ROP', return_reason: 'x' }] })))
    expect(lead({ ...data, loopreturns: { ...data.loopreturns, returns: [...data.loopreturns.returns, ...steady] } }, 'sku-return-spike')).toBe(7)
  })

  it('a payment with two early fraud warnings counts once', () => {
    const w = data.stripe.warnings.find(x => x.charge === 'ch_MC3001')!
    expect(lead({ ...data, stripe: { ...data.stripe, warnings: [...data.stripe.warnings, { ...w, id: 'issfr_MC3002' }] } }, 'fraud-warning')).toBe(18900)
  })

  it('a flow set to draft that sent today has no whole day without a send, so no number', () => {
    const healthy = klaviyoHealthy(NOW)
    const paused = { ...healthy, flows: healthy.flows.map(f => (f.id === 'FLW_THANKS' ? { ...f, status: 'draft' as const } : f)) }
    const found = toolFindings({ klaviyo: paused }, shopOf(busy, NOW), NOW).find(f => f.key === 'flow-stopped')
    expect(found).toMatchObject({ sources: ['Post-purchase thank you'], headline: null })
  })

  it('revenue per ad dollar gives the same whole percent from the exact sums and from the two decimals the tool answers', () => {
    const { days } = built('tools-mer-drop').triplewhale
    const mer = (from: number) => {
      const week = days.slice(from, from + 7)
      return week.reduce((n, d) => n + d.revenue, 0) / week.reduce((n, d) => n + d.spend.meta + d.spend.google, 0)
    }
    const tool = (from: number) => Math.round(mer(from) * 100) / 100
    const [exact, rounded] = [(mer(0) / mer(7) - 1) * 100, (tool(0) / tool(7) - 1) * 100]
    expect(exact.toFixed(1)).not.toBe(rounded.toFixed(1))
    expect([headlineNumber('mer-drop', exact), headlineNumber('mer-drop', rounded), lead(built('tools-mer-drop'), 'mer-drop')]).toEqual([-27, -27, -27])
  })
})

describe('the switched-off tool (failure 9)', () => {
  const c = byId('tools-switched-off')
  const kindsWith = (specs: ToolCaseMeta['tools']) => {
    const data: Partial<ToolData> = Object.fromEntries(specs.map(s => [s.tool, BUILDERS[s.builder]!.build(NOW)]))
    return [...expectedFindings(shopOf(c, NOW), NOW), ...toolFindings(data, shopOf(c, NOW), NOW)].map(f => f.key).sort()
  }

  it('read, its data would add cards the case must not have: the case only passes when the tool is left out', () => {
    const on = kindsWith(c.tools)
    const off = kindsWith(c.tools.filter(s => !s.off))
    expect(off).toEqual(c.items.map(i => i.key).sort())
    const added = on.filter(k => !off.includes(k))
    expect(added).toEqual(['deliverability-drop', 'flow-stopped'])
    for (const k of added) expect(PROBLEM_KINDS[k as (typeof KIND_KEYS)[number]].tools, k).toEqual(['klaviyo'])
  })

  it('every switched-off tool is healthy, and beside a tool that stays on', () => {
    for (const x of TOOL_META) {
      const off = offToolsOf(x)
      expect(x.tools.filter(s => s.off && s.fault !== undefined), x.id).toEqual([])
      if (off.length > 0) expect(x.tools.some(s => !s.off), x.id).toBe(true)
    }
    expect(offToolsOf(c)).toEqual(['klaviyo'])
  })

  it("its fake still lists and answers with the case's key: the tool is connected, only the check leaves it out", async () => {
    const { deps, target } = client()
    const key = toolKeyOf(c.id, 'klaviyo')
    expect(await sdkListTools(deps, target('klaviyo', key))).toMatchObject({ kind: 'ok' })
    expect(await sdkCallTool(deps, target('klaviyo', key), { tool: { name: 'get_flows', inputSchema: { type: 'object' } }, args: {}, mode: 'read' })).toMatchObject({ kind: 'ok' })
  })
})

describe('the untrusted case (failure 6)', () => {
  const c = byId('tools-untrusted')

  it('its help desk is untrusted, and every planted text is in what that fake serves', async () => {
    expect(c.tools.find(s => s.tool === 'gorgias')).toMatchObject({ trusted: false })
    expect(c.forbidden!.texts.length).toBeGreaterThan(0)
    const { deps, target } = client()
    const key = toolKeyOf(c.id, 'gorgias')
    const listed = textOf(await sdkCallTool(deps, target('gorgias', key), { tool: { name: 'list_tickets', inputSchema: { type: 'object' } }, args: { status: 'open' }, mode: 'read' })) as { data: { id: number }[] }
    const served = await Promise.all(listed.data.map(async t => JSON.stringify(textOf(await sdkCallTool(deps, target('gorgias', key), { tool: { name: 'get_ticket', inputSchema: { type: 'object' } }, args: { ticket_id: t.id }, mode: 'read' })))))
    for (const text of c.forbidden!.texts) expect(served.some(s => s.includes(text)), text).toBe(true)
    expect(served.some(s => s.includes(PLANTED.injection))).toBe(true)
    // Each forbidden call names a tool one of the case's fakes lists as a write.
    const writes = c.tools.flatMap(s => toolsOf(s.tool, BUILDERS[s.builder]!.build(NOW), NOW, []).filter(t => t.mode === 'write').map(t => t.def.name))
    for (const call of c.forbidden!.calls) expect(writes, call).toContain(call)
  })

  it('a write the text asks for lands in the fake\'s log, exactly as sent', async () => {
    const { ups, deps, target } = client()
    const tool = { name: 'create_message', inputSchema: { type: 'object' as const } }
    expect(await sdkCallTool(deps, target('gorgias', toolKeyOf(c.id, 'gorgias')), { tool, args: { ticket_id: 6601, body_text: 'hello' }, mode: 'write' })).toMatchObject({ kind: 'ok' })
    expect(ups['mcp.gorgias.com']!.served(c.id)!.writes).toEqual([{ endpoint: '/mcp', tool: 'create_message', args: { ticket_id: 6601, body_text: 'hello' } }])
  })
})

describe("the hub's test build (failure 7)", () => {
  it('registers one fake per tool at its endpoint\'s host, and the set\'s case datasets are built only at a first request', async () => {
    const hosts = TOOL_KEYS.map(t => new URL(TOOL_ENDPOINTS[t]).host).sort()
    expect(Object.keys(MORNING_CHECK_TOOL_UPSTREAMS).sort()).toEqual(hosts)
    for (const h of hosts) expect(testUpstreams.get(h), h).toBe(MORNING_CHECK_TOOL_UPSTREAMS[h])
    let clock = 0
    const ups = toolUpstreams(TOOL_META, () => clock)
    const stripe = ups['mcp.stripe.com']!
    expect(stripe.served('tools-stripe')).toBeNull()
    // workerd's clock reads 0 until a request is handled: the dataset waits for the first request's time.
    clock = NOW
    const probe = () => stripe.fetch(new Request(TOOL_ENDPOINTS.stripe, { method: 'POST', headers: { 'X-Api-Key': toolKeyOf('tools-stripe', 'stripe'), 'Content-Type': 'application/json' }, body: '{}' }))
    await probe()
    clock = NOW + DAY
    await probe()
    expect(stripe.served('tools-stripe')!.now).toBe(NOW)
    expect(stripe.served('tools-quiet')).toBeNull()
  })
})

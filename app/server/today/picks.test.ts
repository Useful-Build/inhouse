// The day's picks on the server, end to end over the migrated test D1: the real `routineEnd` stores them, the real
// store serves them on route 57. Ways it can fail, written down first:
//  1. a valid run stores no picks, or picks that ignore its cards (a lead of an area with a card on Today shows);
//  2. a re-delivered end, or one whose batch failed once, stores a second row or different picks;
//  3. an overtaken run, a failed one, an invalid result or a store that isn't connected stores picks, or Today serves a
//     run's picks other than the newest valid run's;
//  4. leads from a run that read nothing (the coverage backstop) or from an area it couldn't read reach the picks;
//  5. a refresh, later the same day, serves different picks; no shown run serves something other than null; a stored
//     row that doesn't parse is served instead of failing loud;
//  6. a tool connected by address that the agent can't read (one person's, paused, not live, no read tool offered, an
//     address no vendor's, a vendor with no questions, an entry the hub couldn't read) gets cards, or a readable one doesn't; a failed
//     connection list stores anything instead of throwing so the end is retried.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { ToolInfo } from '../../hub/index/contract.ts'
import { PicksSchema } from '../../shared/contract/picks.ts'
import type { Picks } from '../../shared/contract/picks.ts'
import { TodayAnswerSchema } from '../../shared/contract/today.ts'
import type { TurnEndPayload } from '../do/brand-agent/ports.ts'
import type { DueTask } from '../do/brand-agent/scheduler.ts'
import { routineEnd } from '../routines/end.ts'
import { endTaskId } from '../routines/keys.ts'
import { FakeScheduler, wrapD1 } from '../routines/test-kit.ts'
import { quietStock } from '../stock/testing/support.ts'
import { todayStore } from './store.ts'

const db = env.DB
const ROUTINE = 'routine-morning-check'
const DAY = '2026-06-01'
const at = (iso: string) => Date.parse(iso)
const NOW = at('2026-06-01T15:00:00Z') // 11:00 on June 1 in New York (the default zone)

const tool = (connector: string): ToolInfo => ({ name: 'orders_list', connector, description: 'x', inputSchema: {} })
const hubWith = (tools: ToolInfo[]) => ({ listTools: async () => ({ ok: true as const, value: tools }) })
const SHOPIFY = hubWith([tool('shopify')])

/** One of a connection's tools as the hub lists it, offered for reading unless `over` says otherwise. */
const hubTool = (name: string, over: Record<string, unknown> = {}) => ({ name, hubName: `x_${name}`, defHash: 'a'.repeat(64), mode: 'read', hidden: null, ...over })
/** A connection as the hub lists it (`ConnectionSummary`), everyone's, live, at this address, with one read tool. */
const connection = (slug: string, mcp: string | null, over: Record<string, unknown> = {}) => ({
  accountId: `mcp:${slug}`, slug, generation: 1, policyRev: 1, transport: 'https', path: 'signin', connector: null, trusted: false, paused: false,
  state: 'live', list: null, tools: [hubTool('list_things')], owner: null, destinations: { mcp }, ...over,
})
const STRIPE = connection('payments', 'https://mcp.stripe.com/')
const KLAVIYO = connection('email', 'https://mcp.klaviyo.com/mcp')
const SLACK = connection('teamslack', 'https://mcp.slack.com/mcp')
type Connections = { listConnections: () => Promise<unknown>; listAccounts: () => Promise<unknown> }
const listing = (entries: unknown[]): Connections => ({
  listConnections: async () => ({ ok: true, value: entries }),
  listAccounts: async () => ({ ok: true, value: [] }),
})
const NONE = listing([])

const item = (key: string, area: string) => ({
  key, sev: '#b97a14', area, title: `Title of ${key}`, sub: 'sub', cost: null, costNote: '', next: 'Do the next thing',
  found: [['Count', '4']], sources: [{ n: '#1042', text: 'x' }], since: null,
})
const LATE = item('late-orders', 'Orders')
const lead = (kind: string, value: string | null = null) => ({ kind, tool: 'shopify', fact: `Fact about ${kind}.`, value })
const LEADS = [lead('orders-waiting'), lead('sales-change', '12.4%'), lead('slow-stock'), lead('repeat-customers'), lead('refunds-rising')]
const result = (over: Record<string, unknown> = {}) => ({ coverage: 'complete', gaps: [], items: [LATE], leads: LEADS, ...over })
/** The day's figures as the figures task stores them: sales up 12.4% on the week before, so the code's sales lead is the model's. */
const storeSales = () => db.prepare('INSERT OR REPLACE INTO today_summaries (local_date, as_of_ms, summary_json) VALUES (?, ?, ?)').bind(DAY, at('2026-06-01T09:00:00Z'), JSON.stringify({
  tool: 'shopify', asOf: { iso: '2026-06-01T09:00:00.000Z', ms: at('2026-06-01T09:00:00Z') }, sales: { total: { minor: 11240, currency: 'USD' }, previous: { minor: 10000, currency: 'USD' } }, waiting: null, refunds: null,
})).run()
/** The leads as stored: the sales change's figure is the code's, from the day's figures. */
const STORED_LEADS = LEADS.map(l => (l.kind === 'sales-change' ? { ...l, fact: '$112 in the last 7 days, up from $100 the 7 days before' } : l))

let n = 0
async function addSlot(over: { claimed: number; kind?: 'scheduled' | 'manual'; storeCall?: boolean }) {
  const id = ++n
  const kind = over.kind ?? 'scheduled'
  const key = kind === 'scheduled' ? `${ROUTINE}|${DAY}|06:00` : `now|${ROUTINE}|pick${String(id).padStart(8, '0')}`
  const turnId = `t_picks_${id}`
  await db.prepare(
    `INSERT INTO routine_slots (slot_key, routine_id, kind, local_date, local_time, tz, due_at_ms, deadline_ms, state, chat_id, client_key, prompt_text, submit_json, routine_rev, creator_id, claimed_at_ms, turn_id)
     VALUES (?, ?, ?, ?, ?, 'America/New_York', ?, ?, 'started', ?, ?, 'p', '{}', 1, 'm_system', ?, ?)`,
  ).bind(key, ROUTINE, kind, DAY, kind === 'scheduled' ? '06:00' : null, over.claimed, over.claimed + 600_000, `rc_picks${id}`, `rs_picks${id}`, over.claimed, turnId).run()
  if (over.storeCall !== false) {
    await db.prepare("INSERT INTO tool_calls (turn_id, n, chat_id, member_id, hook, tool, decision, input_bytes, input_sha256, at_ms) VALUES (?, 0, ?, 'm_system', 'pre', 'mcp__apps__orders_list', 'allow', 1, 'x', 1)").bind(turnId, `rc_picks${id}`).run()
  }
  await quietStock(over.claimed)
  return { key, turnId, runId: `r_picks_${id}` }
}

const scheduler = new FakeScheduler()
const deliver = (s: { key: string; turnId: string; runId: string }, structured: unknown, nowMs: number, e: Partial<TurnEndPayload> = {}, hub: { listTools: () => Promise<unknown> } = SHOPIFY, d1: D1Database = db, connections: Connections = NONE) => {
  const payload: TurnEndPayload = { turnId: s.turnId, runId: s.runId, chatId: 'c', outcome: 'done', failure: null, structuredOutput: structured, ...e }
  const task: DueTask = { id: endTaskId(s.key), kind: 'routine-end', gen: 1, dueAtMs: nowMs, payload, attempts: 0 }
  return routineEnd(task, { nowMs, env: { DB: d1, HUB: hub, HUB_CONNECT: connections } as unknown as Env, scheduler, agent: { changed: () => {} } })
}

const rows = async () => (await db.prepare('SELECT slot_key, run_id, leads_json, picks_json FROM today_picks ORDER BY slot_key').all<{ slot_key: string; run_id: string; leads_json: string; picks_json: string }>()).results
const served = async (nowMs = NOW): Promise<Picks | null> => TodayAnswerSchema.parse(await todayStore({ db }).read(nowMs)).picks
const ids = (p: Picks | null) => p?.sets.map(s => s.map(c => c.id)) ?? null

beforeEach(async () => {
  await db.batch([
    db.prepare('DELETE FROM today_picks'), db.prepare('DELETE FROM today_aside'), db.prepare('DELETE FROM today_items'), db.prepare('DELETE FROM tool_calls'),
    db.prepare('DELETE FROM routine_slots'), db.prepare('DELETE FROM activity_lines'), db.prepare('DELETE FROM notice_reads'), db.prepare('DELETE FROM notices'),
    db.prepare('DELETE FROM today_summaries'),
  ])
})

describe('a valid run stores its picks (failure 1)', () => {
  it("stores the run's leads and the sets built from them, leaving out the areas of its cards, and route 57 serves them", async () => {
    const s = await addSlot({ claimed: at('2026-06-01T10:00:00Z') })
    await storeSales()
    await deliver(s, result(), at('2026-06-01T10:03:00Z'))
    const [row] = await rows()
    expect(row).toMatchObject({ slot_key: s.key, run_id: s.runId })
    expect(JSON.parse(row!.leads_json)).toEqual(STORED_LEADS)
    const picks = PicksSchema.parse(JSON.parse(row!.picks_json))
    expect(picks.fromRun).toBe(s.key)
    // Late orders is on Today: the orders lead and the orders starter wait; Shopify alone shows topics.
    expect(ids(picks)).toEqual([
      ['lead:repeat-customers', 'lead:slow-stock', 'lead:sales-change', 'lead:refunds-rising', 'routine:monday-review'],
      ['starter:shopify:1', 'starter:shopify:2', 'routine:sell-out-daily'],
    ])
    expect(picks.sets[0]!.map(c => [c.kind, c.tag])).toEqual([['topic', 'Customers'], ['topic', 'Stock'], ['topic', 'Sales'], ['topic', 'Refunds'], ['routine', 'Routine']])
    expect(picks.sets[0]![2]!.question).toBe('What drove the 12.4% change in sales this week?')
    expect(await served()).toEqual(picks)
  })

})

describe('the tools the picks ask about (failure 6)', () => {
  it('a tool connected by address that is readable gets its starter cards: Stripe, Klaviyo and Slack beside the store', async () => {
    const s = await addSlot({ claimed: at('2026-06-01T10:00:00Z') })
    await storeSales()
    // The turn read Stripe and Klaviyo too: a connected tool it never read would make the run incomplete.
    for (const [i, name] of ['payments_list', 'email_list'].entries()) {
      await db.prepare("INSERT INTO tool_calls (turn_id, n, chat_id, member_id, hook, tool, decision, input_bytes, input_sha256, at_ms) VALUES (?, ?, 'rc_picks', 'm_system', 'pre', ?, 'allow', 1, 'x', 1)").bind(s.turnId, i + 1, `mcp__apps__${name}`).run()
    }
    const hub = hubWith([tool('shopify'), { ...tool('mcp:payments'), name: 'payments_list' }, { ...tool('mcp:email'), name: 'email_list' }])
    await deliver(s, result(), at('2026-06-01T10:03:00Z'), {}, hub, db, listing([SLACK, STRIPE, KLAVIYO]))
    const picks = await served()
    // Late orders is on Today; the strongest open lead stands in the middle, each other tool's first starter beside it.
    expect(ids(picks)![0]).toEqual(['starter:klaviyo:0', 'starter:stripe:0', 'lead:sales-change', 'starter:slack:0', 'routine:monday-review'])
    expect(picks!.sets[0]![2]).toMatchObject({ kind: 'lead', tag: 'Shopify' })
    expect(new Set(picks!.sets.flat().map(c => c.tool))).toEqual(new Set(['shopify', 'stripe', 'klaviyo', 'slack', null]))
  })

  it("one person's, a paused, a not-live, no read tool offered, an unknown address, a vendor with no questions and an unreadable entry get none", async () => {
    const s = await addSlot({ claimed: at('2026-06-01T10:00:00Z') })
    const notReadable = [
      connection('mine', 'https://mcp.stripe.com/', { owner: 'm_someone' }),
      connection('paused', 'https://mcp.klaviyo.com/mcp', { paused: true }),
      connection('expired', 'https://mcp.slack.com/mcp', { state: 'sign_in_again' }),
      connection('custom', 'https://mcp.example.com/mcp'),
      connection('docs', 'https://mcp.notion.com/mcp'),
      connection('noreads', 'https://mcp.stripe.com/', { tools: [] }),
      connection('writesonly', 'https://mcp.klaviyo.com/mcp', { tools: [hubTool('send', { mode: 'write' }), hubTool('ask', { mode: 'ask' }), hubTool('fresh', { mode: 'new' }), hubTool('none', { mode: 'off' })] }),
      connection('drifted', 'https://mcp.slack.com/mcp', { tools: [hubTool('a', { hidden: 'changed' }), hubTool('b', { hidden: 'gone' }), hubTool('c', { hidden: 'rejected' })] }),
      { accountId: 'mcp:broken', unreadable: 'internal' },
    ]
    await deliver(s, result({ items: [], leads: [] }), at('2026-06-01T10:03:00Z'), {}, hubWith([tool('shopify'), tool('mcp:mine')]), db, listing(notReadable))
    const picks = await served()
    expect(picks!.sets.flat().every(c => c.tool === null || c.tool === 'shopify')).toBe(true)
    expect(ids(picks)![0]).toEqual(['starter:shopify:2', 'starter:shopify:1', 'starter:shopify:0', 'starter:shopify:3', 'routine:monday-review'])
  })

  it('a failed connection list throws, so the end is retried: nothing is written until it reads', async () => {
    const s = await addSlot({ claimed: at('2026-06-01T10:00:00Z') })
    const refused: Connections = { ...NONE, listConnections: async () => ({ ok: false, error: { code: 'upstream_unavailable', message: 'hub down' } }) }
    const thrown: Connections = { ...NONE, listConnections: async () => { throw new Error('binding gone') } }
    await expect(deliver(s, result(), at('2026-06-01T10:03:00Z'), {}, SHOPIFY, db, refused)).rejects.toThrow("the hub's connection list failed (upstream_unavailable)")
    await expect(deliver(s, result(), at('2026-06-01T10:03:30Z'), {}, SHOPIFY, db, thrown)).rejects.toThrow('binding gone')
    expect(await rows()).toEqual([])
    expect((await db.prepare('SELECT state FROM routine_slots WHERE slot_key = ?').bind(s.key).first<string>('state'))).toBe('started')
    expect((await db.prepare('SELECT COUNT(*) AS n FROM today_items').first<number>('n'))).toBe(0)
    await deliver(s, result(), at('2026-06-01T10:04:00Z'), {}, SHOPIFY, db, listing([STRIPE]))
    expect((await rows()).map(r => r.slot_key)).toEqual([s.key])
  })

  it('an overtaken run asks for the connection list once, for its report, and stores no picks', async () => {
    const morning = await addSlot({ claimed: at('2026-06-01T10:00:00Z') })
    const manual = await addSlot({ claimed: at('2026-06-01T14:00:00Z'), kind: 'manual' })
    await deliver(manual, result(), at('2026-06-01T14:02:00Z'))
    const before = await rows()
    let asked = 0
    await deliver(morning, result(), at('2026-06-01T14:05:00Z'), {}, SHOPIFY, db, { ...NONE, listConnections: async () => { asked++; return { ok: true, value: [] } } })
    expect(asked).toBe(1)
    expect(await rows()).toEqual(before)
  })
})

describe('once per run (failure 2)', () => {
  it('a re-delivered end stores nothing more and changes nothing', async () => {
    const s = await addSlot({ claimed: at('2026-06-01T10:00:00Z') })
    await deliver(s, result(), at('2026-06-01T10:03:00Z'))
    const first = await rows()
    await deliver(s, result({ leads: [lead('order-value')] }), at('2026-06-01T10:09:00Z'))
    expect(await rows()).toEqual(first)
  })

  it('an end batch that fails once, re-delivered, stores the picks exactly once', async () => {
    const s = await addSlot({ claimed: at('2026-06-01T10:00:00Z') })
    let failed = false
    const wrapped = wrapD1(db, async kind => {
      if (kind === 'batch' && !failed) {
        failed = true
        throw new Error('the batch failed once')
      }
    })
    await expect(deliver(s, result(), at('2026-06-01T10:03:00Z'), {}, SHOPIFY, wrapped.db)).rejects.toThrow('the batch failed once')
    expect(await rows()).toEqual([])
    await deliver(s, result(), at('2026-06-01T10:04:00Z'), {}, SHOPIFY, wrapped.db)
    expect((await rows()).map(r => r.slot_key)).toEqual([s.key])
  })
})

describe('only the newest valid run (failure 3)', () => {
  it('an overtaken run stores nothing, and Today serves the newer run\'s picks', async () => {
    const morning = await addSlot({ claimed: at('2026-06-01T10:00:00Z') })
    const manual = await addSlot({ claimed: at('2026-06-01T14:00:00Z'), kind: 'manual' })
    await deliver(manual, result({ leads: [lead('order-value')] }), at('2026-06-01T14:02:00Z'))
    await deliver(morning, result(), at('2026-06-01T14:05:00Z'))
    expect((await rows()).map(r => r.slot_key)).toEqual([manual.key])
    expect(middle(await served())).toBe('lead:order-value')
  })

  it('each valid run stores its own; Today serves the newest one\'s', async () => {
    const morning = await addSlot({ claimed: at('2026-06-01T10:00:00Z') })
    const manual = await addSlot({ claimed: at('2026-06-01T14:00:00Z'), kind: 'manual' })
    await deliver(morning, result(), at('2026-06-01T10:03:00Z'))
    await deliver(manual, result({ leads: [lead('order-value')] }), at('2026-06-01T14:02:00Z'))
    expect((await rows()).map(r => r.slot_key).sort()).toEqual([manual.key, morning.key].sort())
    expect(middle(await served())).toBe('lead:order-value')
  })

  // A run that finds no store deletes the stored picks instead (under "stable all day").
  it("a failed turn or an invalid result stores nothing; Today keeps serving the last valid run's picks", async () => {
    const morning = await addSlot({ claimed: at('2026-06-01T10:00:00Z') })
    await deliver(morning, result(), at('2026-06-01T10:03:00Z'))
    const before = await served()
    for (const [what, structured, e, hub] of [
      ['failed', result(), { outcome: 'failed', failure: 'model_error' }, SHOPIFY],
      ['invalid', { coverage: 'complete', gaps: [], items: 'none', leads: LEADS }, {}, SHOPIFY],
    ] as const) {
      const later = await addSlot({ claimed: at('2026-06-01T14:00:00Z') + n, kind: 'manual' })
      await deliver(later, structured, at('2026-06-01T14:02:00Z') + n, e as Partial<TurnEndPayload>, hub)
      expect((await rows()).map(r => r.slot_key), what).toEqual([morning.key])
    }
    expect(await served()).toEqual(before)
  })
})

describe('leads only from what was read (failure 4)', () => {
  it('a complete claim from a turn with no store call stores picks without its leads', async () => {
    const s = await addSlot({ claimed: at('2026-06-01T10:00:00Z'), storeCall: false })
    await deliver(s, result({ items: [] }), at('2026-06-01T10:03:00Z'))
    const [row] = await rows()
    expect(JSON.parse(row!.leads_json)).toEqual([])
    expect(PicksSchema.parse(JSON.parse(row!.picks_json)).sets.flat().some(c => c.id.startsWith('lead:'))).toBe(false)
  })

  const storedLeads = async () => (JSON.parse((await rows())[0]!.leads_json) as { kind: string }[]).map(l => l.kind)
  const pickedLeads = async () => (await served())!.sets.flat().filter(c => c.id.startsWith('lead:')).map(c => c.id.slice(5)).sort()

  it("orders unread: every lead kind reads orders (the sales change, order value and repeat customers among them), so none is stored or picked", async () => {
    const s = await addSlot({ claimed: at('2026-06-01T10:00:00Z') })
    const all = ['sales-change', 'order-value', 'repeat-customers', 'orders-waiting', 'late-deliveries', 'sell-out-soon', 'slow-stock', 'refunds-rising'].map(k => lead(k))
    await deliver(s, result({ coverage: 'incomplete', gaps: ['orders'], items: [], leads: all }), at('2026-06-01T10:03:00Z'))
    // Every lead kind reads orders, so none is left.
    expect(await storedLeads()).toEqual([])
    expect(await pickedLeads()).toEqual([])
  })

  it('refunds unread: the refunds lead goes; the sales change, order value and repeat customers stay', async () => {
    const s = await addSlot({ claimed: at('2026-06-01T10:00:00Z') })
    await deliver(s, result({ coverage: 'incomplete', gaps: ['refunds'], items: [], leads: ['refunds-rising', 'order-value', 'repeat-customers', 'slow-stock'].map(k => lead(k)) }), at('2026-06-01T10:03:00Z'))
    expect(await storedLeads()).toEqual(['order-value', 'repeat-customers', 'slow-stock'])
    // Refund spikes (Money) may still have a carried card on Today, so the Money lead waits too.
    expect(await pickedLeads()).toEqual(['repeat-customers', 'slow-stock'])
  })

  it('a full outage keeps no lead, repeat customers included', async () => {
    const s = await addSlot({ claimed: at('2026-06-01T10:00:00Z') })
    await deliver(s, result({ coverage: 'incomplete', gaps: ['orders', 'products', 'inventory', 'refunds', 'returns'], items: [], leads: [lead('repeat-customers'), lead('sales-change')] }), at('2026-06-01T10:03:00Z'))
    expect(await storedLeads()).toEqual([])
    expect(await pickedLeads()).toEqual([])
  })

  it('no store call clears the leads whatever the claimed coverage (an incomplete claim with no gap on them too)', async () => {
    const s = await addSlot({ claimed: at('2026-06-01T10:00:00Z'), storeCall: false })
    await deliver(s, result({ coverage: 'incomplete', gaps: ['returns'], items: [], leads: [lead('repeat-customers')] }), at('2026-06-01T10:03:00Z'))
    expect(await storedLeads()).toEqual([])
    expect((await db.prepare('SELECT failure, result_text FROM routine_slots WHERE slot_key = ?').bind(s.key).first())).toMatchObject({ failure: 'incomplete' })
  })
})

describe('stable all day (failure 5)', () => {
  it('the same picks at every refresh of the day, and after a re-delivery', async () => {
    const s = await addSlot({ claimed: at('2026-06-01T10:00:00Z') })
    await deliver(s, result(), at('2026-06-01T10:03:00Z'))
    const first = await served(at('2026-06-01T10:04:00Z'))
    for (const t of ['2026-06-01T11:00:00Z', '2026-06-01T15:00:00Z', '2026-06-01T23:59:00Z']) expect(await served(at(t)), t).toEqual(first)
    await deliver(s, result({ leads: [] }), at('2026-06-01T16:00:00Z'))
    expect(await served(at('2026-06-01T16:01:00Z'))).toEqual(first)
  })

  it('no shown run: null; a run that stored none (before 0912): null', async () => {
    expect(await served()).toBeNull()
    const s = await addSlot({ claimed: at('2026-06-01T10:00:00Z') })
    await deliver(s, result(), at('2026-06-01T10:03:00Z'))
    await db.prepare('DELETE FROM today_picks').run()
    expect(await served()).toBeNull()
  })

  it("today's check found no store: the picks of the shop it read are deleted, and none are served while its card stands", async () => {
    await deliver(await addSlot({ claimed: at('2026-06-01T10:00:00Z') }), result(), at('2026-06-01T10:03:00Z'))
    expect(await rows()).toHaveLength(1)
    await deliver(await addSlot({ claimed: at('2026-06-01T12:00:00Z'), kind: 'manual' }), result(), at('2026-06-01T12:01:00Z'), {}, hubWith([]))
    expect(await rows()).toEqual([])
    expect(await served()).toBeNull()
  })

  it('a not-connected card beside a stored row (one written before the delete) still serves no picks', async () => {
    await deliver(await addSlot({ claimed: at('2026-06-01T10:00:00Z') }), result(), at('2026-06-01T10:03:00Z'))
    const gone = await addSlot({ claimed: at('2026-06-01T12:00:00Z'), kind: 'manual' })
    await db.prepare("UPDATE routine_slots SET state = 'ended', failure = 'not_connected', result_text = 'Shopify isn''t connected', ended_at_ms = ? WHERE slot_key = ?").bind(at('2026-06-01T12:01:00Z'), gone.key).run()
    expect(await rows()).toHaveLength(1)
    expect(await served()).toBeNull()
  })

  it("a stored row that doesn't parse throws", async () => {
    const s = await addSlot({ claimed: at('2026-06-01T10:00:00Z') })
    await deliver(s, result(), at('2026-06-01T10:03:00Z'))
    await db.prepare("UPDATE today_picks SET picks_json = '{\"sets\":[]}'").run()
    await expect(todayStore({ db }).read(NOW)).rejects.toThrow()
  })
})

function middle(p: Picks | null): string {
  const q = p!.sets[0]!.filter(c => c.kind !== 'routine')
  return q[Math.floor(q.length / 2)]!.id
}

describe('a tool no table names (failure 6)', () => {
  const saved = (slug: string, name: string, about: string, over: { removed?: string; leftOut?: number } = {}) => db.prepare(
    `INSERT INTO tool_connections (account_id, slug, name, about, transport, path, connector, state, trusted, admin_may_sign_in, paused, generation, policy_rev, synced_at_ms, req_id, tools_left_out, removed, removed_at_ms)
     VALUES (?, ?, ?, ?, 'https', 'none', NULL, 'live', 0, 0, 0, 1, 1, 1, 'req_picks', ?, ?, ?)`,
  ).bind(`mcp:${slug}`, slug, name, about, over.leftOut ?? 0, over.removed ?? null, over.removed === undefined ? null : 1)

  it('asks one plain question in its saved name and about line, keyed as New Task reads it; one with no saved row, removed or left out gets none', async () => {
    await db.batch([
      saved('custom', 'Kestrel  Desk\n', '  Our support desk,\tby region. '), saved('docs', 'Team docs', ''),
      saved('gone', 'Gone desk', 'x', { removed: 'removed' }), saved('hidden', 'Hidden desk', 'x', { leftOut: 1 }),
    ])
    try {
      const s = await addSlot({ claimed: at('2026-06-01T10:00:00Z') })
      const listed = [connection('custom', 'https://mcp.example.com/mcp'), connection('docs', 'https://mcp.notion.com/mcp'), connection('gone', null), connection('hidden', null), connection('nosaved', null)]
      await deliver(s, result({ items: [], leads: [] }), at('2026-06-01T10:03:00Z'), {}, SHOPIFY, db, listing(listed))
      const cards = (await served())!.sets.flat()
      expect(cards.filter(c => c.tool !== 'shopify' && c.tool !== null).map(c => [c.id, c.tool, c.tag, c.question, c.fact]).sort()).toEqual([
        ['starter:mcp:custom', 'mcp:custom', 'Kestrel Desk', "What's new in Kestrel Desk this week that I should know about?", 'Our support desk, by region.'],
        ['starter:notion', 'notion', 'Team docs', "What's new in Team docs this week that I should know about?", 'Reads Team docs.'],
      ])
    } finally {
      await db.prepare("DELETE FROM tool_connections WHERE req_id = 'req_picks'").run()
    }
  })
})

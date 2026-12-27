// The store check across every connected tool, end to end over the migrated test D1: the real `routineEnd` and the
// real Today store, with the hub's lists faked. Ways it can fail, written first:
//  1. a brand with Stripe but no store gets `not_connected` and an empty Today, or one with nothing readable runs;
//  2. the store's figures outlive the store, or are read again after it went; another tool's picks are wiped with them;
//  3. a skipped tool's reason comes from the model (or is missing) instead of the hub's word and the turn's calls;
//  4. a complete run that couldn't read a tool clears that tool's earlier card, or keeps a card a tool it read resolved;
//  5. a stopped run's step and what it read before are lost, or a card can't open the run that found it;
//  6. the sales change's percent is the model's, not the stored figures' (so it disagrees with the Sales figure), or the
//     day's first check never gets one because it ends before the day's figures are read;
//  7. the running check lists only the store's sources while other tools are connected;
//  8. a run that finds more kinds than Today shows ends as a failure (the routine-failed line, bell and alert, an amber
//     line on Today), drops a red card for an amber one, or clears the earlier card of a kind it cut though it holds.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ToolInfo } from '../../hub/index/contract.ts'
import { ITEMS_MAX, KIND_KEYS, PROBLEM_KINDS, TodayAnswerSchema } from '../../shared/contract/today.ts'
import type { ProblemKey } from '../../shared/contract/today.ts'
import { STRUCTURED_OUTPUT_MAX_BYTES } from '../../shared/protocol/index.ts'
import type { TurnEndPayload } from '../do/brand-agent/ports.ts'
import { FakeScheduler } from '../routines/test-kit.ts'
import { DAY, STORE_READS, STORE_TOOLS, addSlot as kitSlot, deliverEnd, hubTool, hubWith } from './test-kit.ts'
import { todayStore } from './store.ts'
import { addDays } from './figures.ts'
import { todayFigures } from './figures-task.ts'

const db = env.DB
const at = (iso: string) => Date.parse(iso)
const NOW = at('2026-06-01T15:00:00Z') // 11:00 on June 1 in New York (the default zone)

const DISPUTES = hubTool('payments_list_disputes', 'mcp:payments')
const FLOWS = hubTool('email_get_flows', 'mcp:email')
type Hub = { listTools: () => Promise<unknown> }

/** A connection as the hub lists it: everyone's, live, at this address, with one read tool offered. */
const connection = (slug: string, mcp: string, over: Record<string, unknown> = {}) => ({
  accountId: `mcp:${slug}`, slug, generation: 1, policyRev: 1, transport: 'https', path: 'signin', connector: null, trusted: false, paused: false, state: 'live', list: null,
  tools: [{ name: 'list_things', hubName: `${slug}_list_things`, defHash: 'a'.repeat(64), mode: 'read', hidden: null }], owner: null, destinations: { mcp }, ...over,
})
const STRIPE = connection('payments', 'https://mcp.stripe.com/')
const KLAVIYO = connection('email', 'https://mcp.klaviyo.com/mcp')
type Connections = { listConnections: () => Promise<unknown>; listAccounts: () => Promise<unknown> }
const listing = (entries: unknown[], accounts: unknown[] = []): Connections => ({
  listConnections: async () => ({ ok: true, value: entries }),
  listAccounts: async () => ({ ok: true, value: accounts }),
})
const shopifyAccount = (configured: boolean, paused: boolean) => ({
  accountId: 'shopify:store', connector: 'shopify', configured,
  status: { accountId: 'shopify:store', state: 'active' as const, kid: null, expiresAt: null, scopes: [], lastError: null, paused, kind: 'client_credentials' as const, connectedBy: null, connectedAt: null, revokeFailedAt: null, needsReconnect: false },
})

const item = (key: string, area: string, sev = '#b97a14') => ({
  key, sev, area, title: `Title of ${key}`, sub: 'sub', cost: null, costNote: '', next: 'Do the next thing', found: [['Count', '4']], sources: [{ n: '#1042', text: 'x' }], since: null,
})
const LATE = item('late-orders', 'Orders')
const DISPUTE = item('dispute-deadline', 'Money')
const result = (items: unknown[], over: Record<string, unknown> = {}) => ({ coverage: 'complete', gaps: [], items, leads: [], ...over })

/** A Run now of the check, with the hub calls its turn made and the tools it was made to leave out. */
const addSlot = (claimed: number, calls: string[], toolsOff: readonly string[] = [], localDate = DAY) => kitSlot({ claimed, kind: 'manual', calls, toolsOff, localDate })

const scheduler = new FakeScheduler()
const deliver = (s: { key: string; turnId: string; runId: string }, structured: unknown, nowMs: number, hub: Hub, connections: Connections, end: Partial<TurnEndPayload> = {}) =>
  deliverEnd(s, structured, nowMs, { hub, connections, end, scheduler })
const read = async (store = todayStore({ db }), nowMs = NOW) => TodayAnswerSchema.parse(await store.read(nowMs))
const slotRow = (key: string) => db.prepare('SELECT failure, result_text, failed_step, read_areas_json, skipped_tools_json FROM routine_slots WHERE slot_key = ?').bind(key).first()
const reportText = (key: string) => db.prepare('SELECT report_text FROM routine_slots WHERE slot_key = ?').bind(key).first<string>('report_text')
const count = async (table: string) => (await db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<number>('n'))!
const figuresTasks = () => scheduler.scheduled.filter(t => t.kind === 'today-figures')
/** The day's figures as the figures task stores them: this week's and last week's sales. */
const storeSales = (total: number, previous: number) => db.prepare('INSERT OR REPLACE INTO today_summaries (local_date, as_of_ms, summary_json) VALUES (?, ?, ?)').bind(DAY, at('2026-06-01T09:00:00Z'), JSON.stringify({
  tool: 'shopify', asOf: { iso: '2026-06-01T09:00:00.000Z', ms: at('2026-06-01T09:00:00Z') }, sales: { total: { minor: total, currency: 'USD' }, previous: { minor: previous, currency: 'USD' } }, waiting: null, refunds: null,
})).run()

beforeEach(async () => {
  scheduler.scheduled.length = 0
  await db.batch(['today_fixes', 'today_picks', 'today_aside', 'today_items', 'tool_calls', 'routine_slots', 'activity_lines', 'notice_reads', 'notices', 'today_summaries', 'today_figure_days'].map(t => db.prepare(`DELETE FROM ${t}`)))
})

describe('a brand with other tools and no store (failures 1 and 2)', () => {
  it("runs on Stripe alone: keeps Stripe's card, drops the store's, clears the store's figures and reads none, and stores its picks", async () => {
    await storeSales(11240, 10000)
    await db.prepare("INSERT INTO today_figure_days (local_date, tz, currency, sales_minor, sales_orders, read_at_ms) VALUES ('2026-05-30', 'America/New_York', 'USD', 1000, 1, 0)").run()
    const s = await addSlot(at('2026-06-01T12:00:00Z'), ['payments_list_disputes'])
    await deliver(s, result([LATE, DISPUTE]), at('2026-06-01T12:03:00Z'), hubWith([DISPUTES]), listing([STRIPE]))
    expect(await slotRow(s.key)).toMatchObject({ failure: null, result_text: 'found 1 thing; checked Stripe (fixed: 1 unread)', skipped_tools_json: '[]' })
    const today = await read()
    expect(today.items.map(p => p.title)).toEqual(['Title of dispute-deadline'])
    expect(today.receipt!.map(r => r.key)).toEqual(['dispute-deadline', 'payout-failed', 'payment-decline-spike', 'fraud-warning'])
    expect(today.summary).toBeNull()
    expect([await count('today_summaries'), await count('today_figure_days'), await count('today_picks')]).toEqual([0, 0, 1])
    expect(today.picks?.sets.flat().some(c => c.tool === 'stripe')).toBe(true)
    expect(figuresTasks()).toEqual([])
  })

  it('with nothing readable (a paused Stripe, a personal Klaviyo) it is not connected, as before', async () => {
    const s = await addSlot(at('2026-06-01T12:00:00Z'), [])
    await deliver(s, result([DISPUTE]), at('2026-06-01T12:03:00Z'), hubWith([]), listing([{ ...STRIPE, paused: true }, { ...KLAVIYO, owner: 'm_someone' }]))
    expect(await slotRow(s.key)).toMatchObject({
      failure: 'incomplete', result_text: "found 0 things; couldn't read Stripe disputes, Stripe payouts, Stripe charges, Stripe fraud; checked Stripe",
      skipped_tools_json: '[{"tool":"stripe","reason":"paused"}]',
    })
    // Its report names the tool and the hub's reason, and no card the model claimed.
    expect(await reportText(s.key)).toBe("Nothing I read needs you today.\n\nI couldn't read:\n- Stripe: paused in Tools\n\nCards an earlier check found there stay on Today.")
    expect(await count('today_items')).toBe(0)
  })

  it("with only an expired Stripe login it names Stripe's sign-in, never Shopify isn't connected", async () => {
    const s = await addSlot(at('2026-06-01T12:00:00Z'), [])
    await deliver(s, result([]), at('2026-06-01T12:03:00Z'), hubWith([]), listing([{ ...STRIPE, state: 'sign_in_again' }]))
    expect(await slotRow(s.key)).toMatchObject({
      failure: 'incomplete', result_text: "found 0 things; couldn't read Stripe disputes, Stripe payouts, Stripe charges, Stripe fraud; checked Stripe",
      skipped_tools_json: '[{"tool":"stripe","reason":"login_expired"}]',
    })
    const today = await read()
    expect(today.skippedTools).toEqual([{
      tool: 'stripe', name: 'Stripe', reason: 'login_expired', areaNote: 'Needs someone to sign in again', at: { iso: '2026-06-01T12:03:00.000Z', ms: at('2026-06-01T12:03:00Z') },
    }])
    expect(today.items.map(p => p.title)).toEqual(["The 8:03 AM check couldn't read everything: Stripe disputes, Stripe payouts, Stripe charges, Stripe fraud"])
  })

  it('with no store and only Slack or a custom connection (no check kinds), it is not connected', async () => {
    const slack = connection('chat', 'https://mcp.slack.com/mcp')
    const custom = connection('notes', 'https://mcp.notion.com/mcp')
    const s = await addSlot(at('2026-06-01T12:00:00Z'), ['notes_list_things'])
    await deliver(s, result([]), at('2026-06-01T12:03:00Z'), hubWith([hubTool('notes_list_things', 'mcp:notes')]), listing([slack, custom]))
    expect(await slotRow(s.key)).toMatchObject({ failure: 'not_connected', result_text: "Shopify isn't connected", skipped_tools_json: null })
    expect(await reportText(s.key)).toBe("Shopify isn't connected, so there was nothing to check.")
    expect(await count('today_items')).toBe(0)
  })

  it('a turn that called nothing is held to every unit of the tools it could have read, not the store', async () => {
    const s = await addSlot(at('2026-06-01T12:00:00Z'), [])
    await deliver(s, result([]), at('2026-06-01T12:03:00Z'), hubWith([DISPUTES]), listing([STRIPE]))
    expect(await slotRow(s.key)).toMatchObject({
      failure: 'incomplete', result_text: "found 0 things; couldn't read Stripe disputes, Stripe payouts, Stripe charges, Stripe fraud; checked Stripe",
    })
  })
})

describe('skipped tools come from the hub and the turn (failure 3)', () => {
  it("names each tool it couldn't read with the hub's reason, in table order, stored on the slot and served by Today", async () => {
    const conns = listing([
      connection('payments', 'https://mcp.stripe.com/', { state: 'sign_in_again' }),
      connection('email', 'https://mcp.klaviyo.com/mcp', { paused: true, state: 'needs_key' }),
      connection('helpdesk', 'https://mcp.gorgias.com/mcp', { state: 'unavailable' }),
      connection('ship', 'https://api.shipbob.com/developer-api/mcp'),
      connection('waiting', 'https://mcp.triplewhale.com/v1/mcp', { state: 'waiting_signin' }),
    ])
    const s = await addSlot(at('2026-06-01T12:00:00Z'), [...STORE_READS])
    // The model claims it read everything: its word isn't taken for any of them.
    await deliver(s, result([LATE]), at('2026-06-01T12:03:00Z'), hubWith([...STORE_TOOLS]), conns)
    expect(JSON.parse((await slotRow(s.key))!.skipped_tools_json as string)).toEqual([
      { tool: 'stripe', reason: 'login_expired' }, { tool: 'klaviyo', reason: 'paused' }, { tool: 'gorgias', reason: 'unavailable' }, { tool: 'shipbob', reason: 'not_read' },
    ])
    const today = await read()
    const end = { iso: '2026-06-01T12:03:00.000Z', ms: at('2026-06-01T12:03:00Z') }
    expect(today.skippedTools).toEqual([
      { tool: 'stripe', name: 'Stripe', reason: 'login_expired', areaNote: 'Needs someone to sign in again', at: end },
      { tool: 'klaviyo', name: 'Klaviyo', reason: 'paused', areaNote: 'Paused in Tools', at: end },
      { tool: 'gorgias', name: 'Gorgias', reason: 'unavailable', areaNote: "Wasn't answering", at: end },
      { tool: 'shipbob', name: 'ShipBob', reason: 'not_read', areaNote: "Couldn't read ShipBob shipments", at: end },
    ])
    expect(today.skippedTool).toBe('stripe')
    // The run's report: the card it stored, then each skipped tool once, by name, with the hub's reason where it gave one.
    expect(await reportText(s.key)).toBe([
      'I checked Shopify and found 1 thing for Today.', '', '- **Title of late-orders**', '  sub', '  Next: Do the next thing', '',
      "I couldn't read:", '- Stripe: needs someone to sign in again', '- Klaviyo: paused in Tools', "- Gorgias: wasn't answering", '- ShipBob', '',
      'Cards an earlier check found there stay on Today.',
    ].join('\n'))
    // The run's own receipt is the store's and ShipBob's, the one readable tool it left unread: it checked nothing else.
    expect(today.receipt!.map(r => r.key)).toHaveLength(10)
  })

  it('a tool read in full is not skipped; one whose every unit was a gap is, though it was called', async () => {
    const s = await addSlot(at('2026-06-01T12:00:00Z'), [...STORE_READS, 'payments_list_disputes', 'email_get_flows'])
    await deliver(s, result([], { coverage: 'incomplete', gaps: ['klaviyo:flows', 'klaviyo:campaigns'] }), at('2026-06-01T12:03:00Z'), hubWith([...STORE_TOOLS, DISPUTES, FLOWS]), listing([STRIPE, KLAVIYO]))
    expect(JSON.parse((await slotRow(s.key))!.skipped_tools_json as string)).toEqual([{ tool: 'klaviyo', reason: 'not_read' }])
    // A tool whose every unit was a gap is named once, by its tool, never unit by unit and never as checked.
    expect(await reportText(s.key)).toBe("I checked Shopify and Stripe. Nothing I read needs you today.\n\nI couldn't read:\n- Klaviyo\n\nCards an earlier check found there stay on Today.")
  })

  it("a gap only a lead reads (Slack's messages) leaves the run complete, drops that lead and is still named in the report", async () => {
    const slack = connection('chat', 'https://mcp.slack.com/mcp')
    const s = await addSlot(at('2026-06-01T12:00:00Z'), [...STORE_READS, 'chat_list_things'])
    const unanswered = { kind: 'team-unanswered', tool: 'slack', fact: 'Two questions in #ops', value: null }
    await deliver(s, result([LATE], { coverage: 'incomplete', gaps: ['slack:messages'], leads: [unanswered] }), at('2026-06-01T12:03:00Z'), hubWith([...STORE_TOOLS, hubTool('chat_list_things', 'mcp:chat')]), listing([slack]))
    const row = await slotRow(s.key)
    expect(row).toMatchObject({ failure: null, result_text: 'found 1 thing; checked Shopify, Slack' })
    expect(await reportText(s.key)).toBe([
      'I checked Shopify and Slack and found 1 thing for Today.', '', '- **Title of late-orders**', '  sub', '  Next: Do the next thing', '',
      "I couldn't read:", '- Slack messages', '', 'Cards an earlier check found there stay on Today.',
    ].join('\n'))
    // The Slack lead read from what it couldn't read is no lead; the run is no failure, so no admin is told it failed.
    expect(JSON.parse((await db.prepare('SELECT leads_json FROM today_picks').first<string>('leads_json'))!)).toEqual([])
    expect(await db.prepare('SELECT template FROM activity_lines').all()).toMatchObject({ results: [{ template: 'morning_check_ran' }] })
  })

  it('a turn that read nothing stays incomplete even when its only named gap is one a lead reads', async () => {
    const slack = connection('chat', 'https://mcp.slack.com/mcp')
    const s = await addSlot(at('2026-06-01T12:00:00Z'), [])
    await deliver(s, result([], { coverage: 'incomplete', gaps: ['slack:messages'] }), at('2026-06-01T12:03:00Z'), hubWith([...STORE_TOOLS, hubTool('chat_list_things', 'mcp:chat')]), listing([slack]))
    expect(await slotRow(s.key)).toMatchObject({ failure: 'incomplete', result_text: "found 0 things; couldn't read orders, products, inventory, refunds, returns" })
  })
})

describe("the size of the turn's result", () => {
  it('is logged as bytes against the cap, with none of its content, for a result that parses and one that does not', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      const lines = () => log.mock.calls.map(c => c[0] as Record<string, unknown> | undefined).filter(l => l?.event === 'store_check_output')
      const line = (o: unknown) => ({ event: 'store_check_output', jsonBytes: new TextEncoder().encode(JSON.stringify(o)).length, maxBytes: STRUCTURED_OUTPUT_MAX_BYTES })
      const ok = result([{ ...LATE, title: 'Café órders läte' }])
      const s = await addSlot(at('2026-06-01T12:00:00Z'), [...STORE_READS])
      await deliver(s, ok, at('2026-06-01T12:03:00Z'), hubWith([...STORE_TOOLS]), listing([]))
      expect(lines()).toEqual([line(ok)])
      const bad = { coverage: 'complete', items: 'not a list' }
      const t = await addSlot(at('2026-06-01T13:00:00Z'), [...STORE_READS])
      await deliver(t, bad, at('2026-06-01T13:03:00Z'), hubWith([...STORE_TOOLS]), listing([]))
      expect(lines()).toEqual([line(ok), line(bad)])
    } finally {
      log.mockRestore()
    }
  })
})

describe("an overtaken run's report", () => {
  it("lists what the run found and says Today shows the newer check's cards", async () => {
    const morning = await addSlot(at('2026-06-01T10:00:00Z'), [...STORE_READS])
    // The morning's scheduled check, still going when a Run now starts (one Run now may be open at a time).
    await db.prepare("UPDATE routine_slots SET kind = 'scheduled', local_time = '06:00' WHERE slot_key = ?").bind(morning.key).run()
    const later = await addSlot(at('2026-06-01T12:00:00Z'), [...STORE_READS])
    await deliver(later, result([]), at('2026-06-01T12:03:00Z'), hubWith([...STORE_TOOLS]), listing([]))
    await deliver(morning, result([LATE]), at('2026-06-01T12:04:00Z'), hubWith([...STORE_TOOLS]), listing([]))
    expect(await count('today_items')).toBe(0)
    expect(await reportText(later.key)).toBe('I checked Shopify. Nothing needs you today.')
    expect(await reportText(morning.key)).toBe([
      'I checked Shopify and found 1 thing.', '', '- **Title of late-orders**', '  sub', '  Next: Do the next thing', '',
      "A newer check finished before this one, so Today shows that check's cards.",
    ].join('\n'))
  })

  it('names every tool the run read, their cards and the tools switched off, though Today keeps the newer check', async () => {
    const morning = await addSlot(at('2026-06-01T10:00:00Z'), [...STORE_READS, 'payments_list_disputes'], ['klaviyo'])
    await db.prepare("UPDATE routine_slots SET kind = 'scheduled', local_time = '06:00' WHERE slot_key = ?").bind(morning.key).run()
    const later = await addSlot(at('2026-06-01T12:00:00Z'), [...STORE_READS])
    const hub = hubWith([...STORE_TOOLS, DISPUTES, FLOWS])
    const connections = listing([STRIPE, KLAVIYO])
    await deliver(later, result([]), at('2026-06-01T12:03:00Z'), hub, connections)
    const shown = async () => { const t = await read(); return [t.items, t.receipt, t.skippedTools, t.offTools, t.picks] }
    const before = await shown()
    await deliver(morning, result([DISPUTE]), at('2026-06-01T12:04:00Z'), hub, connections)
    expect(await reportText(morning.key)).toBe([
      'I checked Shopify and Stripe and found 1 thing.', '', '- **Title of dispute-deadline**', '  sub', '  Next: Do the next thing', '',
      'Klaviyo is switched off for this check.', '',
      "A newer check finished before this one, so Today shows that check's cards.",
    ].join('\n'))
    // The overtaken run stores no card and no account of its read: Today is the newer check's, as it was.
    expect(await count('today_items')).toBe(0)
    expect(await slotRow(morning.key)).toMatchObject({ failed_step: null, read_areas_json: null, skipped_tools_json: null })
    expect(await shown()).toEqual(before)
  })
})

describe('cards carried by (tool, area) (failure 4)', () => {
  it("a complete run that couldn't read Stripe keeps Stripe's earlier card; the store's card it didn't find again goes", async () => {
    const first = await addSlot(at('2026-06-01T12:00:00Z'), [...STORE_READS, 'payments_list_disputes'])
    await deliver(first, result([LATE, DISPUTE]), at('2026-06-01T12:03:00Z'), hubWith([...STORE_TOOLS, DISPUTES]), listing([STRIPE]))
    const second = await addSlot(at('2026-06-01T13:00:00Z'), [...STORE_READS])
    await deliver(second, result([]), at('2026-06-01T13:03:00Z'), hubWith([...STORE_TOOLS]), listing([{ ...STRIPE, state: 'sign_in_again' }]))
    expect(await slotRow(second.key)).toMatchObject({ failure: null })
    const today = await read()
    expect(today.items.map(p => p.title)).toEqual(['Title of dispute-deadline'])
    expect(today.skippedTools?.map(t => [t.tool, t.reason])).toEqual([['stripe', 'login_expired']])
  })

  describe("the next day's first check", () => {
    const NEXT = '2026-06-02'
    const EXPIRED = { ...STRIPE, state: 'sign_in_again' }
    const STAY = 'Cards an earlier check found there stay on Today.'
    const yesterday = async () => {
      const first = await addSlot(at('2026-06-01T12:00:00Z'), [...STORE_READS, 'payments_list_disputes'])
      await deliver(first, result([LATE, DISPUTE]), at('2026-06-01T12:03:00Z'), hubWith([...STORE_TOOLS, DISPUTES]), listing([STRIPE]))
    }
    const check = async (time: string, calls: string[], items: unknown[], stripe: Record<string, unknown>, hub = hubWith([...STORE_TOOLS]), date = NEXT) => {
      const s = await addSlot(at(`${date}T${time}:00Z`), calls, [], date)
      await deliver(s, result(items), at(`${date}T${time}:00Z`) + 180_000, hub, listing([stripe]))
      return { ...s, today: await read(undefined, at(`${date}T${time}:00Z`) + 600_000), report: await reportText(s.key) }
    }
    const titles = (t: Awaited<ReturnType<typeof read>>) => t.items.filter(p => !p.id.startsWith('p_check_')).map(p => p.title)

    it("keeps yesterday's Stripe card while it can't read Stripe, unmarked, until a check reads it; the store's card goes", async () => {
      await yesterday()
      const one = await check('12:00', [...STORE_READS], [], EXPIRED)
      expect(titles(one.today)).toEqual(['Title of dispute-deadline'])
      expect(one.report).toContain(STAY)
      // Found the day before: no later find of today's, and its time stays its own.
      expect([one.today.newAt, one.today.items[0]!.draftedAt.ms]).toEqual([{}, at('2026-06-01T12:03:00Z')])
      // Its words are the earlier check's, so the card says how old they are.
      expect(one.today.items[0]!.sub).toBe('Still open from Mon, Jun 1, not checked again. sub')
      const two = await check('17:00', [...STORE_READS], [], EXPIRED)
      expect([titles(two.today), two.today.newAt]).toEqual([['Title of dispute-deadline'], {}])
      // A day later still; once a check reads Stripe the problem is found afresh, as one card, or goes.
      const three = await check('12:00', [...STORE_READS], [], EXPIRED, undefined, '2026-06-03')
      expect(titles(three.today)).toEqual(['Title of dispute-deadline'])
      const four = await check('17:00', [...STORE_READS, 'payments_list_disputes'], [DISPUTE], STRIPE, hubWith([...STORE_TOOLS, DISPUTES]), '2026-06-03')
      expect(four.today.items.map(p => [p.title, p.sub])).toEqual([['Title of dispute-deadline', 'sub']])
      const five = await check('22:00', [...STORE_READS, 'payments_list_disputes'], [], STRIPE, hubWith([...STORE_TOOLS, DISPUTES]), '2026-06-03')
      expect(titles(five.today)).toEqual([])
    })

    it.each([
      ['a weekend with no check', '2026-06-04', async () => {}],
      ['a day whose only check failed', '2026-06-03', async () => {
        const s = await addSlot(at('2026-06-02T12:00:00Z'), [], [], NEXT)
        await deliver(s, null, at('2026-06-02T12:03:00Z'), hubWith([...STORE_TOOLS]), listing([EXPIRED]), { outcome: 'failed', failure: 'session_crashed' })
      }],
    ])('keeps it across %s, but not past a week', async (_, next, between) => {
      await yesterday()
      await between()
      const { today } = await check('12:00', [...STORE_READS], [], EXPIRED, undefined, next)
      expect(today.items.map(p => [p.title, p.sub])).toEqual([['Title of dispute-deadline', 'Still open from Mon, Jun 1, not checked again. sub']])
      expect(titles((await check('12:00', [...STORE_READS], [], EXPIRED, undefined, '2026-06-12')).today)).toEqual([])
    })

    it('shows one card of a kind it found itself though part of it went unread', async () => {
      await yesterday()
      const s = await addSlot(at(`${NEXT}T12:00:00Z`), [...STORE_READS, 'payments_list_disputes'], [], NEXT)
      await deliver(s, result([DISPUTE], { coverage: 'incomplete', gaps: ['stripe:disputes'] }), at(`${NEXT}T12:03:00Z`), hubWith([...STORE_TOOLS, DISPUTES]), listing([STRIPE]))
      const today = await read(undefined, at(`${NEXT}T13:00:00Z`))
      expect(titles(today)).toEqual(['Title of dispute-deadline'])
      expect(today.items.find(p => p.title === 'Title of dispute-deadline')!.draftedAt.ms).toBe(at(`${NEXT}T12:03:00Z`))
    })

    it('keeps it with nothing else to read too, but not one whose fix closed since it was found', async () => {
      await yesterday()
      const { today } = await check('12:00', [], [], EXPIRED, hubWith([]))
      expect(titles(today)).toEqual(['Title of dispute-deadline'])
      await db.prepare("INSERT OR IGNORE INTO members (id, kind, role, status, name, created_at_ms) VALUES ('m_multi', 'person', 'member', 'active', 'Mo', 1)").run()
      await db.prepare("INSERT INTO today_fixes (id, kind, item_id, chat_id, started_by, started_at_ms, closed_at_ms, outcome, line) SELECT 'fx_multi', key, id, 'c_multi', 'm_multi', 1, ?, 'done', '1 change done.' FROM today_items WHERE key = 'dispute-deadline'").bind(at(`${NEXT}T13:00:00Z`)).run()
      expect(titles((await check('12:00', [...STORE_READS], [], EXPIRED, undefined, '2026-06-03')).today)).toEqual([])
    })
  })

  it('a run that read Stripe again and found nothing clears its card', async () => {
    const first = await addSlot(at('2026-06-01T12:00:00Z'), [...STORE_READS, 'payments_list_disputes'])
    await deliver(first, result([DISPUTE]), at('2026-06-01T12:03:00Z'), hubWith([...STORE_TOOLS, DISPUTES]), listing([STRIPE]))
    const second = await addSlot(at('2026-06-01T13:00:00Z'), [...STORE_READS, 'payments_list_disputes'])
    await deliver(second, result([]), at('2026-06-01T13:03:00Z'), hubWith([...STORE_TOOLS, DISPUTES]), listing([STRIPE]))
    expect((await read()).items).toEqual([])
  })

  it('when Shopify is paused while Stripe is readable, Shopify keeps its open cards and figures and is reported paused', async () => {
    await storeSales(11_000_00, 10_000_00)
    const first = await addSlot(at('2026-06-01T12:00:00Z'), [...STORE_READS, 'payments_list_disputes'])
    await deliver(first, result([LATE, DISPUTE]), at('2026-06-01T12:03:00Z'), hubWith([...STORE_TOOLS, DISPUTES]), listing([STRIPE]))
    const pausedShopify = listing([STRIPE], [shopifyAccount(true, true)])
    const second = await addSlot(at('2026-06-01T13:00:00Z'), ['payments_list_disputes'])
    await deliver(second, result([]), at('2026-06-01T13:03:00Z'), hubWith([DISPUTES]), pausedShopify)
    expect(await count('today_summaries')).toBe(1)
    expect(figuresTasks()).toHaveLength(1)
    const today = await read()
    expect(today.items.map(p => p.title)).toEqual(['Title of late-orders'])
    expect(today.skippedTools?.map(t => [t.tool, t.reason])).toEqual([['shopify', 'paused']])
  })

  it('a paused Shopify with no other readable connection keeps its figures, picks and open card and is reported paused', async () => {
    await storeSales(11_000_00, 10_000_00)
    const first = await addSlot(at('2026-06-01T12:00:00Z'), [...STORE_READS])
    await deliver(first, result([LATE]), at('2026-06-01T12:03:00Z'), hubWith([...STORE_TOOLS]), listing([]))
    const second = await addSlot(at('2026-06-01T13:00:00Z'), [])
    await deliver(second, result([]), at('2026-06-01T13:03:00Z'), hubWith([]), listing([], [shopifyAccount(true, true)]))
    expect(await count('today_summaries')).toBe(1)
    expect(await count('today_picks')).toBe(1)
    expect(figuresTasks()).toHaveLength(1)
    const today = await read()
    expect(today.items.filter(p => !p.id.startsWith('p_check_')).map(p => p.title)).toEqual(['Title of late-orders'])
    expect(today.skippedTools?.map(t => [t.tool, t.reason])).toEqual([['shopify', 'paused']])
  })

  it('an unconfigured paused Shopify is not reported paused: its figures clear and it is not skipped', async () => {
    await storeSales(11_000_00, 10_000_00)
    await db.prepare("INSERT INTO today_figure_days (local_date, tz, currency, sales_minor, sales_orders, read_at_ms) VALUES ('2026-05-30', 'America/New_York', 'USD', 1000, 1, 0)").run()
    const s = await addSlot(at('2026-06-01T12:00:00Z'), ['payments_list_disputes'])
    await deliver(s, result([]), at('2026-06-01T12:03:00Z'), hubWith([DISPUTES]), listing([STRIPE], [shopifyAccount(false, true)]))
    expect(await count('today_summaries')).toBe(0)
    expect(await count('today_figure_days')).toBe(0)
    expect((await read()).skippedTools?.map(t => t.tool) ?? []).not.toContain('shopify')
  })
})

describe('a stopped run and the run behind each card (failure 5)', () => {
  it('a failed run records the step it stopped on and what it read before; its failed card serves them', async () => {
    const s = await addSlot(at('2026-06-01T12:00:00Z'), ['orders_search', 'code_run', 'payments_list_disputes'])
    await deliver(s, null, at('2026-06-01T12:03:00Z'), hubWith([...STORE_TOOLS, DISPUTES]), listing([STRIPE]), { outcome: 'failed', failure: 'session_crashed' })
    expect(await slotRow(s.key)).toMatchObject({ failure: 'session_crashed', failed_step: 'stripe', read_areas_json: '["orders"]' })
    const today = await read()
    expect(today.items.map(p => p.title)).toEqual(["The 8:03 AM check didn't finish"])
    expect(today.stoppedMeta).toEqual({ failedStep: 'stripe', readAreas: ['orders'], offTools: [] })
  })

  it('a run that finished but gave no valid result read everything it read, and stopped at no step', async () => {
    const s = await addSlot(at('2026-06-01T12:00:00Z'), ['orders_search', 'payments_list_disputes'])
    await deliver(s, { not: 'a result' }, at('2026-06-01T12:03:00Z'), hubWith([...STORE_TOOLS, DISPUTES]), listing([STRIPE]))
    expect(await slotRow(s.key)).toMatchObject({ failure: 'invalid_result', failed_step: null, read_areas_json: '["orders","stripe"]' })
  })

  it("each card names the chat of the run that found it, a carried one its own run's", async () => {
    const first = await addSlot(at('2026-06-01T12:00:00Z'), [...STORE_READS, 'payments_list_disputes'])
    await deliver(first, result([DISPUTE]), at('2026-06-01T12:03:00Z'), hubWith([...STORE_TOOLS, DISPUTES]), listing([STRIPE]))
    const second = await addSlot(at('2026-06-01T13:00:00Z'), [...STORE_READS])
    await deliver(second, result([LATE]), at('2026-06-01T13:03:00Z'), hubWith([...STORE_TOOLS]), listing([STRIPE]))
    const today = await read()
    // The second run never read Stripe: Stripe's card is carried, and the run's own card says what it couldn't read.
    expect(today.items.map(p => p.sub)).toContain('Still open from 8:00 AM, not checked again. sub')
    expect(today.items.map(p => [p.title, p.runChatId])).toEqual([
      ['Title of dispute-deadline', first.chatId], ['Title of late-orders', second.chatId],
      ["The 9:03 AM check couldn't read everything: Stripe disputes, Stripe payouts, Stripe charges, Stripe fraud", undefined],
    ])
  })
})

describe('the sales change from the stored figures (failure 6)', () => {
  const lead = (value: string | null) => ({ kind: 'sales-change', tool: 'shopify', fact: 'The model says so.', value })
  const storedLeads = async () => JSON.parse((await db.prepare('SELECT leads_json FROM today_picks').first<string>('leads_json'))!)

  it("takes the percent and the figures from the day's summary, never the model's arithmetic", async () => {
    await storeSales(9_000_00, 12_000_00)
    const s = await addSlot(at('2026-06-01T12:00:00Z'), [...STORE_READS])
    await deliver(s, result([], { leads: [lead('50.0%')] }), at('2026-06-01T12:03:00Z'), hubWith([...STORE_TOOLS]), listing([]))
    expect(await storedLeads()).toEqual([{ kind: 'sales-change', tool: 'shopify', fact: '$9,000 in the last 7 days, down from $12,000 the 7 days before', value: '25.0%' }])
    // The report's lead is the stored one: the fixed question with the code's own figure, never the model's.
    expect(await reportText(s.key)).toBe('I checked Shopify. Nothing needs you today.\n\nWorth a look:\n- What drove the 25.0% change in sales this week? $9,000 in the last 7 days, down from $12,000 the 7 days before')
  })

  it('adds the lead when the model gave none; drops the model\'s when the move is under 10% or the day has no figures yet', async () => {
    await storeSales(11240, 10000)
    const added = await addSlot(at('2026-06-01T12:00:00Z'), [...STORE_READS])
    await deliver(added, result([]), at('2026-06-01T12:03:00Z'), hubWith([...STORE_TOOLS]), listing([]))
    expect((await storedLeads()).map((l: { value: string }) => l.value)).toEqual(['12.4%'])
    await db.batch([db.prepare('DELETE FROM today_picks'), db.prepare('DELETE FROM today_summaries')])
    await storeSales(10500, 10000)
    const small = await addSlot(at('2026-06-01T13:00:00Z'), [...STORE_READS])
    await deliver(small, result([], { leads: [lead('5.0%')] }), at('2026-06-01T13:03:00Z'), hubWith([...STORE_TOOLS]), listing([]))
    expect(await storedLeads()).toEqual([])
    await db.batch([db.prepare('DELETE FROM today_picks'), db.prepare('DELETE FROM today_summaries')])
    const none = await addSlot(at('2026-06-01T14:00:00Z'), [...STORE_READS])
    await deliver(none, result([], { leads: [lead('12.4%')] }), at('2026-06-01T14:03:00Z'), hubWith([...STORE_TOOLS]), listing([]))
    expect(await storedLeads()).toEqual([])
  })

  it('an incomplete run that named no gaps but read the store keeps its lead: only the paused tool it never read is skipped', async () => {
    await storeSales(9_000_00, 12_000_00)
    const s = await addSlot(at('2026-06-01T12:00:00Z'), [...STORE_READS])
    await deliver(s, result([], { coverage: 'incomplete', gaps: [] }), at('2026-06-01T12:03:00Z'), hubWith([...STORE_TOOLS]), listing([{ ...STRIPE, paused: true }]))
    expect(JSON.parse((await slotRow(s.key))!.skipped_tools_json as string)).toEqual([{ tool: 'stripe', reason: 'paused' }])
    expect((await storedLeads()).map((l: { kind: string }) => l.kind)).toEqual(['sales-change'])
  })

  describe("the day's first check, before the day's figures are read", () => {
    /** The store's figures as the hub's figure tools answer them: $20 a day in the last 7 days, $10 a day the 7 before. */
    const figuresHub = {
      listTools: async () => ({ ok: true as const, value: [] }),
      callTool: async (_scope: unknown, name: string, args: Record<string, unknown>) => {
        if (name === 'figures_waiting_page') return { ok: true, value: { data: { count: 0, oldest: null, nextCursor: null } } }
        const days: { date: string; minor: number; n: number }[] = []
        for (let d = args.from as string; d < (args.to as string); d = addDays(d, 1)) days.push({ date: d, minor: d >= addDays(DAY, -7) ? 2000 : 1000, n: 1 })
        const page = { currency: 'USD', mixedCurrency: false, nextCursor: null }
        if (name === 'figures_sales_page') return { ok: true, value: { data: { ...page, days: days.map(d => ({ date: d.date, minor: d.minor, orders: d.n })) } } }
        return { ok: true, value: { data: { ...page, days: [], ordersOverRefundCap: 0, overCapFrom: null, undatedRefunds: 0 } } }
      },
    }
    /** The figures task the check's end scheduled, run as the scheduler would run it. */
    const runFigures = async () => {
      const t = figuresTasks().at(-1)!
      await todayFigures({ id: t.id, kind: t.kind, gen: 1, dueAtMs: t.dueAtMs, payload: t.payload, attempts: 0 }, { nowMs: at('2026-06-01T12:04:00Z'), env: { DB: db, HUB: figuresHub } as unknown as Env, scheduler })
    }
    const pickIds = async () => (await read()).picks?.sets.flat().map(c => c.id) ?? []

    it('gets the sales change in its leads and its picks once the figures task stores the summary', async () => {
      const s = await addSlot(at('2026-06-01T12:00:00Z'), [...STORE_READS])
      await deliver(s, result([]), at('2026-06-01T12:03:00Z'), hubWith([...STORE_TOOLS]), listing([]))
      expect([await storedLeads(), await pickIds()]).toEqual([[], expect.not.arrayContaining(['lead:sales-change'])])
      const rows = () => db.prepare('SELECT slot_key, run_id, leads_json, picks_json FROM today_picks ORDER BY slot_key').all<Record<string, string>>().then(r => r.results)
      const checkRow = await rows()
      await runFigures()
      // The check's own row stays as it was (backups copy a row once); the deal with the sales change is a row beside it.
      const after = await rows()
      expect(after[0]).toEqual(checkRow[0])
      expect(after.map(r => [r.slot_key, r.run_id])).toEqual([[s.key, s.runId], [`${s.key}#sales`, s.runId]])
      expect(JSON.parse(after[1]!.leads_json!)).toEqual([{ kind: 'sales-change', tool: 'shopify', fact: '$140 in the last 7 days, up from $70 the 7 days before', value: '100.0%' }])
      expect(await pickIds()).toContain('lead:sales-change')
      // The figures task again (a retry, a later run of it) deals nothing new.
      await runFigures()
      expect(await rows()).toEqual(after)
    })

    it('a failed turn\'s end that replaces the figures task keeps the first check\'s sales re-pick, dealt once', async () => {
      const s = await addSlot(at('2026-06-01T12:00:00Z'), [...STORE_READS])
      await deliver(s, result([]), at('2026-06-01T12:03:00Z'), hubWith([...STORE_TOOLS]), listing([]))
      const failed = await addSlot(at('2026-06-01T12:30:00Z'), [])
      await deliver(failed, null, at('2026-06-01T12:33:00Z'), hubWith([...STORE_TOOLS]), listing([]), { outcome: 'failed', failure: 'session_crashed' })
      // The failed end schedules the task with no re-pick inputs of its own.
      expect(figuresTasks().at(-1)!.payload).toEqual({ slotKey: failed.key })
      await runFigures()
      const rows = () => db.prepare('SELECT slot_key, run_id, leads_json FROM today_picks ORDER BY slot_key').all<Record<string, string>>().then(r => r.results)
      const after = await rows()
      expect(after.map(r => [r.slot_key, r.run_id])).toEqual([[s.key, s.runId], [`${s.key}#sales`, s.runId]])
      expect(JSON.parse(after[1]!.leads_json!)).toEqual([{ kind: 'sales-change', tool: 'shopify', fact: '$140 in the last 7 days, up from $70 the 7 days before', value: '100.0%' }])
      expect(await pickIds()).toContain('lead:sales-change')
      // A retry, and another failed end's figures run, deal nothing new.
      await runFigures()
      const later = await addSlot(at('2026-06-01T13:00:00Z'), [])
      await deliver(later, null, at('2026-06-01T13:03:00Z'), hubWith([...STORE_TOOLS]), listing([]), { outcome: 'failed', failure: 'session_crashed' })
      await runFigures()
      expect(await rows()).toEqual(after)
    })

    it('stored re-pick inputs this build can\'t read (a newer one wrote them, then a rollback) are left out, and the figures still finish', async () => {
      const s = await addSlot(at('2026-06-01T12:00:00Z'), [...STORE_READS])
      await deliver(s, result([]), at('2026-06-01T12:03:00Z'), hubWith([...STORE_TOOLS]), listing([]))
      await db.prepare("UPDATE routine_slots SET submit_json = json_set(submit_json, '$.figuresRepick.skipAreas', json('[\"an area from later\"]')) WHERE slot_key = ?").bind(s.key).run()
      const failed = await addSlot(at('2026-06-01T12:30:00Z'), [])
      await deliver(failed, null, at('2026-06-01T12:33:00Z'), hubWith([...STORE_TOOLS]), listing([]), { outcome: 'failed', failure: 'session_crashed' })
      const said = vi.spyOn(console, 'error').mockImplementation(() => {})
      await runFigures()
      expect(said).toHaveBeenCalledWith({ event: 'today_figures_repick_unreadable', slotKey: s.key })
      said.mockRestore()
      expect((await db.prepare('SELECT slot_key FROM today_picks').all<{ slot_key: string }>()).results.map(r => r.slot_key)).toEqual([s.key])
      expect((await read()).summary).not.toBeNull()
    })

    it("a newer check that asked for no re-pick keeps its own picks when a failed end runs the figures task", async () => {
      const first = await addSlot(at('2026-06-01T12:00:00Z'), [...STORE_READS])
      await deliver(first, result([]), at('2026-06-01T12:03:00Z'), hubWith([...STORE_TOOLS]), listing([]))
      const second = await addSlot(at('2026-06-01T12:30:00Z'), [...STORE_READS])
      await deliver(second, result([], { coverage: 'incomplete', gaps: ['orders'] }), at('2026-06-01T12:33:00Z'), hubWith([...STORE_TOOLS]), listing([]))
      expect(figuresTasks().at(-1)!.payload).toEqual({ slotKey: second.key })
      const failed = await addSlot(at('2026-06-01T13:00:00Z'), [])
      await deliver(failed, null, at('2026-06-01T13:03:00Z'), hubWith([...STORE_TOOLS]), listing([]), { outcome: 'failed', failure: 'session_crashed' })
      await runFigures()
      const keys = (await db.prepare('SELECT slot_key FROM today_picks ORDER BY slot_key').all<{ slot_key: string }>()).results.map(r => r.slot_key)
      expect(keys).toEqual([first.key, second.key])
      expect(JSON.parse((await db.prepare('SELECT leads_json FROM today_picks WHERE slot_key = ?').bind(second.key).first<string>('leads_json'))!)).toEqual([])
      expect(await pickIds()).not.toContain('lead:sales-change')
    })

    it("an older check that ends after it, overtaken, leaves its figures task and its re-deal in place", async () => {
      const morning = await addSlot(at('2026-06-01T10:00:00Z'), [...STORE_READS])
      await db.prepare("UPDATE routine_slots SET kind = 'scheduled', local_time = '06:00' WHERE slot_key = ?").bind(morning.key).run()
      const later = await addSlot(at('2026-06-01T12:00:00Z'), [...STORE_READS])
      await deliver(later, result([]), at('2026-06-01T12:03:00Z'), hubWith([...STORE_TOOLS]), listing([]))
      await deliver(morning, result([LATE]), at('2026-06-01T12:03:30Z'), hubWith([...STORE_TOOLS]), listing([]))
      expect(figuresTasks().at(-1)!.payload).toMatchObject({ slotKey: later.key, repick: { runId: later.runId } })
      await runFigures()
      expect(await pickIds()).toContain('lead:sales-change')
    })

    it("gets none when it couldn't read orders, and a later check's own picks aren't dealt again", async () => {
      const gapped = await addSlot(at('2026-06-01T12:00:00Z'), [...STORE_READS])
      await deliver(gapped, result([], { coverage: 'incomplete', gaps: ['orders'] }), at('2026-06-01T12:03:00Z'), hubWith([...STORE_TOOLS]), listing([]))
      expect(figuresTasks().at(-1)!.payload).toEqual({ slotKey: gapped.key })
      await runFigures()
      expect(await storedLeads()).toEqual([])
      // A later check of the day, with the day's summary there: it gives its own sales change, and no re-deal is asked.
      await db.prepare('DELETE FROM today_picks').run()
      const later = await addSlot(at('2026-06-01T13:00:00Z'), [...STORE_READS])
      await deliver(later, result([]), at('2026-06-01T13:03:00Z'), hubWith([...STORE_TOOLS]), listing([]))
      expect(figuresTasks().at(-1)!.payload).toEqual({ slotKey: later.key })
      expect((await storedLeads()).map((l: { value: string }) => l.value)).toEqual(['100.0%'])
    })
  })
})

describe('the running check (failure 7)', () => {
  it("lists the store's sources, then one per other connected tool, from the turn's calls so far", async () => {
    await addSlot(at('2026-06-01T14:50:00Z'), ['orders_search', 'payments_list_disputes'])
    const hub = { tools: hubWith([...STORE_TOOLS, DISPUTES, FLOWS]), connections: listing([STRIPE, KLAVIYO]) } as never
    const progress = (await read(todayStore({ db, hub }))).progress
    expect(progress?.sources.map(s => [s.tool, s.label, s.state])).toEqual([
      ['shopify', 'Orders', 'done'], ['shopify', 'Stock', 'waiting'], ['shopify', 'Returns', 'waiting'], ['shopify', 'Refunds', 'waiting'],
      ['stripe', 'Payments', 'reading'], ['klaviyo', 'Email', 'waiting'],
    ])
    // A hub that can't answer leaves the store's sources, and Today still answers.
    const down = { tools: { listTools: async () => ({ ok: false, error: { code: 'upstream_unavailable', message: 'x' } }) }, connections: listing([]) } as never
    expect((await read(todayStore({ db, hub: down }))).progress?.sources.map(s => s.tool)).toEqual(['shopify', 'shopify', 'shopify', 'shopify'])
  })
})

describe('a run past the cap (failure 8)', () => {
  it('is no failure: Today keeps 15 cards, red first, the run reads "found N things", nothing rings as failed, and an earlier card of a cut kind stays', async () => {
    // Shopify and four more tools, each read: enough kinds to pass the cap. Low stock isn't the model's to report.
    const others = ['stripe', 'klaviyo', 'gorgias', 'shipbob'] as const
    const hub = hubWith([...STORE_TOOLS, ...others.map(t => hubTool(`${t}_read`, t))])
    const calls = [...STORE_READS, ...others.map(t => `${t}_read`)]
    const kinds = KIND_KEYS.filter(k => k !== 'low-stock' && PROBLEM_KINDS[k].tools.every(t => t === 'shopify' || (others as readonly string[]).includes(t)))
    expect(kinds.length).toBeGreaterThan(ITEMS_MAX + 1)
    // An amber-only kind given last among the items: the cut takes it. The kinds after the items come as `more`.
    const amber = kinds.find(k => PROBLEM_KINDS[k].sevs.length === 1 && PROBLEM_KINDS[k].sevs[0] === '#b97a14')!
    const rest = kinds.filter(k => k !== amber)
    const card = (k: ProblemKey, sev: string) => item(k, PROBLEM_KINDS[k].area, sev)
    const morning = await addSlot(at('2026-06-01T12:00:00Z'), calls)
    await deliver(morning, result([card(amber, '#b97a14')]), at('2026-06-01T12:03:00Z'), hub, listing([]))
    const later = await addSlot(at('2026-06-01T14:00:00Z'), calls)
    const given = [...rest.slice(0, ITEMS_MAX), amber].map(k => card(k, PROBLEM_KINDS[k].sevs.at(-1)!))
    await deliver(later, result(given, { more: rest.slice(ITEMS_MAX) }), at('2026-06-01T14:03:00Z'), hub, listing([]))
    expect(await slotRow(later.key)).toMatchObject({ failure: null, result_text: `found ${kinds.length} things; showing ${ITEMS_MAX}; checked Shopify, Stripe, Klaviyo, Gorgias, ShipBob (fixed: 1 over the cap)` })
    const lines = (await db.prepare("SELECT template, fields_json FROM activity_lines WHERE source = 'routine-slot' AND source_key = ?").bind(later.key).all<{ template: string; fields_json: string }>()).results
    expect(lines).toEqual([{ template: 'morning_check_ran', fields_json: JSON.stringify({ items: kinds.length }) }])
    expect(await db.prepare("SELECT COUNT(*) AS n FROM notices WHERE template = 'routine_failed'").first<number>('n')).toBe(0)
    // The later run's 15 cards, every red one among them, and the earlier card of the cut kind: no status card.
    expect((await read()).items.map(p => p.title).sort()).toEqual([...rest.slice(0, ITEMS_MAX), amber].map(k => `Title of ${k}`).sort())
    // The kind past the cap was found by the later run too, though its card is the earlier one's.
    expect(await db.prepare('SELECT DISTINCT found_claimed_at_ms AS at FROM today_items').all().then(r => r.results)).toEqual([{ at: at('2026-06-01T14:00:00Z') }])
    const report = await reportText(later.key)
    expect(report).toContain(`found ${kinds.length} things. Today shows the ${ITEMS_MAX} most urgent.`)
    expect(report).toContain(['Also found, without a card from this check:', ...[amber, ...rest.slice(ITEMS_MAX)].map(k => `- ${PROBLEM_KINDS[k].label}`)].join('\n'))
  })
})

describe('a connected tool the turn never read (failure 9)', () => {
  const posts: unknown[] = []
  const delivery = {
    async postNotice(_scope: unknown, req: unknown) { posts.push(req); return { ok: true, value: { ts: '1.1' } } },
    async listChannels() { throw new Error('not used') },
    async checkChannel() { throw new Error('not used') },
  }
  /** The end, with an alerts channel listed and the hub's delivery faked, so a post to it is seen. */
  const end = (s: { key: string; turnId: string; runId: string }, structured: unknown, hub: Hub, connections: Connections) =>
    deliverEnd(s, structured, at('2026-06-01T12:03:00Z'), { hub, connections, scheduler, delivery })
  const rung = () => db.prepare("SELECT audience FROM notices WHERE template = 'routine_failed' ORDER BY audience").all<{ audience: string }>().then(r => r.results.map(n => n.audience))
  /** A hub whose whole list answers each of `answers` in turn (the last one again after), counting its reads. */
  const hubAnswering = (...answers: { value: ToolInfo[]; partial?: true }[]) => {
    const hub = { reads: 0, listTools: async () => ({ ok: true as const, ...answers[Math.min(hub.reads++, answers.length - 1)]! }) }
    return hub
  }

  beforeEach(async () => {
    posts.length = 0
    await db.prepare('DELETE FROM notify_channels').run()
    await db.prepare("INSERT INTO notify_channels (channel_id, name, alerts, added_by, added_at_ms) VALUES ('C0ALERT001', 'ops-alerts', 1, 'm_system', 1)").run()
  })

  it("a complete claim that never read Klaviyo is incomplete, Today's card names Klaviyo, and no Admin or alert is told", async () => {
    const s = await addSlot(at('2026-06-01T12:00:00Z'), [...STORE_READS])
    await end(s, result([LATE]), hubWith([...STORE_TOOLS, FLOWS]), listing([KLAVIYO]))
    expect(await slotRow(s.key)).toMatchObject({
      failure: 'incomplete', result_text: "found 1 thing; couldn't read Klaviyo flows, Klaviyo campaigns; checked Shopify, Klaviyo",
      skipped_tools_json: '[{"tool":"klaviyo","reason":"not_read"}]',
    })
    const today = await read()
    expect(today.items.map(p => p.title)).toEqual(['Title of late-orders', "The 8:03 AM check couldn't read everything: Klaviyo flows, Klaviyo campaigns"])
    expect(today.skippedTools?.map(t => [t.tool, t.reason])).toEqual([['klaviyo', 'not_read']])
    // Its Activity line says it didn't go fully, as any incomplete run's does; no bell and no alerts post.
    expect(await db.prepare('SELECT template FROM activity_lines').all<{ template: string }>().then(r => r.results.map(l => l.template))).toEqual(['routine_failed'])
    expect([await rung(), posts]).toEqual([[], []])
  })

  it("drops the card of a readable Stripe the turn never called (counted), and its line and receipt name Stripe", async () => {
    const s = await addSlot(at('2026-06-01T12:00:00Z'), [...STORE_READS])
    await end(s, result([LATE, DISPUTE]), hubWith([...STORE_TOOLS, DISPUTES]), listing([STRIPE]))
    expect((await slotRow(s.key))?.result_text).toBe("found 1 thing; couldn't read Stripe disputes, Stripe payouts, Stripe charges, Stripe fraud; checked Shopify, Stripe (fixed: 1 unread)")
    const today = await read()
    expect(today.items.map(p => p.title)).toEqual(['Title of late-orders', "The 8:03 AM check couldn't read everything: Stripe disputes, Stripe payouts, Stripe charges, Stripe fraud"])
    // The receipt lists Stripe's kinds after the store's eight: it was there to read, and wasn't.
    expect(today.receipt!.map(r => r.key).slice(8)).toEqual(['dispute-deadline', 'payout-failed', 'payment-decline-spike', 'fraud-warning'])
  })

  it('a paused, signed-out or unanswering Klaviyo leaves a run that read the store complete', async () => {
    for (const over of [{ paused: true }, { state: 'sign_in_again' }, { state: 'unavailable' }]) {
      await db.batch(['today_picks', 'today_aside', 'today_items', 'tool_calls', 'routine_slots', 'activity_lines', 'notice_reads', 'notices'].map(t => db.prepare(`DELETE FROM ${t}`)))
      const s = await addSlot(at('2026-06-01T12:00:00Z'), [...STORE_READS])
      await end(s, result([LATE]), hubWith([...STORE_TOOLS]), listing([connection('email', 'https://mcp.klaviyo.com/mcp', over)]))
      expect((await slotRow(s.key))?.failure, JSON.stringify(over)).toBeNull()
      expect([await rung(), posts]).toEqual([[], []])
    }
  })

  it('a run that read nothing still rings every Admin and posts to the alerts channel', async () => {
    const s = await addSlot(at('2026-06-01T12:00:00Z'), [])
    await end(s, result([LATE]), hubWith([...STORE_TOOLS, FLOWS]), listing([KLAVIYO]))
    expect((await slotRow(s.key))?.failure).toBe('incomplete')
    expect(await rung()).toEqual(['admins'])
    expect(posts).toHaveLength(1)
  })

  it("a tool list still short of Klaviyo's connection after a second read makes Klaviyo unavailable, never unread, and the run stays complete", async () => {
    const s = await addSlot(at('2026-06-01T12:00:00Z'), [...STORE_READS, 'email_get_flows'])
    const hub = hubAnswering({ value: [...STORE_TOOLS], partial: true })
    await end(s, result([LATE]), hub, listing([KLAVIYO]))
    expect(hub.reads).toBe(2)
    expect(await slotRow(s.key)).toMatchObject({ failure: null, skipped_tools_json: '[{"tool":"klaviyo","reason":"unavailable"}]' })
    expect([await rung(), posts]).toEqual([[], []])
  })

  it("with no store, a list still short of Klaviyo's connection never makes the run one with nothing to read", async () => {
    // An earlier run of the day read Klaviyo in full and found a card there.
    const first = await addSlot(at('2026-06-01T11:00:00Z'), ['email_get_flows'])
    await end(first, result([item('flow-stopped', 'Marketing')]), hubWith([FLOWS]), listing([KLAVIYO]))
    const s = await addSlot(at('2026-06-01T12:00:00Z'), ['email_get_flows'])
    await end(s, result([]), hubAnswering({ value: [], partial: true }), listing([KLAVIYO]))
    expect(await slotRow(s.key)).toMatchObject({ failure: null, skipped_tools_json: '[{"tool":"klaviyo","reason":"unavailable"}]' })
    // Its earlier card and the day's picks stay, and no one is told of a failure.
    expect((await read()).items.map(p => p.title)).toEqual(['Title of flow-stopped'])
    expect(await count('today_picks')).toBeGreaterThan(0)
    expect([await rung(), posts]).toEqual([[], []])
  })

  it('a run whose only app call was a script read none of its tools: incomplete, and it still rings every Admin and posts', async () => {
    const s = await addSlot(at('2026-06-01T12:00:00Z'), ['code_run'])
    await end(s, result([LATE]), hubWith([...STORE_TOOLS, FLOWS]), listing([KLAVIYO]))
    expect(await slotRow(s.key)).toMatchObject({ failure: 'incomplete', skipped_tools_json: '[{"tool":"shopify","reason":"not_read"},{"tool":"klaviyo","reason":"not_read"}]' })
    expect(await rung()).toEqual(['admins'])
    expect(posts).toHaveLength(1)
  })

  it('a run already incomplete for a gap of its own also names the tool it never read, and alerts as before', async () => {
    const s = await addSlot(at('2026-06-01T12:00:00Z'), [...STORE_READS])
    await end(s, result([LATE], { coverage: 'incomplete', gaps: ['returns'] }), hubWith([...STORE_TOOLS, FLOWS]), listing([KLAVIYO]))
    expect(await slotRow(s.key)).toMatchObject({ failure: 'incomplete', result_text: "found 1 thing; couldn't read returns, Klaviyo flows, Klaviyo campaigns; checked Shopify, Klaviyo" })
    expect(await rung()).toEqual(['admins'])
  })

  // Code mode's tools, as the hub lists them: under the store's connector, and without the store while a trusted
  // connection has a read tool.
  const SCRIPTS = [hubTool('code_run', 'shopify'), hubTool('code_describe', 'shopify')]

  it("a script call isn't a read of the store: a store-only run whose only call was code_run is incomplete and rings every Admin", async () => {
    const s = await addSlot(at('2026-06-01T12:00:00Z'), ['code_run'])
    await end(s, result([LATE]), hubWith([...STORE_TOOLS, ...SCRIPTS]), listing([]))
    expect(await slotRow(s.key)).toMatchObject({ failure: 'incomplete', skipped_tools_json: '[{"tool":"shopify","reason":"not_read"}]' })
    expect(await rung()).toEqual(['admins'])
    expect(posts).toHaveLength(1)
  })

  it('with the store and Klaviyo connected, a run that only scripted rings every Admin, the script tools listed', async () => {
    const s = await addSlot(at('2026-06-01T12:00:00Z'), ['code_describe', 'code_run'])
    await end(s, result([LATE]), hubWith([...STORE_TOOLS, FLOWS, ...SCRIPTS]), listing([KLAVIYO]))
    expect((await slotRow(s.key))?.failure).toBe('incomplete')
    expect(await rung()).toEqual(['admins'])
  })

  it("code mode listed without the store isn't the store: a Stripe-only read stays complete, with no store gap and no figures", async () => {
    const s = await addSlot(at('2026-06-01T12:00:00Z'), ['payments_list_disputes'])
    await end(s, result([DISPUTE]), hubWith([DISPUTES, ...SCRIPTS]), listing([STRIPE]))
    expect(await slotRow(s.key)).toMatchObject({ failure: null, skipped_tools_json: '[]', result_text: 'found 1 thing; checked Stripe' })
    expect(figuresTasks()).toEqual([])
    // Nor does the running check list the store's sources for it.
    await addSlot(at('2026-06-01T14:50:00Z'), ['payments_list_disputes'])
    const progress = (await read(todayStore({ db, hub: { tools: hubWith([DISPUTES, ...SCRIPTS]), connections: listing([STRIPE]) } as never }))).progress
    expect(progress?.sources.map(p => p.tool)).toEqual(['stripe'])
  })

  it('with Shopify paused and a trusted Stripe read, code mode listed changes nothing: Stripe alone is checked and Shopify stays paused', async () => {
    await storeSales(11_000_00, 10_000_00)
    const first = await addSlot(at('2026-06-01T12:00:00Z'), [...STORE_READS, 'payments_list_disputes'])
    await deliver(first, result([LATE, DISPUTE]), at('2026-06-01T12:03:00Z'), hubWith([...STORE_TOOLS, DISPUTES]), listing([STRIPE]))
    const pausedShopify = listing([{ ...STRIPE, trusted: true }], [shopifyAccount(true, true)])
    const second = await addSlot(at('2026-06-01T13:00:00Z'), ['payments_list_disputes'])
    await deliver(second, result([DISPUTE]), at('2026-06-01T13:03:00Z'), hubWith([DISPUTES, ...SCRIPTS]), pausedShopify)
    expect(await slotRow(second.key)).toMatchObject({
      failure: null, result_text: 'found 1 thing; checked Stripe', skipped_tools_json: '[{"tool":"shopify","reason":"paused"}]',
    })
    expect([await count('today_summaries'), figuresTasks().length]).toEqual([1, 1])
    const today = await read()
    expect(today.items.map(p => p.title).sort()).toEqual(['Title of dispute-deadline', 'Title of late-orders'])
    expect(today.skippedTools?.map(t => [t.tool, t.reason])).toEqual([['shopify', 'paused']])
  })

  it('a short list read again in full counts the tool as read', async () => {
    const s = await addSlot(at('2026-06-01T12:00:00Z'), [...STORE_READS, 'email_get_flows'])
    const hub = hubAnswering({ value: [...STORE_TOOLS], partial: true }, { value: [...STORE_TOOLS, FLOWS] })
    await end(s, result([LATE]), hub, listing([KLAVIYO]))
    expect(hub.reads).toBe(2)
    expect(await slotRow(s.key)).toMatchObject({ failure: null, skipped_tools_json: '[]' })
  })

  it('the running check reads the list once, so one hanging connection costs Today one deadline, and leaves that connection out', async () => {
    await addSlot(at('2026-06-01T14:50:00Z'), ['orders_search', 'email_get_flows'])
    const sources = async (tools: ReturnType<typeof hubAnswering>) =>
      (await read(todayStore({ db, hub: { tools, connections: listing([STRIPE, KLAVIYO]) } as never }))).progress?.sources.map(s => [s.tool, s.state])
    const store = [['shopify', 'done'], ['shopify', 'waiting'], ['shopify', 'waiting'], ['shopify', 'waiting']]
    // Each short answer is one the hub gave only at its list deadline. Stripe's connection is the hanging one, so it
    // isn't shown waiting for a read the check can't make.
    const hanging = hubAnswering({ value: [...STORE_TOOLS, FLOWS], partial: true })
    expect(await sources(hanging)).toEqual([...store, ['klaviyo', 'reading']])
    expect(hanging.reads).toBe(1)
    // The page's next read, with the connection answering, lists it.
    expect(await sources(hubAnswering({ value: [...STORE_TOOLS, DISPUTES, FLOWS] }))).toEqual([...store, ['stripe', 'waiting'], ['klaviyo', 'reading']])
  })
})

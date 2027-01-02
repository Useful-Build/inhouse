// What the button on a card says it can do. Ways it can fail, written first:
//  1. it says the agent can when a tool isn't connected, is switched off, isn't trusted or lacks a permission;
//  2. it names a step a Member can't take as theirs, or the wrong one;
//  3. it says a guess when the hub can't answer, or Today doesn't open;
//  4. it promises a reply is sent where no helpdesk is connected;
//  5. a permission refusal is believed for ever, or after a later try went out;
//  6. someone else's own connection counts;
//  7. it names a tool by the name its server calls it, not the title the Tools page shows.
//  8. it offers a stop that was done, or says one was done that wasn't: undone since, another variant or store, a list
//     that may leave one out, or a change that may not have gone out;
//  9. a permission the store hasn't given is named only after someone approved, or named when the store gave it.
// The vendors' tool names are held to their reviewed lists in hub/connectors/mcp/manifests/manifests.test.ts.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { TodayAnswerSchema } from '../../shared/contract/today.ts'
import type { TodayCan } from '../../shared/contract/today.ts'
import { KIND_KEYS, PROBLEM_KINDS } from '../../shared/contract/today-kinds.ts'
import type { CheckTool, ProblemKey } from '../../shared/contract/today-kinds.ts'
import type { HubConnection } from '../db/tool-connections.ts'
import { canDo, cardCan, restocksBefore, stopWasSent, stoppedText } from './can.ts'
import type { CanCard, CanFacts } from './can.ts'
import { itemId } from './ids.ts'
import { stoppedNames } from './stopped.ts'
import type { StopRow } from './stopped.ts'
import { todayStore } from './store.ts'
import type { TodayHub } from './store.ts'
import { DAY, addSlot } from './test-kit.ts'

const NAMES: Partial<Record<CheckTool, string[]>> = {
  gorgias: ['create_ticket', 'create_message', 'reply_and_close'], klaviyo: ['update_flow'], stripe: ['stripe_api_write'], shipbob: ['orders-updateaddress-shipment-by-shipmentid'],
}
const VENDORS = ['stripe', 'klaviyo', 'gorgias', 'shipbob', 'loopreturns', 'triplewhale'] as const
type Tool = HubConnection['tools'][number]
const toolsOf = (tool: CheckTool, mode: Tool['mode']): Tool[] => (NAMES[tool] ?? []).map((name, i) => ({ name, hubName: `x_${i}`, defHash: 'a'.repeat(64), mode, hidden: null }))
const conn = (tool: CheckTool, over: Partial<HubConnection> = {}): HubConnection => ({
  accountId: `mcp:${tool}`, slug: tool, generation: 1, policyRev: 1, transport: 'https', path: 'signin', connector: null, trusted: true, paused: false, state: 'live',
  list: { fetchedAtMs: 1, ttlMs: 1, complete: true }, tools: toolsOf(tool, 'ask'), owner: null, logo: tool as never, ...over,
})
const each = (over: (tool: CheckTool) => Partial<HubConnection>) => VENDORS.map(t => conn(t, over(t)))
const OPS = ['shopify.return.process', 'shopify.product.stop_overselling', 'shopify.product.pause_selling']
const READY: CanFacts = { shopify: { connected: true, paused: false, writes: true }, allowed: new Set(OPS), scopes: null, missing: new Map(), connections: each(() => ({})), unreadable: false, admins: null }

const FACTS = {
  connected: READY,
  off: { ...READY, allowed: new Set<string>(), connections: each(t => ({ tools: toolsOf(t, 'off') })) },
  untrusted: { ...READY, connections: each(() => ({ trusted: false })) },
  noPermission: { ...READY, missing: new Map(OPS.map(o => [o, 'write_products'])) },
  notConnected: { ...READY, shopify: { connected: false, paused: false, writes: true }, connections: [] },
} satisfies Record<string, CanFacts>

/** `agent`, `guide`, or the step's key and tool. */
const brief = (c: TodayCan | null): string => (c === null ? 'unknown' : c.mode === 'needs_setup' ? `${c.step.key} ${c.step.tool}` : c.mode)

// connected | off | untrusted | missing permission | not connected
const TABLE: Record<ProblemKey, [string, string, string, string, string]> = {
  'late-orders': ['agent', 'tools gorgias', 'trust gorgias', 'agent', 'reconnect shopify'],
  'unpaid-orders': ['agent', 'tools gorgias', 'trust gorgias', 'agent', 'reconnect shopify'],
  'open-returns': ['guide', 'guide', 'guide', 'guide', 'reconnect shopify'],
  'returns-not-restocked': ['agent', 'allow shopify', 'agent', 'permission shopify', 'reconnect shopify'],
  'refund-spike': ['agent', 'agent', 'agent', 'agent', 'reconnect shopify'],
  'low-stock': ['agent', 'agent', 'agent', 'agent', 'reconnect shopify'],
  'out-of-stock': ['agent', 'agent', 'agent', 'agent', 'reconnect shopify'],
  oversold: ['agent', 'allow shopify', 'agent', 'permission shopify', 'reconnect shopify'],
  'dispute-deadline': ['guide', 'guide', 'guide', 'guide', 'connect stripe'],
  'payout-failed': ['guide', 'guide', 'guide', 'guide', 'connect stripe'],
  'payment-decline-spike': ['agent', 'agent', 'agent', 'agent', 'connect stripe'],
  'fraud-warning': ['agent', 'tools stripe', 'agent', 'agent', 'connect stripe'],
  'flow-stopped': ['agent', 'tools klaviyo', 'agent', 'agent', 'connect klaviyo'],
  'deliverability-drop': ['agent', 'agent', 'agent', 'agent', 'connect klaviyo'],
  'support-backlog': ['agent', 'tools gorgias', 'agent', 'agent', 'connect gorgias'],
  'defect-ticket-cluster': ['agent', 'tools gorgias', 'agent', 'agent', 'connect gorgias'],
  'fulfillment-exceptions': ['agent', 'tools shipbob', 'agent', 'agent', 'connect shipbob'],
  'warehouse-lag': ['guide', 'guide', 'guide', 'guide', 'connect shipbob'],
  'sku-return-spike': ['agent', 'agent', 'agent', 'agent', 'connect loopreturns'],
  'mer-drop': ['agent', 'agent', 'agent', 'agent', 'connect triplewhale'],
  'defect-batch-cluster': ['agent', 'allow shopify', 'agent', 'permission shopify', 'connect gorgias'],
  'fulfillment-wismo-risk': ['agent', 'tools gorgias', 'trust gorgias', 'agent', 'connect shipbob'],
  'klaviyo-flow-break': ['guide', 'guide', 'guide', 'guide', 'connect klaviyo'],
}

describe('canDo (failures 1 and 2)', () => {
  it.each(KIND_KEYS)('%s, for an Admin and a Member', kind => {
    const states = Object.values(FACTS)
    expect(states.map(f => brief(canDo(kind, f)))).toEqual(TABLE[kind])
    for (const f of states) {
      const admin = canDo(kind, f)!
      const member = canDo(kind, { ...f, admins: ['Sam', 'Dana'] })!
      expect(brief(member)).toBe(brief(admin))
      if (admin.mode !== 'needs_setup' || member.mode !== 'needs_setup') continue
      expect([admin.step.by, member.step.by]).toEqual(['you', 'admin'])
      expect(member.step.text).toMatch(/^Ask Sam or Dana to .+\.$/)
      expect(admin.step.text).toMatch(/^[A-Z](?!sk ).+\.$/)
    }
  })

  it('names the one step in plain words, the first in the way', () => {
    const text = (kind: ProblemKey, f: Partial<CanFacts>) => { const c = canDo(kind, { ...READY, ...f }); return c?.mode === 'needs_setup' ? c.step.text : brief(c) }
    expect(text('oversold', { allowed: new Set() })).toBe('Allow “Stop overselling” in Plugins > Connectors > Shopify > Permissions.')
    expect(text('oversold', { missing: FACTS.noPermission.missing, admins: ['Sam'] })).toBe('Ask Sam to add the write_products permission to Inhouse’s write app in Shopify and approve it for the store.')
    expect(text('oversold', { shopify: { connected: true, paused: true, writes: true }, allowed: new Set() })).toBe('Resume Shopify in Plugins > Connectors.')
    expect(text('oversold', { shopify: { connected: true, paused: false, writes: false } })).toBe('Have Inhouse’s write app set up for the store.')
    expect(text('support-backlog', { connections: [conn('gorgias', { state: 'sign_in_again' })], admins: ['Sam'] })).toBe('Ask Sam to reconnect Gorgias.')
    expect(text('support-backlog', { connections: [conn('gorgias', { state: 'waiting_signin' })] })).toBe('Finish connecting Gorgias.')
    expect(text('support-backlog', { connections: [conn('gorgias', { paused: true, state: 'sign_in_again' })] })).toBe('Resume Gorgias in Plugins > Connectors.')
  })

  it('says what a switched-off tool is for, and names it as the Tools page does: its server’s title, else its name made readable (failure 7)', () => {
    const text = (kind: ProblemKey, tool: CheckTool, title?: string | null) => {
      const c = canDo(kind, { ...READY, connections: [conn(tool, { tools: toolsOf(tool, 'off').map(t => ({ ...t, ...(title === undefined ? {} : { title }) })) })] })
      return c?.mode === 'needs_setup' ? c.step.text : brief(c)
    }
    expect(text('late-orders', 'gorgias')).toBe('Let your Inhouse agent write to customers in Gorgias (turn on “Create ticket” in Plugins > Connectors).')
    expect(text('late-orders', 'gorgias', null)).toBe('Let your Inhouse agent write to customers in Gorgias (turn on “Create ticket” in Plugins > Connectors).')
    expect(text('late-orders', 'gorgias', 'Open a **new** ticket')).toBe('Let your Inhouse agent write to customers in Gorgias (turn on “Open a new ticket” in Plugins > Connectors).')
    expect(text('support-backlog', 'gorgias')).toBe('Let your Inhouse agent answer customers in Gorgias (turn on “Create message” in Plugins > Connectors).')
    expect(text('fraud-warning', 'stripe')).toBe('Let your Inhouse agent refund payments in Stripe (turn on “Stripe api write” in Plugins > Connectors).')
    expect(text('flow-stopped', 'klaviyo')).toBe('Let your Inhouse agent turn flows back on in Klaviyo (turn on “Update flow” in Plugins > Connectors).')
    expect(text('fulfillment-exceptions', 'shipbob', 'Update a shipment’s address')).toBe('Let your Inhouse agent fix shipments in ShipBob (turn on “Update a shipment’s address” in Plugins > Connectors).')
  })

  it('without a helpdesk the replies are the person’s to send; one that is only paused is a step (failure 4)', () => {
    expect(brief(canDo('late-orders', { ...READY, connections: [] }))).toBe('guide')
    expect(brief(canDo('late-orders', { ...READY, connections: [conn('gorgias', { paused: true })] }))).toBe('resume gorgias')
  })

  it('a tool the account doesn’t have, or whose text changed, is never the agent’s to use', () => {
    const gone = toolsOf('klaviyo', 'write').map(t => ({ ...t, hidden: 'gone' as const }))
    expect(brief(canDo('flow-stopped', { ...READY, connections: [conn('klaviyo', { tools: [] })] }))).toBe('guide')
    expect(brief(canDo('flow-stopped', { ...READY, connections: [conn('klaviyo', { tools: gone })] }))).toBe('guide')
    expect(brief(canDo('flow-stopped', { ...READY, connections: [conn('klaviyo', { tools: [], list: null })] }))).toBe('unknown')
    expect(brief(canDo('flow-stopped', { ...READY, connections: [conn('klaviyo', { tools: gone.map(t => ({ ...t, hidden: 'changed' as const })) })] }))).toBe('tools klaviyo')
  })

  it('of two connections of one tool, the one that works decides', () => {
    expect(brief(canDo('support-backlog', { ...READY, connections: [conn('gorgias', { paused: true }), conn('gorgias')] }))).toBe('agent')
  })

  it('says nothing it doesn’t know (failure 3)', () => {
    expect(brief(canDo('support-backlog', { ...READY, connections: null }))).toBe('unknown')
    expect(brief(canDo('support-backlog', { ...READY, connections: [], unreadable: true }))).toBe('unknown')
    expect(brief(canDo('support-backlog', { ...READY, connections: [conn('gorgias', { state: 'unavailable' })] }))).toBe('unknown')
    expect(brief(canDo('oversold', { ...READY, shopify: null }))).toBe('unknown')
    // The rest never needed the hub.
    expect(brief(canDo('oversold', { ...READY, connections: null }))).toBe('agent')
    expect(brief(canDo('low-stock', { ...READY, shopify: null, connections: null }))).toBe('agent')
  })
})

const STOP = 'shopify.product.stop_overselling', ALLOW = 'shopify.product.allow_overselling'
const change = (operation: string, record: string, sku: string | null, product = `Shirt ${record}`): StopRow =>
  ({ operation, record, detail: sku === null ? null : JSON.stringify({ rows: [{ ref: `Variant ${record}`, product, sku }] }) })
const card = (names: string[], kind: ProblemKey = 'oversold'): CanCard => ({ kind, next: 'Stop overselling the shirt', sources: names.map(n => ({ n, text: '' })) })

describe('a stop that was done (failure 8)', () => {
  it('says so and offers what is left, once every record listed was stopped', () => {
    const rows = [change(STOP, '1', 'A-1'), change(STOP, '2', 'B-2'), change(STOP, '3', 'C-3'), change(STOP, '4', 'D-4')]
    expect(cardCan(card(['A-1']), READY, rows)).toEqual({ mode: 'agent', label: 'Handle what’s left', text: 'Overselling was already stopped on A-1. What’s left is to count the stock, and hold or tag the orders.' })
    expect(stoppedText(card(['A-1', 'B-2', 'A-1', 'C-3']), rows)).toContain('already stopped on A-1, B-2 and C-3. ')
    expect(stoppedText(card(['A-1', 'B-2', 'C-3', 'D-4']), rows)).toContain('already stopped on everything listed here. ')
    expect(stoppedText(card(['Shirt 1']), rows)).toContain('on Shirt 1. ')
    expect(stoppedText(card(['Linen shirt'], 'defect-batch-cluster'), [{ operation: 'shopify.product.pause_selling', record: '9', detail: '{"rows":[{"ref":"Product 9","product":"Linen shirt"}]}' }]))
      .toBe('Selling was already paused on Linen shirt. What’s left is to check the stock, and hold or tag the orders.')
    // What's left needs no allowed change, only the store.
    expect(cardCan(card(['A-1']), { ...READY, allowed: new Set() }, rows)?.mode).toBe('agent')
    expect(brief(cardCan(card(['A-1']), { ...READY, shopify: { connected: true, paused: true, writes: true } }, rows))).toBe('resume shopify')
  })

  it.each<[string, string[], StopRow[]]>([
    ['one of them never stopped', ['A-1', 'B-2'], [change(STOP, '1', 'A-1')]],
    ['undone since, by an undo that kept no names', ['A-1'], [change(STOP, '1', 'A-1'), change(ALLOW, '1', null)]],
    ['another variant with its SKU sells on', ['A-1'], [change(STOP, '1', 'A-1'), change(ALLOW, '2', 'A-1')]],
    ['the store gave no names', ['A-1'], [change(STOP, '1', null)]],
    ['a title that was cut short', ['Shirt…'], [change(STOP, '1', 'A-1', 'Shirt…')]],
    ['no records listed', [], [change(STOP, '1', 'A-1')]],
    ['a full list may leave one out', Array.from({ length: 10 }, () => 'A-1'), [change(STOP, '1', 'A-1')]],
    ['a pause is no stop to overselling', ['A-1'], [change('shopify.product.pause_selling', '1', 'A-1')]],
  ])('reads as before: %s', (_, names, rows) => {
    expect(cardCan(card(names), READY, rows)).toEqual({ mode: 'agent', label: 'Stop overselling' })
  })

  it('the demo’s card says it in the same words', () => {
    const raw = Object.values(import.meta.glob('../../src/agent/sample-data/today-scenes.json', { query: '?raw', import: 'default', eager: true }))[0] as string
    const { negative } = (JSON.parse(raw) as { scenes: { 'Partly checked': { can: { negative: TodayCan } } } }).scenes['Partly checked'].can
    expect(cardCan(card(['TRJ-M', 'TRJ-L']), READY, [change(STOP, '1', 'TRJ-M'), change(STOP, '2', 'TRJ-L')])).toEqual(negative)
  })

  it('stopped again after an undo counts', () => {
    expect([...stoppedNames([change(STOP, '1', 'A-1'), change(ALLOW, '1', 'A-1'), change(STOP, '1', 'A-1')], STOP, ALLOW)].sort()).toEqual(['A-1', 'Shirt 1'])
  })
})

describe('the permissions the store gave (failure 9)', () => {
  const ALL = ['write_inventory', 'write_products', 'write_third_party_fulfillment_orders']
  it('names the missing one before anyone presses, and the hub’s word outranks an older refusal', () => {
    expect(brief(canDo('oversold', { ...READY, scopes: ['write_inventory'] }))).toBe('permission shopify')
    // Restocking a return's items processes the return, so it needs the returns permission, not the stock one.
    expect(brief(canDo('returns-not-restocked', { ...READY, scopes: ['write_inventory'] }))).toBe('permission shopify')
    expect(canDo('returns-not-restocked', { ...READY, scopes: ['write_inventory'] })).toMatchObject({ step: { text: expect.stringContaining('write_returns') } })
    expect(brief(canDo('returns-not-restocked', { ...READY, scopes: ['write_returns'] }))).toBe('agent')
    expect(brief(canDo('oversold', { ...FACTS.noPermission, scopes: ALL }))).toBe('agent')
  })
  it('without either permission to hold orders the card says so and still starts', () => {
    const allowed = new Set([...OPS, 'shopify.order.hold'])
    const text = (f: Partial<CanFacts>, rows: StopRow[] = []) => { const c = cardCan(card(['A-1']), { ...READY, allowed, ...f }, rows); return c?.mode === 'agent' ? c.text : brief(c) }
    const NO_HOLD = 'Orders can’t be put on hold yet. Add the write_merchant_managed_fulfillment_orders permission to Inhouse’s write app in Shopify and approve it for the store.'
    expect(text({ scopes: ['write_products'] })).toBe(`Stop overselling the shirt. ${NO_HOLD}`)
    expect(text({ scopes: ['write_products'], admins: ['Sam'] })).toContain('Orders can’t be put on hold yet. Ask Sam to add the write_merchant')
    expect(text({ scopes: ['write_products'] }, [change(STOP, '1', 'A-1')])).toMatch(/^Overselling was already stopped on A-1\. .* Orders can’t be put on hold yet\./)
    for (const f of [{ scopes: ALL }, { scopes: null }, { scopes: ['write_products'], allowed: new Set(OPS) }]) expect(text(f)).toBeUndefined()
  })
})

describe('GET /api/today `can`', () => {
  const db = env.DB
  const NOW = Date.parse('2026-06-01T15:00:00Z')
  const HOUR = 3_600_000
  const MEMBER = 'm_can_member'
  /** As the hub lists it: an address, and never a logo of its own. */
  const listed = (over: Record<string, unknown> = {}) => { const { logo: _logo, ...c } = conn('gorgias'); return { ...c, destinations: { mcp: 'https://mcp.gorgias.com/mcp' }, ...over } }
  const hub = (answer: () => Promise<unknown>) => ({ tools: { listTools: async () => ({ ok: true, value: [] }) }, connections: { listConnections: answer } }) as unknown as TodayHub
  const listing = (...entries: unknown[]) => hub(async () => ({ ok: true, value: entries }))

  beforeEach(async () => {
    await db.batch(['today_fixes', 'today_aside', 'today_items', 'tool_calls', 'routine_slots', 'outbox_items', 'outbox_actions', 'permission_ceiling', 'connector_accounts'].map(t => db.prepare(`DELETE FROM ${t}`)))
    await db.batch([
      db.prepare("INSERT INTO connector_accounts (account_id, connector, last_state, last_state_at_ms, connected_at_ms, shop, req_id) VALUES ('shopify:store', 'shopify', 'connected', 1, 1, 'store-a', 'r')"),
      ...OPS.map(o => db.prepare("INSERT INTO permission_ceiling (operation, enabled, per_day_max, updated_at_ms, updated_by) VALUES (?, 1, 10, 1, 'm_system')").bind(o)),
    ])
    const slot = await addSlot({ claimed: NOW - HOUR, kind: 'manual', state: 'ended', ended: NOW - HOUR, text: 'found' })
    for (const key of ['late-orders', 'oversold'] as const) {
      const id = await itemId(key, DAY)
      const item = { id, key, sev: PROBLEM_KINDS[key].sevs[0], area: PROBLEM_KINDS[key].area, title: key, sub: '', cost: null, costNote: '', next: 'Next', found: [], sources: [], since: null, foundAt: { iso: new Date(NOW).toISOString(), ms: NOW }, routineRun: slot.runId }
      await db.prepare('INSERT INTO today_items (id, key, local_date, slot_key, claimed_at_ms, run_id, item_json, created_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(id, key, DAY, slot.key, NOW - HOUR, slot.runId, JSON.stringify(item), NOW - HOUR).run()
    }
  })
  const can = async (h: TodayHub | undefined, admin = true) => {
    const answer = TodayAnswerSchema.parse(await todayStore({ db, ...(h ? { hub: h } : {}) }).read(NOW, admin, MEMBER))
    expect(answer.items).toHaveLength(2)
    const of = async (key: ProblemKey) => brief(answer.can?.[await itemId(key, DAY)] ?? null)
    return [await of('late-orders'), await of('oversold')]
  }
  let n = 0
  const tried = (state: string, atMs: number, result: unknown, items: [string, unknown][] = [], itemArgs = '{}') => {
    const id = `ac_can${++n}`
    return db.batch([
      db.prepare(
        `INSERT INTO outbox_actions (id, rev, state, verdict, origin, via, asked_by, approver, chat_id, account_id, account_gen, operation, policy_rev, scope_json, scope_key,
           args_json, payload_hash, records, units, card_json, result_json, report, final_at_ms, expires_at_ms, kind, items_n, created_at_ms, updated_at_ms)
         VALUES (?, 1, ?, 'exact', 'chat', 'tool', ?, ?, 'c_can', 'shopify:store', 1, 'shopify.product.stop_overselling', 1, '{}', 'k', '{}', ?, 1, 1, '{}', ?, 'tool', ?, 9e15, ?, ?, ?, ?)`,
      ).bind(id, state, MEMBER, MEMBER, id, JSON.stringify(result), atMs, items.length > 0 ? 'batch' : 'single', items.length, atMs, atMs),
      ...items.map(([s, r], i) => db.prepare(`INSERT INTO outbox_items (item_id, action_id, n, chat_id, args_json, payload_hash, line, records, units, state, result_json, created_at_ms, updated_at_ms)
        VALUES (?, ?, ?, 'c_can', ?, ?, 'x', 1, 1, ?, ?, ?, ?)`).bind(`${id}_${i}`, id, i + 1, itemArgs, `${id}_${i}`, s, JSON.stringify(r), atMs, atMs)),
    ])
  }

  it('reads the hub and the stored rows, by the viewer’s role', async () => {
    expect(await can(listing(listed()))).toEqual(['agent', 'agent'])
    expect(await can(listing(listed({ trusted: false })), false)).toEqual(['trust gorgias', 'agent'])
    await db.prepare('UPDATE permission_ceiling SET enabled = 0').run()
    expect(await can(listing())).toEqual(['guide', 'allow shopify'])
    await db.prepare("UPDATE connector_accounts SET last_state = 'disconnected', disconnected_at_ms = 2").run()
    expect(await can(listing(listed()))).toEqual(['reconnect shopify', 'reconnect shopify'])
  })

  it('carries the title the hub gives, and reads the name where an older hub gives none or one it can’t read (failure 7)', async () => {
    const step = async (title: Record<string, unknown>) => {
      const tools = listed().tools.map(t => ({ ...t, mode: 'off', ...title }))
      const c = (await todayStore({ db, hub: listing(listed({ tools })) }).read(NOW, true, MEMBER)).can![await itemId('late-orders', DAY)]!
      return 'step' in c ? c.step.text : brief(c)
    }
    expect(await step({ title: 'Open a ticket' })).toContain('(turn on “Open a ticket” in Plugins > Connectors)')
    expect(await step({})).toContain('(turn on “Create ticket” in Plugins > Connectors)')
    expect(await step({ title: 7 })).toContain('(turn on “Create ticket” in Plugins > Connectors)')
  })

  it('someone else’s own connection never counts; the viewer’s does (failure 6)', async () => {
    expect(await can(listing(listed({ owner: 'm_can_other' })))).toEqual(['guide', 'agent'])
    expect(await can(listing(listed({ owner: MEMBER })))).toEqual(['agent', 'agent'])
  })

  it('opens without the hub’s answer, saying nothing of what it needed (failure 3)', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await can(hub(async () => { throw new Error('down') }))).toEqual(['unknown', 'agent'])
    expect(await can(hub(async () => ({ ok: false, error: { code: 'internal', message: 'x' } })))).toEqual(['unknown', 'agent'])
    expect(log).toHaveBeenCalledTimes(2)
    log.mockRestore()
    expect(await can(listing({ accountId: 'mcp:gorgias', unreadable: 'internal' }))).toEqual(['unknown', 'agent'])
    expect(await can(undefined)).toEqual(['unknown', 'agent'])
  })

  it('believes a missing permission until a later try goes out, a day passes or the store connects again (failure 5)', async () => {
    const MISSING = { missingScope: 'write_products' }
    await tried('failed', NOW - 25 * HOUR, MISSING)
    expect(await can(listing())).toEqual(['guide', 'agent'])
    await tried('failed', NOW - 3 * HOUR, MISSING)
    expect(await can(listing())).toEqual(['guide', 'permission shopify'])
    await tried('failed', NOW - 2.5 * HOUR, null)
    expect(await can(listing())).toEqual(['guide', 'permission shopify'])
    await tried('sent', NOW - 2 * HOUR, { ref: 'x' })
    expect(await can(listing())).toEqual(['guide', 'agent'])
    // A change that went through in part only, marked sent by "Got it": the rest still needs the permission.
    await tried('sent', NOW - 1.5 * HOUR, { part: { did: 'held', holds: ['501'], ...MISSING } })
    expect(await can(listing())).toEqual(['guide', 'permission shopify'])
    await tried('sent', NOW - 1.4 * HOUR, { ref: 'x' })
    await tried('failed', NOW - HOUR, null, [['failed', MISSING], ['failed', MISSING]])
    expect(await can(listing())).toEqual(['guide', 'permission shopify'])
    await db.prepare('UPDATE connector_accounts SET connected_at_ms = ?').bind(NOW - 1000).run()
    expect(await can(listing())).toEqual(['guide', 'agent'])
  })

  const DETAIL = JSON.stringify({ rows: [{ ref: 'Variant 7', product: 'Shirt, M', sku: 'SH-M' }] })
  /** One change of variant 7 to this store, as the outbox keeps it: alone, or as a batch's only item. */
  const sent = async (operation: string, o: { state?: string; atMs: number; shop?: string; item?: boolean; result?: unknown; args?: string }) => {
    const args = o.args ?? '{"variantId":"gid://shopify/ProductVariant/7"}'
    await tried(o.item ? 'sent' : o.state ?? 'sent', o.atMs, o.item ? null : o.result ?? { ref: 'x' }, o.item ? [[o.state ?? 'sent', { ref: 'x' }]] : [], args)
    const id = `ac_can${n}`
    await db.prepare('UPDATE outbox_actions SET operation = ?, scope_json = ?, args_json = ?, detail_json = ? WHERE id = ?').bind(operation, JSON.stringify({ shop: o.shop ?? 'store-a' }), args, o.item ? null : DETAIL, id).run()
    if (o.item) await db.prepare('UPDATE outbox_items SET detail_json = ? WHERE action_id = ?').bind(DETAIL, id).run()
  }
  const label = async (h?: TodayHub) => {
    const c = (await todayStore({ db, ...(h ? { hub: h } : {}) }).read(NOW, true, MEMBER)).can![await itemId('oversold', DAY)]!
    return c.mode === 'needs_setup' ? brief(c) : c.label
  }
  const listing7 = async () => {
    const id = await itemId('oversold', DAY)
    await db.prepare("UPDATE today_items SET item_json = json_set(item_json, '$.sources', json(?)) WHERE id = ?").bind('[{"n":"SH-M","text":"3 below zero"}]', id).run()
  }

  it('the next day’s card knows its stop went out, alone or in a batch, until it may have been undone (failure 8)', async () => {
    await listing7()
    /** The card's button, with the fix's first message told the same. */
    const label = async () => {
      const c = (await todayStore({ db }).read(NOW, true, MEMBER)).can![await itemId('oversold', DAY)]!
      if (c.mode === 'needs_setup') throw new Error(brief(c))
      expect(await stopWasSent(db, { kind: 'oversold', itemId: await itemId('oversold', DAY) }, NOW)).toBe(c.label === 'Handle what’s left')
      return c.label
    }
    await sent(STOP, { state: 'failed', atMs: NOW - 60 * HOUR })
    await sent(STOP, { atMs: NOW - 50 * HOUR, shop: 'store-b' })
    await sent(STOP, { atMs: NOW - 31 * 24 * HOUR })
    expect(await label()).toBe('Stop overselling')
    await sent(STOP, { atMs: NOW - 40 * HOUR })
    expect(await label()).toBe('Handle what’s left')
    await sent(ALLOW, { state: 'failed', atMs: NOW - 30 * HOUR })
    expect(await label()).toBe('Handle what’s left')
    await sent(ALLOW, { state: 'needs_check', atMs: NOW - 20 * HOUR })
    expect(await label()).toBe('Stop overselling')
    await sent(STOP, { atMs: NOW - 10 * HOUR, item: true })
    expect(await label()).toBe('Handle what’s left')
    await sent(ALLOW, { state: 'failed', atMs: NOW - 5 * HOUR, result: { already: true } })
    expect(await label()).toBe('Stop overselling')
    expect(await stopWasSent(db, { kind: 'late-orders', itemId: await itemId('late-orders', DAY) }, NOW)).toBe(false)
  })

  /** Gives the newest action an id that sorts before the others', as a random id may: no read may go by it. */
  const sortFirst = (id: string) => db.prepare('UPDATE outbox_actions SET id = ? WHERE id = ?').bind(id, `ac_can${n}`).run()

  it('a stop and its undo at one time count in the order they were made (failure 8)', async () => {
    await listing7()
    await sent(STOP, { atMs: NOW - 4 * HOUR })
    await sent(ALLOW, { atMs: NOW - 4 * HOUR })
    await sortFirst('ac_a2')
    expect(await label()).toBe('Stop overselling')
    await sent(ALLOW, { atMs: NOW - 3 * HOUR })
    await sent(STOP, { atMs: NOW - 3 * HOUR })
    await sortFirst('ac_a1')
    expect(await label()).toBe('Handle what’s left')
    // One in a batch and one alone too.
    await sent(STOP, { atMs: NOW - 2 * HOUR, item: true })
    await sent(ALLOW, { atMs: NOW - 2 * HOUR })
    expect(await label()).toBe('Stop overselling')
  })

  it('of two permissions refused at one time, the first asked for is named', async () => {
    await tried('failed', NOW - HOUR, { missingScope: 'write_products' })
    await tried('failed', NOW - HOUR, { missingScope: 'write_inventory' })
    await sortFirst('ac_a1')
    const c = (await todayStore({ db }).read(NOW, true, MEMBER)).can![await itemId('oversold', DAY)]!
    expect('step' in c && c.step.text).toContain('write_products')
  })

  it('a returns card says units were already added by an earlier fix, since the store still lists the return after it', async () => {
    const kind = 'returns-not-restocked'
    const id = await itemId(kind, DAY)
    await db.prepare(`INSERT INTO today_items (id, key, local_date, slot_key, claimed_at_ms, run_id, item_json, created_at_ms)
      SELECT ?, ?, local_date, slot_key, claimed_at_ms, run_id, json_set(item_json, '$.id', ?, '$.key', ?, '$.area', 'Stock'), created_at_ms FROM today_items WHERE key = 'oversold'`).bind(id, kind, id, kind).run()
    const text = async () => { const c = (await todayStore({ db }).read(NOW, true, MEMBER)).can![id]!; return c.mode === 'agent' ? c.text : brief(c) }
    const restock = async (quantity: number, o: { atMs: number; state?: string; shop?: string; item?: boolean }) =>
      sent('shopify.inventory.restock', { ...o, args: JSON.stringify({ inventoryItemId: 'gid://shopify/InventoryItem/7', locationId: 'gid://shopify/Location/1', quantity, reason: 'restock' }) })
    // A person's own restock in an ordinary task is no fix of these returns.
    await restock(9, { atMs: NOW - 5 * HOUR })
    expect(await text()).toBeUndefined()
    await db.prepare("INSERT OR IGNORE INTO members (id, kind, role, status, name, created_at_ms) VALUES (?, 'person', 'member', 'active', 'Mo', 1)").bind(MEMBER).run()
    await db.prepare("INSERT INTO today_fixes (id, kind, item_id, chat_id, started_by, started_at_ms, closed_at_ms, outcome, line) VALUES ('fx_can', ?, ?, 'c_can', ?, 1, 2, 'done', '1 change done.')").bind(kind, id, MEMBER).run()
    await db.prepare('DELETE FROM outbox_actions').run()
    await restock(9, { atMs: NOW - 5 * HOUR, state: 'failed' })
    await restock(9, { atMs: NOW - 5 * HOUR, shop: 'store-b' })
    await restock(9, { atMs: NOW - 31 * 24 * HOUR })
    expect(await text()).toBeUndefined()
    await restock(4, { atMs: NOW - 4 * HOUR })
    await restock(2, { atMs: NOW - 3 * HOUR, item: true })
    // The fix's first message names the same ones, newest first.
    const of = { item: 'gid://shopify/InventoryItem/7', location: 'gid://shopify/Location/1', unclear: false }
    expect(await restocksBefore(db, kind, NOW)).toEqual([{ ...of, units: 2, atMs: NOW - 3 * HOUR }, { ...of, units: 4, atMs: NOW - 4 * HOUR }])
    expect(await restocksBefore(db, 'oversold', NOW)).toEqual([])
    expect(await text()).toBe('Inhouse already added 6 units to stock in a fix of this. Shopify keeps listing those returns, and processing one puts its units in stock again. For units already added, process the return in Shopify without restocking.')
  })

  it('a restock whose outcome is unclear may have added its units too, so the returns card says so', async () => {
    const kind = 'returns-not-restocked'
    const id = await itemId(kind, DAY)
    await db.prepare(`INSERT INTO today_items (id, key, local_date, slot_key, claimed_at_ms, run_id, item_json, created_at_ms)
      SELECT ?, ?, local_date, slot_key, claimed_at_ms, run_id, json_set(item_json, '$.id', ?, '$.key', ?, '$.area', 'Stock'), created_at_ms FROM today_items WHERE key = 'oversold'`).bind(id, kind, id, kind).run()
    await db.prepare("INSERT OR IGNORE INTO members (id, kind, role, status, name, created_at_ms) VALUES (?, 'person', 'member', 'active', 'Mo', 1)").bind(MEMBER).run()
    await db.prepare("INSERT INTO today_fixes (id, kind, item_id, chat_id, started_by, started_at_ms, closed_at_ms, outcome, line) VALUES ('fx_can', ?, ?, 'c_can', ?, 1, 2, 'done', '1 change done.')").bind(kind, id, MEMBER).run()
    const text = async () => { const c = (await todayStore({ db }).read(NOW, true, MEMBER)).can![id]!; return c.mode === 'agent' ? c.text : brief(c) }
    const restock = (quantity: number, state: string) => sent('shopify.inventory.restock', { atMs: NOW - HOUR, state, args: JSON.stringify({ inventoryItemId: 'gid://shopify/InventoryItem/7', locationId: 'gid://shopify/Location/1', quantity, reason: 'restock' }) })
    await restock(1, 'needs_check')
    expect(await restocksBefore(db, kind, NOW)).toMatchObject([{ units: 1, unclear: true }])
    expect(await text()).toMatch(/^Inhouse may have added 1 unit to stock in a fix of this\. Shopify keeps/)
    await restock(4, 'sent')
    expect(await text()).toMatch(/^Inhouse already added 4 units to stock in a fix of this, and may have added 1 more\. Shopify keeps/)
  })

  it('asks the hub which permissions the store gave; one that can’t say leaves the newest refusal to speak (failure 9)', async () => {
    const accounts = (listAccounts: () => Promise<unknown>) => ({ ...listing(), accounts: { listAccounts } }) as unknown as TodayHub
    const giving = (writeScopes?: string[]) => accounts(async () => ({ ok: true, value: [{ accountId: 'shopify:store', ...(writeScopes ? { writeScopes } : {}) }] }))
    expect(await label(giving(['write_orders']))).toBe('permission shopify')
    await tried('failed', NOW - HOUR, { missingScope: 'write_products' })
    expect(await label(giving(['write_products']))).toBe('Stop overselling')
    expect(await label(giving())).toBe('permission shopify')
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await label(accounts(async () => { throw new Error('down') }))).toBe('permission shopify')
    expect(log).toHaveBeenCalledTimes(1)
    log.mockRestore()
  })
})

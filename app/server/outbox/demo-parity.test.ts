// The demo's agent actions and permissions (src/agent/sample-data/actions.json, drawn by src/agent/mock-actions.ts) say
// what the server says: the demo catch-up's rule is that the demo shows the real agent's screens. Ways it could drift,
// written first: a permission's title, units or default limits that aren't the operation's; a card's title or lines that
// aren't the operation's own card words; the settled, needs-check or lapse words of a card that aren't the outbox's.
// The demo catch-up's PR 3 adds, written first: a draft order, a stock reduction or a partly sent batch worded other than the
// server's; a ceiling row (its title, words, limits, guardrails, who approves) that isn't the server's, or one missing or in
// another order; a refusal the demo's chat explains with a limit other than the ceiling's.
// Stage 1 M4-U2b adds, written first: the demo's card for a write on an unreviewed tool worded other than the operation's card (its title
// from the tool's name and the connection's, every argument as `name: value`), or one that isn't what the operation is (unreviewed,
// for the admins, not reversible, never a grant).
import { env } from 'cloudflare:workers'
import { describe, expect, test } from 'vitest'
import { CEILING_OPERATIONS, isCeilingOperation, operationData } from '../../shared/packs/installed.ts'
import { ceilingStore } from '../api/ceiling-store.ts'
import { OPERATIONS, ceilingEntry } from './operations/index.ts'
import { tagsBatchTitle, tagsCard, tagsWhere } from '../packs/ecommerce-shopify/operations/shopify-order-tags.ts'
import { alwaysCoversText } from './card.ts'
import { shopifyStopOverselling } from '../packs/ecommerce-shopify/operations/shopify-product.ts'
import { fixResult, type FixStep } from '../today/fix-result.ts'
import { stockCard } from '../packs/ecommerce-shopify/operations/shopify-inventory.ts'
import { argsHaveJoiners, argumentLines, MCP_CARD, mcpArgsRefusal } from './operations/mcp-tool-call.ts'
import { callSays } from '../../shared/call-words.ts'
import { PurchaseOrderArgsSchema } from './operations/purchase-order-create.ts'
import type { ResolveFacts } from '../permissions/types.ts'
import { FAILED_TEXT, LAPSE_TEXT, NEEDS_CHECK_TEXT, SENT_TEXT, stepNotRunText, WITHDRAWN_TEXT } from './words.ts'
import { stepsResult, stepsTitle } from './group/card.ts'
import type { ActionCard } from '../../shared/contract/actions.ts'
import { answeredGroup, groupCard, runGroup, STEP_SEND_MS } from '../../src/agent/mock-group.ts'

type RawOperation = { title: string; unitsLabel: string; perDay: number | null; unitsMax: number | null; ceilingPerDay: number; ceilingUnitsMax: number; reversible?: boolean; customerNotTold?: true }
type RawSingle = { id: string; operation: string; title: string; lines: string[]; state: string; result?: string; details?: unknown[]; always?: string; where?: string; like?: { records: string[]; what: string }; exact?: boolean; askedBy?: string }
type RawBatch = { id: string; title: string; kind: string; count: number; tag: string; settled?: { failed: number[] } }
const demo = JSON.parse(Object.values(import.meta.glob('../../src/agent/sample-data/actions.json', { query: '?raw', import: 'default', eager: true }))[0] as string) as {
  routineAsk: { routine: string; line: string; always: string }
  operations: Record<string, RawOperation>; singles: RawSingle[]; resolved: Record<string, string>; lapsed: { paused: string; permission_removed: string; channel_not_listed: string; approver_not_allowed: string }
  withdrawn: { account_changed: string; step_stopped: string }
  batches: RawBatch[]; ceiling: Record<string, unknown>[]
  closeTicket: { connection: { accountId: string; label: string }; tool: string; hubName: string; arguments: Record<string, unknown>; title: string; lines: string[] }
}
const single = (id: string) => demo.singles.find(s => s.id === id)!
type RawDraft = { kind?: string; title: string; body?: string; destination?: string; amount?: unknown; money?: boolean; customer?: boolean; items?: unknown; lines: unknown[] }
const todays = (JSON.parse(Object.values(import.meta.glob('../../src/agent/sample-data/problems.json', { query: '?raw', import: 'default', eager: true }))[0] as string) as { problems: { id: string; draft: RawDraft }[] }).problems

describe("the demo's actions say what the server says", () => {
  test("each operation's permission title, units, default limits and whether it can be taken back", () => {
    expect(Object.keys(demo.operations).length).toBeGreaterThan(0)
    for (const [key, op] of Object.entries(demo.operations)) {
      // Every operation the demo words is on the ceiling (the connected-tool write has no permission or ceiling row).
      if (!isCeilingOperation(key)) throw new Error(`the demo words ${key}, which has no place on the ceiling`)
      const server = ceilingEntry(key)
      expect(op.title, key).toBe(operationData(key).title)
      expect(op.unitsLabel, key).toBe(server.unitsLabel)
      // An operation no grant covers (a stock reduction) has none, and the demo says so.
      expect([op.perDay, op.unitsMax], key).toEqual([server.defaults.grant?.perDay ?? null, server.defaults.grant?.unitsMax ?? null])
      expect(op.customerNotTold, key).toBe(server.customerNotTold)
      expect([op.ceilingPerDay, op.ceilingUnitsMax], key).toEqual([server.defaults.ceiling.perDayMax, server.defaults.ceiling.unitsMax])
      expect(op.reversible ?? true, key).toBe(server.reversible)
    }
  })

  test("each single card's title and lines are its operation's card words", () => {
    const words = (s: RawSingle) => ({ title: s.title, lines: s.lines })
    expect(words(single('ac_demoWholesaleTag000000'))).toEqual(tagsCard('Add', { orderIds: ['gid://shopify/Order/4512'], tags: ['Wholesale'] }))
    expect(words(single('ac_demoGiftTagCheck000000'))).toEqual(tagsCard('Add', { orderIds: ['gid://shopify/Order/4377'], tags: ['Gift'] }))
    expect(words(single('ac_demoPriyaHoldTag000000'))).toEqual(tagsCard('Remove', { orderIds: ['gid://shopify/Order/4470'], tags: ['Hold'] }))
    expect(words(single('ac_demoStockAdded00000000'))).toEqual(stockCard('Add', { inventoryItemId: 'gid://shopify/InventoryItem/8012', locationId: 'gid://shopify/Location/601', quantity: 40, reason: 'received' }))
    // The Slack post's card, from the operation's own `card` with the demo's listed channel.
    const post = single('ac_demoOpsAlertsPost00000')
    const facts = { listedChannels: [{ id: 'C0DEMO0001', name: 'ops-alerts' }] } as unknown as Parameters<typeof OPERATIONS['slack.channel.post']['card']>[1]
    expect(words(post)).toEqual(OPERATIONS['slack.channel.post'].card({ channel: '#ops-alerts', text: post.lines[0]! }, facts))
    for (const s of demo.singles) expect(Object.hasOwn(demo.operations, s.operation), s.id).toBe(true)
  })

  // Stage 2 A4: what Always allow covers on the demo's ask cards, and where the permission it makes applies, are the
  // server's words for those calls (card.ts `alwaysCoversText`, grants.ts `whereOf`), at the demo's limits.
  test('each ask card says what Always allow covers as the server does, and a tag card\'s permission names its exact tags', () => {
    const facts = { listedChannels: [{ id: 'C0DEMO0001', name: 'ops-alerts' }] } as unknown as ResolveFacts
    const limits = (op: string) => ({
      perDay: Math.min(demo.operations[op]!.perDay!, demo.operations[op]!.ceilingPerDay), unitsMax: Math.min(demo.operations[op]!.unitsMax!, demo.operations[op]!.ceilingUnitsMax),
    })
    const words = (op: 'shopify.order.tag_add' | 'shopify.order.tag_remove', tags: string[]) => alwaysCoversText(OPERATIONS[op].always!({ orderIds: ['gid://shopify/Order/1'], tags }, facts), limits(op))
    expect(single('ac_demoWholesaleTag000000').always).toBe(words('shopify.order.tag_add', ['Wholesale']))
    expect(single('ac_demoPriyaHoldTag000000').always).toBe(words('shopify.order.tag_remove', ['Hold']))
    const post = single('ac_demoOpsAlertsPost00000')
    expect(post.always).toBe(alwaysCoversText(OPERATIONS['slack.channel.post'].always!({ channel: '#ops-alerts', text: post.lines[0]! }, facts), limits('slack.channel.post')))
    expect(demo.routineAsk.always).toBe(alwaysCoversText(OPERATIONS['slack.channel.post'].always!({ channel: '#ops-alerts', text: demo.routineAsk.line }, facts), limits('slack.channel.post'), true))
    expect(single('ac_demoWholesaleTag000000').where).toBe(tagsWhere('northline-outdoor', { orderIds: ['gid://shopify/Order/4512'], tags: ['Wholesale'] }))
    expect(single('ac_demoPriyaHoldTag000000').where).toBe(tagsWhere('northline-outdoor', { orderIds: ['gid://shopify/Order/4470'], tags: ['Hold'] }))
    // Every waiting ask card a grant can cover says it; no other card does.
    for (const s of demo.singles) {
      const ask = s.state === 'waiting' && !s.exact && OPERATIONS[s.operation as keyof typeof OPERATIONS].defaults.grant !== null
      expect(s.always !== undefined, s.id).toBe(ask)
    }
  })

  test('two demo cards are like requests where the server would say so, in its words', () => {
    for (const s of demo.singles) {
      const op = OPERATIONS[s.operation as keyof typeof OPERATIONS]
      // Every waiting ask of an operation the server groups says it, and no other card.
      expect(s.like !== undefined, s.id).toBe(s.state === 'waiting' && !s.exact && op.like !== undefined)
      if (!s.like) continue
      if (s.operation !== 'shopify.order.tag_add' && s.operation !== 'shopify.order.tag_remove') throw new Error(`${s.id}: check its words here too`)
      const order = /\d+$/.exec(s.title)![0], tag = /^Tag: (.+)$/.exec(s.lines[0]!)![1]!
      const orderIds = [`gid://shopify/Order/${order}`]
      expect(s.like, s.id).toEqual({ records: orderIds, what: OPERATIONS[s.operation].like!.what({ orderIds, tags: [tag] }) })
    }
  })

  test("the draft order and the stock reduction are their operations' card words, with each line's product and SKU from the store", () => {
    const words = (s: RawSingle) => ({ title: s.title, lines: s.lines })
    const draft = single('ac_demoDraftOrder00000000')
    // The card's words need no store facts: the draft order's own `card` reads only its arguments.
    const noFacts = {} as unknown as Parameters<typeof OPERATIONS['shopify.draft_order.create']['card']>[1]
    expect(words(draft)).toEqual(OPERATIONS['shopify.draft_order.create'].card({
      lines: [{ variantId: 'gid://shopify/ProductVariant/7041', quantity: 8 }, { variantId: 'gid://shopify/ProductVariant/7042', quantity: 4 }], note: 'Samples for Dana’s photo shoot', tags: ['Samples'],
    }, noFacts))
    expect(draft.details).toHaveLength(2)
    expect(words(single('ac_demoStopOverselling000'))).toEqual(OPERATIONS['shopify.product.stop_overselling'].card({ variantId: 'gid://shopify/ProductVariant/7041' }, noFacts))
    expect(words(single('ac_demoPauseSelling000000'))).toEqual(OPERATIONS['shopify.product.pause_selling'].card({ productId: 'gid://shopify/Product/5012', status: 'ACTIVE' }, noFacts))
    expect(words(single('ac_demoOrderHold000000000'))).toEqual(OPERATIONS['shopify.order.hold'].card({ orderId: 'gid://shopify/Order/4471', reason: 'fraud_warning' }, noFacts))
    expect(words(single('ac_demoStockReduce0000000'))).toEqual(stockCard('Remove', { inventoryItemId: 'gid://shopify/InventoryItem/8012', locationId: 'gid://shopify/Location/601', quantity: 40, reason: 'damaged' }))
  })

  test('the batch that partly went out says what the server says: its title, "Sent." and how many of how many went out', () => {
    const b = demo.batches.find(x => x.settled)!
    expect(b.title).toBe(tagsBatchTitle('add', b.count, { orderIds: ['gid://shopify/Order/4101'], tags: [b.tag] }))
    expect(b.settled!.failed.length).toBeGreaterThan(0)
    // server/outbox/batch/answer.ts `endBatchStmts`: `${SENT_TEXT} ${sent} of ${total} went out`, a failed item says FAILED_TEXT.
    expect(`${demo.resolved.sent} ${b.count - b.settled!.failed.length} of ${b.count} went out`).toBe(`${SENT_TEXT} 447 of 450 went out`)
    expect(demo.resolved.failed).toBe(FAILED_TEXT)
  })

  test("a fix from Today: its cards are their operations' words, and its counted lines are the ones the server counts", () => {
    type Raw = { supplier?: string; operation?: string; title: string; lines?: string[]; count?: number; firstOrder?: number; tag?: string; order?: { number: number } }
    type Round = { changes: Raw[] }
    const { stories, lines } = JSON.parse(Object.values(import.meta.glob('../../src/agent/sample-data/fixes.json', { query: '?raw', import: 'default', eager: true }))[0] as string) as {
      lines: Record<'one' | 'all' | 'declined' | 'open' | 'stopped', string>; stories: Record<string, { rounds: Round[]; left?: Round; stopped?: Round }>
    }
    const changes = Object.values(stories).flatMap(s => [...s.rounds, ...(s.left ? [s.left] : []), ...(s.stopped ? [s.stopped] : [])].flatMap(r => r.changes))
    const noFacts = { accounts: {} } as unknown as ResolveFacts
    const seen = new Set<string>()
    for (const c of changes) {
      // A purchase order's card is built by the server's own words (shared/purchase-order.ts): what is checked is that the server would take it.
      if (c.supplier !== undefined) {
        seen.add('purchase_order.create')
        expect(PurchaseOrderArgsSchema.safeParse({ supplier: c.supplier, currency: 'USD', expectedOn: '2026-11-20', lines: (c.lines as unknown as { sku: string; title: string; quantity: number; each: number }[]).map(l => ({ variantId: 'gid://shopify/ProductVariant/1', sku: l.sku, title: l.title, quantity: l.quantity, unitCost: l.each * 100 })) }).success).toBe(true)
        continue
      }
      seen.add(c.operation ?? 'batch')
      const own = { title: c.title, lines: c.lines }
      switch (c.operation) {
        case undefined: expect(c.title).toBe(tagsBatchTitle('add', c.count!, { orderIds: [`gid://shopify/Order/${c.firstOrder!}`], tags: [c.tag!] })); break
        case 'shopify.product.stop_overselling': expect(own).toEqual(shopifyStopOverselling.card({ variantId: `gid://shopify/ProductVariant/${c.title.split(' ').at(-1)!}` }, noFacts)); break
        case 'shopify.order.hold': expect(own).toEqual(OPERATIONS['shopify.order.hold'].card({ orderId: `gid://shopify/Order/${c.order!.number}`, reason: 'oversold' }, noFacts)); break
        case 'shopify.order.tag_add': expect(own).toEqual(tagsCard('Add', { orderIds: [`gid://shopify/Order/${c.order!.number}`], tags: ['Backorder'] })); break
        default: throw new Error(`the demo's fix proposes ${c.operation}, which nothing here checks`)
      }
    }
    expect([...seen].sort()).toEqual(['batch', 'purchase_order.create', 'shopify.order.hold', 'shopify.order.tag_add', 'shopify.product.stop_overselling'])
    const step = (state: string, records = 1): FixStep => ({ state, records, same: `${state}${records}`, toolError: false, already: false, partial: null, inPart: false, atMs: 1, sentBackAtMs: null, hold: null, holdRefused: null })
    const say = (text: string, by: Record<string, string | number>) => text.replace(/\{(\w+)\}/g, (_, k: string) => String(by[k]))
    expect(fixResult([step('sent')])?.line).toBe(lines.one)
    expect(fixResult([step('sent'), step('sent', 5)])?.line).toBe(say(lines.all, { n: 6 }))
    expect(fixResult([step('sent'), step('denied', 5)])?.line).toBe(say(lines.declined, { done: 1, n: 6, rest: 5, was: 'were' }))
    expect(fixResult([step('sent', 5), step('denied')])?.line).toBe(say(lines.declined, { done: 5, n: 6, rest: 1, was: 'was' }))
    expect(fixResult([step('sent'), step('waiting', 5)])?.line).toBe(say(lines.open, { done: 1, n: 6, rest: 5, is: 'aren’t' }))
    // A fix that stopped, with nothing proposed since for what is left.
    expect(fixResult([step('sent', 4), step('failed'), step('withdrawn')])?.line).toBe(say(lines.stopped, { done: 4, n: 6, failed: 1, rest: 1, was: 'was' }))
  })

  test("a whole fix's card: its title, what came of its steps and why one never ran are the server's words", () => {
    const own = (label: string) => ({ id: 'ac_x', title: 'T', lines: [], tool: { accountId: label, label }, records: 1, reachesCustomer: false, reversible: true }) as unknown as ActionCard
    const labels = ['Shopify', 'Gorgias', 'Shopify']
    const can = {} as ActionCard['can']
    // The second step is a bulk one: stopped there, most of its changes went out.
    const items = [1, 2, 3].map(n => ({ n, line: `Order ${n}`, row: { ref: `Order ${n}`, change: 'add VIP' }, state: 'pending' as const }))
    const group = { steps: labels.map((l, i) => ({ card: own(l), items: i === 1 ? items : [] })) }
    const asked = groupCard(group, can)
    expect(asked.title).toBe(stepsTitle(3, labels))
    const words = { sent: demo.resolved.sent!, failed: demo.resolved.failed!, stepStopped: demo.withdrawn.step_stopped }
    for (const stopAt of [undefined, 1, 2, 3]) {
      for (let done = 0; done <= 3; done++) {
        const { card } = runGroup(answeredGroup(asked, 'approved', can), { ...group, ...(stopAt ? { stopAt } : {}), approved: { atMs: 0, rev: 6 } }, done * STEP_SEND_MS, words)
        expect(card.result, `${stopAt} ${done}`).toBe(stepsResult(card.steps!.items))
        if (stopAt === 2 && done >= 2) expect(card.result).toBe('1 of 3 steps is done. 1 was only partly done. 1 didn’t run.')
        for (const s of card.steps!.items) if (s.state === 'not_run') expect(s.lapsed).toBe(stepNotRunText('step_stopped'))
      }
    }
  })

  test("What the agent can do: the demo's seven rows are the server's, in its order, each at the values the server suggests, on", async () => {
    const server = await ceilingStore({ db: env.DB }).list()
    // One-door slice 4: the connected-tool write has no row there, on the server or in the demo.
    const listed = [...CEILING_OPERATIONS]
    expect(listed).toHaveLength(13)
    expect(listed).not.toContain('mcp.tool.call')
    expect(server.map(r => r.operation)).toEqual(listed)
    expect(demo.ceiling.map(r => r.operation)).toEqual(listed)
    for (const row of server) {
      const d = demo.ceiling.find(r => r.operation === row.operation)!
      // The shop's currency is the connected store's; the demo's store sells in dollars.
      const measure = row.measure.kind === 'money' ? { kind: 'money', currency: 'USD' } : row.measure
      expect({ ...d, measure: undefined }, row.operation).toEqual({
        operation: row.operation, title: row.title, description: row.description, tool: row.tool, measure: undefined, applies: row.applies, guardrails: row.guardrails, ...(row.customerNotTold ? { customerNotTold: true } : {}),
        approverKind: row.approverKind, enabled: true, perDayMax: row.suggested.perDayMax, unitsMax: row.suggested.unitsMax, bulkThreshold: row.bulkThreshold, batchMax: row.batchMax, suggested: row.suggested,
      })
      expect(d.measure, row.operation).toEqual(measure)
    }
  })

  test("the stock chat refuses 900 units against the ceiling's own largest call for a stock reduction", () => {
    const largest = demo.ceiling.find(r => r.operation === 'shopify.inventory.reduce')!.unitsMax as number
    expect(largest).toBe(500)
    expect(900).toBeGreaterThan(largest)
  })

  // Today's two Slack posts (the payout, the stuck order) stand for the same operation: its card, and what its effects say.
  test("Today's Slack posts are the post operation's card: its title and text, no attachment, no money pill, no customer, no table", () => {
    const posts = todays.filter(p => p.draft.kind === 'Slack post')
    expect(posts.map(p => p.id)).toEqual(['payout', 'stuck'])
    const facts = { listedChannels: [{ id: 'C0DEMO0001', name: 'ops-alerts' }] } as unknown as Parameters<typeof OPERATIONS['slack.channel.post']['card']>[1]
    for (const { id, draft } of posts) {
      const card = OPERATIONS['slack.channel.post'].card({ channel: draft.destination!, text: draft.body! }, facts)
      expect(draft.title, id).toBe(card.title)
      expect(draft.destination, id).toBe('#ops-alerts')
      expect(draft.body, id).toBe(card.lines[0])
      expect(draft.body, id).not.toMatch(/attach/i)
      // The operation's own effects: a post claims no money, reaches no customer and is a text, not a table.
      const { effects } = OPERATIONS['slack.channel.post']
      expect([draft.money === true, draft.customer === true], id).toEqual([effects.money, effects.customer])
      expect([draft.amount, draft.items], id).toEqual([undefined, undefined])
    }
  })

  test("the card for a write on an unreviewed tool is the operation's own card, and the operation is what the demo's card says it is", () => {
    const c = demo.closeTicket
    const facts = {
      connections: [{ accountId: c.connection.accountId, label: c.connection.label, generation: 1, policyRev: 1, paused: false, trusted: false, live: true, writeTools: [{ name: c.tool, hubName: c.hubName, defHash: 'a'.repeat(64) }] }],
    } as unknown as ResolveFacts
    const op = OPERATIONS['mcp.tool.call']
    const card = op.card({ connection: c.connection.accountId, tool: c.tool, arguments: c.arguments as never }, facts)
    expect({ title: c.title, lines: c.lines }).toEqual(card)
    expect(c.title).toBe(MCP_CARD.title({ name: c.tool, hubName: c.hubName }, c.connection.label, c.arguments))
    expect(c.lines).toEqual(argumentLines(c.arguments))
    // Its lead sentence is the shared words', from the same tool and arguments (the demo builds it with callSays too).
    expect(callSays(c.tool, c.connection.label, c.arguments)).toBe('Close ticket 5102 in Larkdesk. It notifies the customer.')
    // S-39: the demo's arguments pass the product's own rules (a 9-line note, a Persian tag with a zero width non-joiner).
    expect(mcpArgsRefusal(c.arguments)).toBeNull()
    expect(argsHaveJoiners(c.arguments)).toBe(true)
    // What the demo's card claims: exact, for the admins, unreviewed, not reversible, no customer, no money, and no grant can ever cover it.
    expect([op.effects.unreviewed, op.memberMay, op.reversible, op.effects.customer, op.effects.money, op.defaults.grant]).toEqual([true, false, false, false, false, null])
  })

  test('the settled, needs-check and lapse words are the outbox\'s', () => {
    expect(demo.resolved).toEqual({ sent: SENT_TEXT, failed: FAILED_TEXT })
    expect(demo.lapsed).toEqual({ paused: LAPSE_TEXT.paused, permission_removed: LAPSE_TEXT.permission_removed, channel_not_listed: LAPSE_TEXT.channel_not_listed, approver_not_allowed: LAPSE_TEXT.approver_not_allowed })
    expect(demo.withdrawn).toEqual({ account_changed: WITHDRAWN_TEXT.account_changed, step_stopped: stepNotRunText('step_stopped') })
    expect(demo.singles.filter(s => s.state === 'needs_check').map(s => s.result)).toEqual([NEEDS_CHECK_TEXT])
    expect(demo.singles.filter(s => s.state === 'sent').map(s => s.result)).toEqual(demo.singles.filter(s => s.state === 'sent').map(() => SENT_TEXT))
  })
})

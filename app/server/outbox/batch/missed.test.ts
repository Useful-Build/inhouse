// What the agent reads of a batch with items that didn't go out, on real D1. Ways it can fail, written down first:
//  1. the agent reads only the count, so it can't say which orders to look at;
//  2. a long list is read out whole;
//  3. a batch with everything gone out reads differently than it did.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { resumeFacts } from '../../do/brand-agent/asks.ts'
import { cardWords } from '../../egress/action-words.ts'
import { approvalHandlers } from '../../mcp/tools/approvals/index.ts'
import { ceiling } from '../../permissions/test-support.ts'
import { ACTION_TEXTS } from '../../prompt/actions.ts'
import { ASKER, fresh, outbox, requestCtx, rowOf, tagArgs, world } from '../test-support.ts'
import type { OutboxRequestResult } from '../types.ts'
import { missedText, MISSED_NAMED_MAX } from '../words.ts'
import { batchMissed } from './answer.ts'
import { itemHub, pass } from './test-support.ts'
import type { ItemMode } from './test-support.ts'

const db = env.DB
const T0 = 1_800_000_000_000
let now = T0
const clock = () => now
const ME = { memberId: ASKER, role: 'member' as const }

beforeEach(async () => {
  now = T0
  await world(db)
  await ceiling(db, 'shopify.order.tag_add', { enabled: true, perDayMax: 50, loweredRev: 1, unitsMax: 100 })
})

/** Five waiting single cards, then 11 collected calls (orders 101 to 111), approved whole and sent. */
async function sentBatch(mode: (order: number) => ItemMode) {
  const ask = (order: number) =>
    outbox(db, clock).request(requestCtx({ nowMs: now }), { operation: 'shopify.order.tag_add', args: tagArgs(order) }, { mode: 'tool' })
  for (let k = 1; k <= 5; k++) expect((await ask(k)).outcome).toBe('waiting')
  let last: OutboxRequestResult | null = null
  for (let k = 101; k <= 111; k++) last = await ask(k)
  if (!last || last.outcome !== 'collected') throw new Error('expected a collected call')
  const a = await outbox(db, clock).answer(ME, last.action.id, { choice: 'approve', ifRev: last.action.rev, upTo: 11, totals: { records: 11, units: 11 } })
  if (!('action' in a)) throw new Error(`answer refused: ${a.refused.code}`)
  now += 10_000
  await pass(db, a.action.id, { nowMs: now, hub: itemHub(db, req => mode(100 + req.item!.n)).gateway })
  return (await rowOf(db, a.action.id))!
}

/** Five waiting calls of other records, then these collected, approved and sent; `mode` answers each by its place. */
async function sentCalls(operation: 'shopify.order.tag_add' | 'shopify.inventory.restock' | 'shopify.draft_order.create', calls: readonly Record<string, unknown>[], mode: (n: number) => ItemMode) {
  await ceiling(db, operation, { enabled: true, perDayMax: 50, loweredRev: 1, unitsMax: 100 })
  const ask = (args: Record<string, unknown>) => outbox(db, clock).request(requestCtx({ nowMs: now }), { operation, args }, { mode: 'tool' })
  const filler = (k: number) => operation === 'shopify.order.tag_add' ? tagArgs(k)
    : operation === 'shopify.inventory.restock' ? { inventoryItemId: `gid://shopify/InventoryItem/${k}`, locationId: 'gid://shopify/Location/1', quantity: 1 }
      : { lines: [{ variantId: `gid://shopify/ProductVariant/${k}`, quantity: 1 }] }
  for (let k = 1; k <= 5; k++) expect((await ask(filler(k))).outcome).toBe('waiting')
  let last: OutboxRequestResult | null = null
  for (const c of calls) last = await ask(c)
  if (!last || last.outcome !== 'collected') throw new Error(`expected a collected call, got ${last?.outcome}`)
  const upTo = calls.length
  const units = await db.prepare('SELECT SUM(records) AS records, SUM(units) AS units FROM outbox_items WHERE action_id = ?').bind(last.action.id).first<{ records: number; units: number }>()
  const a = await outbox(db, clock).answer(ME, last.action.id, { choice: 'approve', ifRev: last.action.rev, upTo, totals: units! })
  if (!('action' in a)) throw new Error(`answer refused: ${a.refused.code}`)
  now += 10_000
  await pass(db, a.action.id, { nowMs: now, hub: itemHub(db, req => mode(req.item!.n)).gateway })
  return (await rowOf(db, a.action.id))!
}

/** The resume turn, the waiting turn and `approval_get`. */
async function told(row: Awaited<ReturnType<typeof sentBatch>>): Promise<string[]> {
  const resume = ACTION_TEXTS.result({ title: 'Tag', lines: [], state: row.state, ...resumeFacts(row, ASKER, await batchMissed(db, row)), laterWait: false })
  const get = approvalHandlers(() => null).approval_get!
  const r = await get.call({ approval_id: row.id }, { memberId: ASKER, chatId: row.chat_id!, runId: 'r_missed', turnId: 't_missed', nowMs: now, requestId: fresh('req') }, { db })
  return [resume, await cardWords(db, row, 'Asker', false), r.content[0].text]
}

describe("a batch's words to the agent name what didn't go out", () => {
  it('11 orders, 2 refused: each text names both', async () => {
    const row = await sentBatch(order => (order === 103 || order === 107 ? 'no' : 'ok'))
    for (const text of await told(row)) {
      expect(text).toContain('9 of 11 went out')
      expect(text).toContain('Orders 103, 107 didn’t go out.')
    }
  })

  it('all sent: no list is added', async () => {
    const row = await sentBatch(() => 'ok')
    expect(await batchMissed(db, row)).toBeNull()
    const [resume, waiting, got] = await told(row)
    expect(resume).not.toMatch(/didn’t go out|order ids/)
    expect(waiting).toBe('Done: 11 of 11 went out.')
    expect(got).toBe(`Approval ${row.id} is sent.`)
  })

  it('an item nobody can answer for yet is named as unclear, beside a refused one', async () => {
    const row = await sentBatch(order => (order === 102 ? 'no' : order === 105 ? 'unknown' : 'ok'))
    expect(row.state).toBe('needs_check')
    for (const text of await told(row)) expect(text).toContain('Order 102 didn’t go out. Order 105 is unclear.')
  })

  it('one item restocked at two locations: only the refused place is named', async () => {
    const at = (item: number, location: number) => ({ inventoryItemId: `gid://shopify/InventoryItem/${item}`, locationId: `gid://shopify/Location/${location}`, quantity: 5 })
    const row = await sentCalls('shopify.inventory.restock', [at(8001, 601), at(8001, 602), at(8002, 601)], n => (n === 2 ? 'no' : 'ok'))
    expect(await batchMissed(db, row)).toBe('Item 8001 (Location 602 · restock, +5) didn’t go out.')
  })

  it('two tag changes on one order: it says one of them, never the tag', async () => {
    const row = await sentCalls('shopify.order.tag_add', [tagArgs(201), tagArgs(201, 'rush'), tagArgs(202)], n => (n === 2 ? 'no' : 'ok'))
    expect(await batchMissed(db, row)).toBe('Order 201 (1 of 2 changes) didn’t go out. Check which of those changes went out before doing one again. Those are order ids: name each order to the person as the store does.')
  })

  it('a refused draft order is named by its products, never its note', async () => {
    const draft = (...variants: number[]) => ({ lines: variants.map(v => ({ variantId: `gid://shopify/ProductVariant/${v}`, quantity: 2 })), note: `for ${variants[0]}; 9 × variant 9` })
    const row = await sentCalls('shopify.draft_order.create', [draft(7001), draft(7002, 7003, 7004, 7005)], n => (n === 2 ? 'no' : 'ok'))
    expect(await batchMissed(db, row)).toBe('Draft order of 2 × variant 7002, 2 × variant 7003, 2 × variant 7004 and 1 more didn’t go out.')
  })

  it('a long list names the first ten and counts the rest', () => {
    const refs = Array.from({ length: MISSED_NAMED_MAX + 3 }, (_, k) => `Order ${k + 1}`)
    expect(missedText(refs, [])).toMatch(/^Orders 1, 2, 3, 4, 5, 6, 7, 8, 9, 10 and 3 more didn’t go out\./)
    expect(missedText(['Variant 7001'], [])).toBe('Variant 7001 didn’t go out.')
  })
})

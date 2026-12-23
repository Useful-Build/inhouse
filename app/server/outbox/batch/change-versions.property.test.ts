// After a No with a change note, no approval sends two versions of one record's change, on the real D1. Ways it can
// break, written down first:
//  V1. the new version joins the card that holds the old one: the card the later items moved to, one still collecting
//      when another card got the note, or one that a call already on its way at the No opened after it;
//  V2. a card that stopped collecting takes calls again (its later items moved on once more, a lapse sent it back);
//  V3. the unchanged call, made again, waits a second time on another card;
//  V4. the new cards have no bound, or a chat where nobody asked for a change collects any differently.
import { fc } from '@fast-check/vitest'
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { runs } from '../../../shared/testing/prop-runs.ts'
import { ceiling } from '../../permissions/test-support.ts'
import { syncGate } from '../gate.ts'
import { OPERATIONS } from '../operations/index.ts'
import type { OperationEntry, WriteOperationKey } from '../operations/types.ts'
import { ASKER, fresh, notices, outbox, requestCtx, tagArgs, world } from '../test-support.ts'
import type { OutboxActionRow } from '../types.ts'
import { recordsOf } from './rows.ts'
import { itemsOf } from './test-support.ts'

const db = env.DB
const T0 = 1_800_000_000_000
const CHAT = 'c_versions'
const ME = { memberId: ASKER, role: 'member' as const }
const port = () => outbox(db, () => T0)

const request = (operation: WriteOperationKey, args: unknown, toolUseId = fresh('tu')) =>
  port().request(requestCtx({ nowMs: T0, chatId: CHAT, invocation: { runId: 'r_v', turnId: 't_v', toolUseId } }), { operation, args }, { mode: 'tool' })
const tag = (order: number, version: string, toolUseId?: string) => request('shopify.order.tag_add', tagArgs(order, version), toolUseId)
/** A call that must have collected: the card it's on. */
const on = async (r: ReturnType<typeof request>): Promise<string> => {
  const got = await r
  if (got.outcome !== 'collected') throw new Error(`expected a collected call, got ${got.outcome}`)
  return got.action.id
}
const cards = async (where: string) => (await db.prepare(`SELECT * FROM outbox_actions WHERE chat_id = ? AND ${where} ORDER BY rowid`).bind(CHAT).all<OutboxActionRow>()).results

/** Answers a waiting card: a batch for its items but the last `cut`, a single whole. */
async function answer(a: OutboxActionRow, choice: 'approve' | 'deny', o: { cut?: number; note?: string } = {}): Promise<boolean> {
  const note = o.note === undefined ? {} : { changeNote: o.note }
  if (a.kind === 'single') return 'action' in await port().answer(ME, a.id, { choice: choice === 'approve' ? 'once' : 'deny', ifRev: a.rev, ...note })
  const upTo = Math.max(1, a.items_n - (o.cut ?? 0))
  const shown = (await itemsOf(db, a.id)).filter(i => i.n <= upTo)
  const totals = { records: shown.reduce((s, i) => s + i.records, 0), units: shown.reduce((s, i) => s + i.units, 0) }
  return 'action' in await port().answer(ME, a.id, { choice, ifRev: a.rev, upTo, totals, ...note })
}

/** The brand, with five single cards waiting in the chat, so every further call collects. */
async function start(): Promise<void> {
  await world(db)
  await ceiling(db, 'shopify.order.tag_add', { enabled: true, perDayMax: 50, loweredRev: 1, unitsMax: 100, bulkThreshold: 5, batchMax: 12 })
  for (let k = 0; k < 5; k++) await tag(1000 + k, 'vip')
}

describe('a changed action and its old version', () => {
  beforeEach(start)

  it('a stock change drafted again after the No waits on a card of its own; one for another item still joins (V1)', async () => {
    await ceiling(db, 'shopify.inventory.restock', { enabled: true, perDayMax: 500, loweredRev: 1, unitsMax: 100, bulkThreshold: 5, batchMax: 12 })
    const restock = (item: number, quantity: number) =>
      request('shopify.inventory.restock', { inventoryItemId: `gid://shopify/InventoryItem/${item}`, locationId: 'gid://shopify/Location/1', quantity })
    for (let k = 0; k < 5; k++) await restock(900 + k, 1)
    const first = await on(restock(1, 20))
    await restock(2, 20)
    const [card] = await cards(`id = '${first}'`)
    expect(await answer(card!, 'deny', { cut: 1, note: 'Half of that' })).toBe(true)
    // Item 2's old change moved to a card that collects; its new version doesn't join it, item 3's change would have.
    const [moved] = await cards("kind = 'batch' AND state = 'waiting'")
    const fresh2 = await on(restock(2, 10))
    expect(fresh2).not.toBe(moved!.id)
    expect((await itemsOf(db, moved!.id)).map(i => JSON.parse(i.args_json).quantity)).toEqual([20])
    expect(await on(restock(3, 10))).toBe(fresh2)
  })

  it('a call that lands after the No as an old version is not joined by its new one either (V1)', async () => {
    const first = await on(tag(1, 'vip'))
    expect(await answer((await cards(`id = '${first}'`))[0]!, 'deny', { note: 'Use wholesale' })).toBe(true)
    const late = await on(tag(2, 'vip'))
    expect(await on(tag(2, 'wholesale'))).not.toBe(late)
  })

  it('the unchanged call made again answers with the item that waits, on a card that stopped collecting too (V3)', async () => {
    const [single] = await cards("kind = 'single' AND state = 'waiting'")
    const old = await on(tag(1, 'vip'))
    await tag(2, 'vip')
    await answer(single!, 'deny', { note: 'Use wholesale' })
    await tag(1500, 'vip')
    expect(await on(tag(1, 'wholesale'))).not.toBe(old)
    expect(await tag(2, 'vip')).toMatchObject({ outcome: 'collected', existing: true, action: { id: old } })
  })

  it('every operation that collects names the records of a call, the same ones whatever else of it changes (V1)', () => {
    const gid = (kind: string, n: number) => `gid://shopify/${kind}/${n}`
    const versions: Record<string, [unknown, unknown, string[]]> = {
      'shopify.order.tag_add': [tagArgs(1, 'a'), tagArgs(1, 'b'), [gid('Order', 1)]],
      'shopify.order.tag_remove': [tagArgs(1, 'a'), tagArgs(1, 'b'), [gid('Order', 1)]],
      'shopify.inventory.restock': [
        { inventoryItemId: gid('InventoryItem', 1), locationId: gid('Location', 1), quantity: 20 },
        { inventoryItemId: gid('InventoryItem', 1), locationId: gid('Location', 2), quantity: 10, reason: 'other' }, ['Item 1'],
      ],
      'shopify.product.stop_overselling': [{ variantId: gid('ProductVariant', 1) }, { variantId: gid('ProductVariant', 1) }, [gid('ProductVariant', 1)]],
      'shopify.product.allow_overselling': [{ variantId: gid('ProductVariant', 1) }, { variantId: gid('ProductVariant', 1) }, [gid('ProductVariant', 1)]],
      'shopify.draft_order.create': [
        { lines: [{ variantId: gid('ProductVariant', 1), quantity: 2 }] }, { lines: [{ variantId: gid('ProductVariant', 1), quantity: 1 }], note: 'Half' }, [gid('ProductVariant', 1)],
      ],
    }
    const collects = (Object.values(OPERATIONS) as OperationEntry[]).filter(e => e.coalesces)
    expect(collects.map(e => e.key).sort()).toEqual(Object.keys(versions).sort())
    for (const e of collects) {
      const [before, after, records] = versions[e.key]!
      expect([recordsOf(e, e.args.parse(before)), recordsOf(e, e.args.parse(after))], e.key).toEqual([records, records])
    }
  })

  it('at most five such cards wait; with no change asked for, one card takes every change of a record as before (V4)', async () => {
    const first = await on(tag(1, 'v0'))
    expect(await on(tag(1, 'v1'))).toBe(first)
    const [single] = await cards("kind = 'single' AND state = 'waiting'")
    await answer(single!, 'deny', { note: 'Use wholesale' })
    await tag(1500, 'vip')
    const made = new Set([first])
    for (let v = 2; v < 6; v++) made.add(await on(tag(1, `v${v}`)))
    expect(made.size).toBe(5)
    expect(await tag(1, 'v6')).toMatchObject({ outcome: 'refused', reason: 'batch_full' })
    // Another record's change still has room.
    expect(made.has(await on(tag(2, 'vip')))).toBe(true)
  })
})

type Step =
  | { k: 'call'; order: number; version: number }
  | { k: 'burst'; orders: number[]; version: number }
  | { k: 'answer'; i: number; choice: 'approve' | 'deny'; note: boolean; cut: number; during: number[] }
  | { k: 'pause' }

const order = fc.integer({ min: 1, max: 4 })
const version = fc.nat({ max: 3 })
const stepArb: fc.Arbitrary<Step> = fc.oneof(
  { weight: 5, arbitrary: fc.record({ k: fc.constant('call' as const), order, version }) },
  { weight: 2, arbitrary: fc.record({ k: fc.constant('burst' as const), orders: fc.array(order, { minLength: 2, maxLength: 4 }), version }) },
  {
    weight: 4,
    arbitrary: fc.record({
      k: fc.constant('answer' as const), i: fc.nat({ max: 9 }), choice: fc.constantFrom('approve' as const, 'deny' as const, 'deny' as const), note: fc.boolean(),
      cut: fc.nat({ max: 3 }), during: fc.array(order, { maxLength: 2 }),
    }),
  },
  { weight: 1, arbitrary: fc.constant({ k: 'pause' as const }) },
)

async function runSequence(steps: Step[]): Promise<void> {
  await start()
  const gate = { paused: false, pauseGen: 0 }
  let noted = false
  /** The calls made once a No with a note was in: each may be a new version of any change before it. */
  const redrafts = new Set<string>()
  const call = (o: number, v: number) => {
    const id = fresh('tu')
    if (noted) redrafts.add(id)
    return tag(o, `v${v}`, id)
  }
  for (const s of steps) {
    if (s.k === 'call') await call(s.order, s.version)
    else if (s.k === 'burst') await Promise.all(s.orders.map(o => call(o, s.version)))
    else if (s.k === 'pause') {
      // A Pause and its Resume send every approved card back to wait.
      for (const paused of [true, false]) {
        gate.paused = paused
        gate.pauseGen++
        await syncGate({ db, state: () => ({ ...gate }), nowMs: T0, requestId: fresh('sync'), notify: notices().notify })
      }
    } else {
      const waiting = await cards("state = 'waiting' AND (kind = 'batch' OR rowid % 2 = 0)")
      const a = waiting[s.i % Math.max(1, waiting.length)]
      if (!a) continue
      // Calls that land while the person answers were drafted before the note.
      const [won] = await Promise.all([
        answer(a, s.choice, { cut: s.cut, ...(s.note && s.choice === 'deny' ? { note: 'Use wholesale' } : {}) }), ...s.during.map((o, k) => call(o, k)),
      ])
      if (won && s.note && s.choice === 'deny') noted = true
    }
    const items = (await db.prepare(
      `SELECT i.action_id, i.tool_use_id, i.payload_hash, i.line, json_extract(i.args_json, '$.orderIds[0]') AS ref, a.state AS card
       FROM outbox_items i JOIN outbox_actions a ON a.id = i.action_id WHERE i.chat_id = ? ORDER BY i.action_id, i.n`,
    ).bind(CHAT).all<{ action_id: string; tool_use_id: string; payload_hash: string; line: string; ref: string; card: string }>()).results
    for (const [k, i] of items.entries()) {
      const older = redrafts.has(i.tool_use_id) ? items.slice(0, k).find(e => e.action_id === i.action_id && e.ref === i.ref) : undefined
      if (older) throw new Error(`V1: a ${i.card} card holds ${older.line} and its new version ${i.line}`)
    }
    const waits = items.filter(i => i.card === 'waiting').map(i => i.payload_hash)
    // A Pause sends an approved card back beside a call repeated since its approval: two asks a person made room for.
    if (gate.pauseGen === 0 && new Set(waits).size !== waits.length) throw new Error('V3: one change waits twice')
  }
}

describe('after a No with a note, no approval sends two versions of one record\'s change', () => {
  it('for any order of calls, answers, calls landing during an answer, and Pauses', async () => {
    await fc.assert(fc.asyncProperty(fc.array(stepArb, { minLength: 4, maxLength: 14 }), runSequence), {
      numRuns: runs('default'),
      examples: [[[
        { k: 'call', order: 1, version: 0 }, { k: 'call', order: 2, version: 0 },
        { k: 'answer', i: 9, choice: 'deny', note: true, cut: 1, during: [3] }, { k: 'burst', orders: [2, 3], version: 1 },
      ]]],
    })
  }, 120_000)
})

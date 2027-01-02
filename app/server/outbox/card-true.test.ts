// A waiting card says what's true of it. Ways it can go wrong, written first:
//  1. a card whose action was switched off still offers a yes, which would only send it back to wait: an "Allow once" card,
//     one that moves something exact, or a list of many;
//  2. a yes sent from an older card is refused with the wrong reason, or No stops working;
//  3. it stays shut once the action is on again;
//  4. a change that came back as a card and was then taken back reads "Already allowed", or one nobody was ever asked about doesn't.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { ceiling } from '../permissions/test-support.ts'
import { syncGate } from './gate.ts'
import { ASKER, fresh, notices, outbox, requestCtx, rowOf, sendNow, tagArgs, tagGrant, world } from './test-support.ts'
import { outboxStore } from './store.ts'
import { ACTION_OFF_TEXT } from './words.ts'

const db = env.DB
const T0 = 1_800_000_000_000
const ME = { memberId: ASKER, role: 'member' as const }
const TAG = 'shopify.order.tag_add', REDUCE = 'shopify.inventory.reduce'
const LIMITS = { perDayMax: 50, loweredRev: 1, unitsMax: 100, bulkThreshold: 3, batchMax: 100 }
const port = () => outbox(db, () => T0)
const shown = async (id: string) => (await outboxStore({ db }).cards(ME, [(await rowOf(db, id))!], T0))[0]!

async function waiting(operation: typeof TAG | typeof REDUCE, args: unknown) {
  const r = await port().request(requestCtx({ nowMs: T0 }), { operation, args }, { mode: 'tool' })
  if (r.outcome !== 'waiting') throw new Error(r.outcome)
  return r.action
}

beforeEach(() => world(db))

describe('an action switched off while its card waits', () => {
  const orders = Array.from({ length: 5 }, (_, i) => `gid://shopify/Order/${i + 1}`)
  it.each([
    ['an "Allow once" card', TAG, tagArgs(1), { choice: 'once' }, { allowOnce: true, alwaysAllow: true }, { allowOnce: false, alwaysAllow: false }],
    ['an exact card', REDUCE, { inventoryItemId: 'gid://shopify/InventoryItem/8001', locationId: 'gid://shopify/Location/601', quantity: 2, reason: 'damaged' }, { choice: 'approve' }, { approve: true }, { approve: false }],
    ['a list', TAG, { orderIds: orders, tags: ['vip'] }, { choice: 'approve', upTo: 5, totals: { records: 5, units: 5 } }, { approve: true }, { approve: false }],
  ] as const)('%s says so and takes no yes until it is on again; No still works', async (_name, operation, args, yes, open, shut) => {
    await ceiling(db, operation, { enabled: true, ...LIMITS })
    const { id, rev } = await waiting(operation, args)
    expect((await shown(id)).can).toMatchObject(open)
    await ceiling(db, operation, { enabled: false, ...LIMITS })
    expect(await shown(id)).toMatchObject({ lapsed: ACTION_OFF_TEXT, nudgeAlways: false, can: { ...shut, deny: true } })
    expect(await port().answer(ME, id, { ...yes, ifRev: rev })).toEqual({ refused: { code: 'conflict', reason: 'over_limit', detail: ACTION_OFF_TEXT } })
    expect(await rowOf(db, id)).toMatchObject({ state: 'waiting', rev })
    await ceiling(db, operation, { enabled: true, ...LIMITS })
    const again = await shown(id)
    expect(again.can).toMatchObject(open)
    expect(again.lapsed).toBeUndefined()
    await ceiling(db, operation, { enabled: false, ...LIMITS })
    expect(await port().answer(ME, id, { ...yes, choice: 'deny', ifRev: rev })).toMatchObject({ action: { state: 'denied' } })
  })
})

describe('"Already allowed" only where nobody was asked', () => {
  const allowed = async () => {
    await tagGrant(db)
    const r = await port().request(requestCtx({ nowMs: T0 }), { operation: TAG, args: tagArgs(1) }, { mode: 'tool' })
    if (r.outcome !== 'approved') throw new Error(r.outcome)
    return r.action.id
  }

  it('a change a Pause sent back to wait, then taken back, was shown as a card', async () => {
    const id = await allowed()
    expect((await shown(id)).unasked).toBe(true)
    await syncGate({ db, state: () => ({ paused: true, pauseGen: 1 }), nowMs: T0, requestId: fresh('sync'), notify: notices().notify })
    const card = await shown(id)
    expect(card).toMatchObject({ state: 'waiting' })
    expect(await port().withdraw({ kind: 'member', actor: ME }, id, { ifRev: card.rev })).toMatchObject({ action: { state: 'withdrawn' } })
    expect(await shown(id)).not.toHaveProperty('unasked')
  })

  it('a change the send itself withdrew, its store connected anew, never was', async () => {
    const id = await allowed()
    await db.prepare('UPDATE connector_accounts SET connected_at_ms = connected_at_ms + 1').run()
    expect((await sendNow(db, id, T0 + 1_000)).calls).toEqual([])
    expect(await shown(id)).toMatchObject({ state: 'withdrawn', unasked: true })
  })
})

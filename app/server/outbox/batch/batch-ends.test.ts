// A batch's audit lines at the ends a pass doesn't write, the claim's guard on a grant-backed batch, and the health
// counts a batch can skew, on real D1 (Stage 1 M3-B, N22). Ways it can fail, written down first:
//  1. a late answer settles a batch's last unclear item and the batch ends `sent` or `failed` with no line;
//  2. a lapsed grant-backed batch answered in part puts its other items on a new card with no request line;
//  3. the claim of a grant-backed batch, or of one of its items, checks the grant's limits and the bulk threshold
//     against one order instead of the whole call, so a call over them goes out;
//  4. the health count of stale sends counts a batch row that is legitimately still sending, or misses a stale item.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { AuditArgsSchema } from '../../../shared/contract/audit.ts'
import { POLICY_REV } from '../../permissions/policy.ts'
import { ceiling, insertGrant } from '../../permissions/test-support.ts'
import { outboxStore } from '../store.ts'
import { ASKER, SHOP_GEN, fresh, outbox, requestCtx, rowOf, tagArgs, tagKey, world } from '../test-support.ts'
import { timing } from '../timing.ts'
import type { OutboxActionRow, OutboxRequestResult } from '../types.ts'
import { itemHub, itemsOf, pass, wideArgs } from './test-support.ts'

const db = env.DB
const T0 = 1_800_000_000_000
let now = T0
const clock = () => now
const ME = { memberId: ASKER, role: 'member' as const }
const HOLD = 10_000

beforeEach(async () => {
  now = T0
  await world(db)
  await db.prepare("UPDATE chats SET deleted_at_ms = NULL WHERE id = 'c_ob_chat'").run()
  await ceiling(db, 'shopify.order.tag_add', { enabled: true, perDayMax: 50, loweredRev: 1, unitsMax: 100 })
})

const ask = (order: number) =>
  outbox(db, clock).request(requestCtx({ nowMs: now }), { operation: 'shopify.order.tag_add', args: tagArgs(order) }, { mode: 'tool' })

/** Five waiting single cards, then `n` more calls that collect, approved whole. Returns the batch. */
async function approvedBatch(n: number): Promise<OutboxActionRow> {
  for (let k = 1; k <= 5; k++) expect((await ask(k)).outcome).toBe('waiting')
  let last: OutboxRequestResult | null = null
  for (let k = 0; k < n; k++) last = await ask(100 + k)
  if (!last || last.outcome !== 'collected') throw new Error(`expected a collected call, got ${last?.outcome}`)
  const r = await outbox(db, clock).answer(ME, last.action.id, { choice: 'approve', ifRev: last.action.rev, upTo: n, totals: { records: n, units: n } })
  if (!('action' in r)) throw new Error(`answer refused: ${r.refused.code}`)
  return r.action
}

const grant = async () => {
  const id = `pg_${fresh('g').replace(/[^A-Za-z0-9]/g, '').padEnd(22, 'A').slice(0, 22)}`
  await insertGrant(db, {
    id, holder: `member:${ASKER}`, accountId: 'shopify:store', accountGen: SHOP_GEN, operation: 'shopify.order.tag_add', scopeKey: await tagKey(),
    perDay: 50, unitsMax: 5, policyRev: POLICY_REV, grantedRole: 'member', ceilingRev: 1, revokedAtMs: null,
  })
  return id
}

/** A multi-order call under a grant: its own approved run batch, one item per order. */
const grantCall = async (orders: number[]) => {
  const r = await outbox(db, clock).request(requestCtx({ nowMs: now }), { operation: 'shopify.order.tag_add', args: wideArgs(orders) }, { mode: 'tool' })
  if (r.outcome !== 'approved') throw new Error(`expected approved, got ${r.outcome}`)
  return r.action
}

/** The action's audit lines, each checked against the audit contract. */
async function linesOf(actionId: string, action: string): Promise<Record<string, unknown>[]> {
  const rows = (await db.prepare('SELECT action, args_json FROM audit_log WHERE target_id = ? AND action = ? ORDER BY id')
    .bind(actionId, action).all<{ action: string; args_json: string }>()).results
  return rows.map(l => {
    const args = { action: l.action, ...JSON.parse(l.args_json) as Record<string, unknown> }
    expect(AuditArgsSchema.safeParse(args).success).toBe(true)
    return args
  })
}

describe("a batch's end after a late answer (failure 1)", () => {
  const lateEnd = async (n: number, answer: Parameters<ReturnType<typeof itemHub>['release']>[0]) => {
    const b = await approvedBatch(n)
    now += HOLD
    const late: Promise<void>[] = []
    const hub = itemHub(db, req => (req.item!.n === 1 ? 'hang' : 'ok'))
    await pass(db, b.id, { nowMs: now, hub: hub.gateway, timeoutMs: 1, onLate: p => { late.push(p) } })
    expect(await rowOf(db, b.id)).toMatchObject({ state: 'needs_check' })
    hub.release(answer)
    await Promise.all(late)
    return b
  }

  it('a late answer that it went out ends the batch sent, with its line', async () => {
    const b = await lateEnd(2, { ok: true, value: { ref: 'late' } })
    expect(await rowOf(db, b.id)).toMatchObject({ state: 'sent' })
    expect(await linesOf(b.id, 'action.sent')).toEqual([{ action: 'action.sent', actionId: b.id, attempt: 1, items: { sent: 2, failed: 0 } }])
  })

  it('a late answer that it did not go out ends a one-item batch failed, with its line', async () => {
    const b = await lateEnd(1, { ok: false, error: { code: 'upstream_rejected', message: 'refused' }, sent: 'no' })
    expect(await rowOf(db, b.id)).toMatchObject({ state: 'failed', error_code: 'upstream_rejected' })
    expect(await linesOf(b.id, 'action.failed')).toEqual([{ action: 'action.failed', actionId: b.id, attempt: 1, code: 'upstream_rejected', released: false }])
  })
})

describe('a lapsed grant-backed batch answered in part (failure 2)', () => {
  it('the items after the answer go to a new card with its own request line, no guardrail named', async () => {
    const g = await grant()
    const b = await grantCall([1, 2, 3, 4])
    await db.prepare('UPDATE permission_grants SET revoked_at_ms = ? WHERE id = ?').bind(now + 1_000, g).run()
    now += HOLD
    await pass(db, b.id, { nowMs: now, hub: itemHub(db, () => 'ok').gateway })
    const lapsed = (await rowOf(db, b.id))!
    expect(lapsed).toMatchObject({ state: 'waiting', guardrail: null, grant_id: null })
    const r = await outbox(db, clock).answer(ME, b.id, { choice: 'approve', ifRev: lapsed.rev, upTo: 2, totals: { records: 2, units: 2 } })
    expect(r).toMatchObject({ action: { state: 'approved', approved_upto: 2 } })
    const rest = (await db.prepare("SELECT * FROM outbox_actions WHERE kind = 'batch' AND id <> ?").bind(b.id).first<OutboxActionRow>())!
    expect(rest).toMatchObject({ state: 'waiting', items_n: 2, guardrail: null })
    expect(await linesOf(rest.id, 'action.requested')).toEqual([
      { action: 'action.requested', actionId: rest.id, operation: 'shopify.order.tag_add', verdict: 'exact', origin: 'chat', records: 2, units: 2 },
    ])
  })
})

describe("a grant-backed batch's claim sees the whole call (failure 3)", () => {
  /** The bulk threshold below the call's 4 orders, written where only the claim's guard reads it (no new ceiling revision). */
  const thresholdUnderCall = () => ceiling(db, 'shopify.order.tag_add', { enabled: true, perDayMax: 50, loweredRev: 1, unitsMax: 100, bulkThreshold: 3 })

  it("the batch's claim is refused for a call over the bulk threshold, and nothing goes out", async () => {
    await grant()
    const b = await grantCall([1, 2, 3, 4])
    await thresholdUnderCall()
    now += HOLD
    const hub = itemHub(db, () => 'ok')
    await pass(db, b.id, { nowMs: now, hub: hub.gateway })
    expect(hub.calls).toHaveLength(0)
    expect(await rowOf(db, b.id)).toMatchObject({ state: 'waiting', lapsed_reason: 'permission_removed' })
  })

  it("an item's claim is refused once the call is over the bulk threshold, and nothing more goes out", async () => {
    await grant()
    const b = await grantCall([1, 2, 3, 4])
    now += HOLD
    const hub = itemHub(db, () => 'ok')
    const gateway = {
      async runAction(req: Parameters<typeof hub.gateway.runAction>[0]) {
        const res = await hub.gateway.runAction(req)
        await thresholdUnderCall()
        return res
      },
    }
    await pass(db, b.id, { nowMs: now, hub: gateway })
    for (const c of hub.calls) expect(c.violation).toBeNull()
    expect(hub.calls).toHaveLength(1)
    expect((await itemsOf(db, b.id)).map(i => i.state)).toEqual(['sent'])
    const rest = await db.prepare("SELECT * FROM outbox_actions WHERE kind = 'batch' AND id <> ?").bind(b.id).first<OutboxActionRow>()
    expect(rest).toMatchObject({ state: 'waiting', items_n: 3, lapsed_reason: 'permission_removed' })
  })
})

describe('the health count of stale sends (failure 4)', () => {
  const stale = () => now - timing().staleSendingMs - timing().sweepEveryMs - 1_000
  const sending = (id: string, claimedAtMs: number) =>
    db.prepare("UPDATE outbox_actions SET state = 'sending', rev = rev + 1, attempt = 1, claimed_at_ms = ? WHERE id = ?").bind(claimedAtMs, id).run()
  const itemSending = (id: string, n: number, claimedAtMs: number) =>
    db.prepare("UPDATE outbox_items SET state = 'sending', attempt = 1, claimed_at_ms = ? WHERE action_id = ? AND n = ?").bind(claimedAtMs, id, n).run()

  it('a batch sending for longer than the deadline is not stale while its items are not', async () => {
    const b = await approvedBatch(2)
    await sending(b.id, stale())
    await itemSending(b.id, 1, now)
    expect((await outboxStore({ db }).health(now)).staleSending).toBe(0)
  })

  it("a batch item sending past the deadline is stale, however recently its batch was claimed", async () => {
    const b = await approvedBatch(2)
    await sending(b.id, now)
    await itemSending(b.id, 1, stale())
    expect((await outboxStore({ db }).health(now)).staleSending).toBe(1)
  })
})

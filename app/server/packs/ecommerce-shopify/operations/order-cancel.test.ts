// `shopify.order.cancel` as `resolve`, `decideCore` and the card take it. Ways it can go wrong, written first:
// - an argument that asks for a refund gets through, or the customer is emailed without being asked for;
// - a cancel runs under a grant, offers "Always allow", collects into a batch or takes more than one order;
// - a member's cancel is anything but an exact card for any active admin;
// - the card leaves out that it can't be undone, that nothing is refunded, the restock or the email.
import { describe, expect, it } from 'vitest'
import { EFFECT_GUARDRAILS, decideCore } from '../../../permissions/decide.ts'
import { POLICY_REV } from '../../../permissions/policy.ts'
import { resolve } from '../../../permissions/resolve.ts'
import type { CeilingFacts, DecideCtx, DecideFacts, GrantFacts, ResolveFacts } from '../../../permissions/types.ts'
import { OPERATIONS } from '../../../outbox/operations/index.ts'
import { failedForAgent, failedText } from '../../../outbox/words.ts'
import { OrderCancelArgsSchema } from './shopify-order-cancel.ts'

const facts: ResolveFacts = {
  nowMs: 1,
  accounts: {
    shopify: { accountId: 'shopify:store', connectedAtMs: 10, connected: true, paused: false, label: 'Shopify (Store A)', shop: 'store-a', currency: 'USD' },
    slack: null,
  },
  listedChannels: [],
  connections: [],
  largestPriceDrop: 50, discounts: { percentMax: 50, usesMax: 1000, daysMax: 90 },
}
const ORDER = 'gid://shopify/Order/1042'
const cancel = (o: Record<string, unknown> = {}) => ({ orderId: ORDER, reason: 'customer', restock: true, ...o })
const entry = OPERATIONS['shopify.order.cancel']

describe('its arguments', () => {
  it('take one order, a reason from Shopify\'s list and the restock choice; the customer email is off unless asked for', () => {
    expect(OrderCancelArgsSchema.parse(cancel())).toEqual({ orderId: ORDER, reason: 'customer', restock: true, notifyCustomer: false })
    expect(OrderCancelArgsSchema.parse(cancel({ notifyCustomer: true, restock: false, reason: 'fraud' }))).toEqual({ orderId: ORDER, reason: 'fraud', restock: false, notifyCustomer: true })
    for (const bad of [
      cancel({ restock: undefined }), cancel({ restock: 'yes' }), cancel({ reason: undefined }), cancel({ reason: 'late' }), cancel({ notifyCustomer: 'no' }),
      cancel({ orderId: 'gid://shopify/DraftOrder/1' }), cancel({ orderId: [ORDER] }), cancel({ orderIds: [ORDER] }), cancel({ staffNote: 'x' }),
    ]) expect(OrderCancelArgsSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false)
  })

  it('have no way to ask for a refund: money goes back only through the refund tool', () => {
    for (const refund of [{ refund: true }, { refund: false }, { refundMethod: { originalPaymentMethodsRefund: true } }, { storeCreditRefund: {} }, { amount: { minor: 100, currency: 'USD' } }]) {
      expect(OrderCancelArgsSchema.safeParse(cancel(refund)).success, JSON.stringify(refund)).toBe(false)
    }
    expect(entry.effects.money).toBe(false)
    expect(entry.amount).toBeUndefined()
    expect(entry.description).toMatch(/No refund is issued: money goes back only through shopify_refund_create/)
  })
})

describe('who approves it, and how', () => {
  const ceiling = (o: Partial<CeilingFacts> = {}): CeilingFacts => ({ enabled: true, perDayMax: 50, loweredRev: 1, unitsMax: 1, bulkThreshold: 5, batchMax: 500, rev: 1, ...o })
  const ctx = (role: 'member' | 'admin', origin: DecideCtx['origin'] = 'chat'): DecideCtx =>
    ({ asker: { memberId: 'm_asker', role }, origin, chatId: 'c_1', nowMs: 1, ...(origin === 'routine' ? { routine: { id: 'rt_1', instructionSha: 'a'.repeat(64) } } : {}) })
  const resolved = async () => {
    const r = await resolve(facts, { operation: 'shopify.order.cancel', args: cancel() })
    if ('refuse' in r) throw new Error('did not resolve')
    return r
  }
  /** Every grant that could cover it were it an operation a grant covers: the asker's own, the brand's, and a routine's. */
  const grants = async (): Promise<GrantFacts[]> => {
    const r = await resolved()
    const g = (id: string, o: Partial<GrantFacts>): GrantFacts => ({
      id, holder: 'member:m_asker', accountId: r.accountId, accountGen: r.accountGen, operation: r.operation, scopeKey: r.scopeKey,
      perDay: 200, unitsMax: 50, policyRev: POLICY_REV, grantedRole: 'admin', ceilingRev: 1, revokedAtMs: null, ...o,
    })
    return [g('pg_AAAAAAAAAAAAAAAAAAAAAA', {}), g('pg_BBBBBBBBBBBBBBBBBBBBBB', { holder: 'brand' }), g('pg_CCCCCCCCCCCCCCCCCCCCCC', { routine: { id: 'rt_1', instructionSha: 'a'.repeat(64) } })]
  }
  const decide = async (c: DecideCtx, f: Partial<DecideFacts> = {}) => decideCore({ ceiling: { 'shopify.order.cancel': ceiling() }, grants: await grants(), allowOnceCount: 99, ...f }, c, await resolved())

  it('resolves to the shop as one order, admins only, with the effects that make every call exact', async () => {
    expect(await resolved()).toMatchObject({
      scope: { shop: 'store-a' }, scopeKey: 'shop=store-a', records: 1, units: 1, memberMay: false,
      effects: { money: false, customer: true, destructive: true, access: false, unreviewed: false },
    })
  })

  it('a member\'s cancel is an exact card for any admin, and an admin\'s an exact card to themselves', async () => {
    expect(await decide(ctx('member'))).toEqual({ verdict: 'exact', guardrail: 'customer', approver: 'admins' })
    expect(await decide(ctx('admin'))).toEqual({ verdict: 'exact', guardrail: 'customer', approver: 'asker' })
  })

  it('always asks: no grant runs it and none is offered, from a chat, a job or a routine, however often it was allowed once', async () => {
    for (const role of ['member', 'admin'] as const) {
      for (const origin of ['chat', 'job', 'routine'] as const) {
        // `run` would be a grant at work, and `ask` is the card that offers "Always allow".
        expect((await decide(ctx(role, origin))).verdict, `${role} ${origin}`).toBe('exact')
      }
    }
  })

  it('can\'t be set to Always allow: an operation is only when a member may approve it and it has no effect flag', () => {
    expect(entry.memberMay).toBe(false)
    expect(EFFECT_GUARDRAILS.filter(g => entry.effects[g])).toEqual(['customer', 'destructive'])
    expect([entry.defaults.grant, entry.always, entry.coalesces, entry.reversible, entry.items, entry.idempotent]).toEqual([null, undefined, false, false, undefined, false])
  })

  it('is refused while its ceiling row is off or absent, and past one order a call', async () => {
    expect(await decide(ctx('admin'), { ceiling: { 'shopify.order.cancel': ceiling({ enabled: false }) } })).toEqual({ verdict: 'refuse', reason: 'over_ceiling' })
    expect(await decide(ctx('admin'), { ceiling: {} })).toEqual({ verdict: 'refuse', reason: 'over_ceiling' })
    expect(entry.defaults.ceiling).toEqual({ perDayMax: 50, unitsMax: 1 })
  })
})

describe('what a person reads', () => {
  it('the card says it can\'t be undone, that nothing is refunded and where a refund is, the restock choice and the reason', () => {
    expect(entry.card(OrderCancelArgsSchema.parse(cancel()), facts)).toEqual({
      title: 'Cancel order 1042',
      lines: [
        'This can’t be undone.',
        'No refund is issued. Use Refund for that. Shopify releases a payment that was only authorized, not charged.',
        'Restock the items: yes.',
        'The customer isn’t emailed.',
        'Reason: the customer asked',
      ],
    })
    expect(entry.card(OrderCancelArgsSchema.parse(cancel({ restock: false, reason: 'inventory' })), facts).lines).toEqual(expect.arrayContaining(['Restock the items: no.', 'Reason: not enough stock']))
  })

  it('the card names the customer email when it is on, and only then', () => {
    const on = entry.card(OrderCancelArgsSchema.parse(cancel({ notifyCustomer: true })), facts).lines
    expect(on).toContain('Shopify emails the customer that the order is cancelled.')
    expect(on).not.toContain('The customer isn’t emailed.')
    const off = entry.card(OrderCancelArgsSchema.parse(cancel()), facts).lines
    expect(off.join(' ')).not.toMatch(/emails the customer/)
  })

  it('its line keeps every choice, and its detail is the order by name', () => {
    expect(entry.itemLine(OrderCancelArgsSchema.parse(cancel({ notifyCustomer: true, reason: 'staff' })), facts))
      .toBe('Order 1042 (store-a): cancel, no refund; restock: yes; customer email: yes; reason: staff error')
    expect(entry.facts!(OrderCancelArgsSchema.parse(cancel()))).toEqual({ orderIds: [ORDER], variantIds: [] })
  })

  it('an order that was cancelled already says so, on the card and to the agent', () => {
    const stored = JSON.stringify({ already_cancelled: true })
    expect(failedText(stored)).toContain('The order was already cancelled in Shopify.')
    expect(failedForAgent(stored)).toBe('The order was already cancelled in Shopify. There’s nothing left to do for it.')
  })
})

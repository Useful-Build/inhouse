// The return and shipping operations as `resolve` and `decideCore` take them, and what their cards and refusals say.
// Ways it can go wrong, written first:
// - one of them runs under a grant, so a customer's return or shipment changes with no card;
// - a card for a processed return doesn't say no refund is issued, or an argument that moves money gets through;
// - Shopify's email goes out by default, or a card doesn't say whether it's asked for;
// - a card drops the tracking number, carrier or link a person approves, or the note a customer will read;
// - a refusal the hub names (a fulfillment service's order, a return already processed) reads as a bare failure.
import { describe, expect, it } from 'vitest'
import { SETTING_REFUSALS } from '../../../../shared/setting-refusal.ts'
import { OPERATIONS } from '../../../outbox/operations/index.ts'
import { FAILED_TEXT, alreadyText, failedForAgent, failedText } from '../../../outbox/words.ts'
import { decideCore } from '../../../permissions/decide.ts'
import { POLICY_REV } from '../../../permissions/policy.ts'
import { resolve } from '../../../permissions/resolve.ts'
import type { CeilingFacts, DecideCtx, DecideFacts, GrantFacts, Resolved, ResolveFacts, WriteOperationKey } from '../../../permissions/types.ts'
import { FulfillmentCreateArgsSchema, TrackingUpdateArgsSchema } from './shopify-fulfillment.ts'
import { NO_REFUND_LINE, RETURN_UNITS_MAX, ReturnApproveArgsSchema, ReturnDeclineArgsSchema, ReturnProcessArgsSchema } from './shopify-returns.ts'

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
const PLACE = 'gid://shopify/Location/601'
const RETURN = { orderId: ORDER, returnName: '#1042-R1' }
const WHOLE = { ...RETURN, locationId: PLACE, units: 3 }
const TRACKING = { number: 'TRK-7', company: 'Parcel Co', url: 'https://track.example/TRK-7' }

const {
  'shopify.return.approve': approve, 'shopify.return.decline': decline, 'shopify.return.process': process,
  'shopify.fulfillment.create': ship, 'shopify.fulfillment.update_tracking': track,
} = OPERATIONS
/** A valid call of each, for the rules all five keep. */
const CALLS: [WriteOperationKey, object][] = [
  ['shopify.return.approve', RETURN], ['shopify.return.decline', { ...RETURN, reason: 'final_sale' }], ['shopify.return.process', WHOLE],
  ['shopify.fulfillment.create', { orderId: ORDER }], ['shopify.fulfillment.update_tracking', { orderId: ORDER, tracking: TRACKING }],
]

describe('every one of them asks each time', () => {
  const ceiling: CeilingFacts = { enabled: true, perDayMax: 1000, loweredRev: 1, unitsMax: 500, bulkThreshold: 5, batchMax: 500, rev: 1 }
  const ctx = (role: 'member' | 'admin'): DecideCtx => ({ asker: { memberId: 'm_asker', role }, origin: 'chat', chatId: 'c_1', nowMs: 1 })
  const grant = (r: Resolved): GrantFacts => ({
    id: 'pg_AAAAAAAAAAAAAAAAAAAAAA', holder: 'member:m_asker', accountId: r.accountId, accountGen: r.accountGen, operation: r.operation, scopeKey: r.scopeKey,
    perDay: 200, unitsMax: 50, policyRev: POLICY_REV, grantedRole: 'member', ceilingRev: 1, revokedAtMs: null,
  })
  const decide = async (operation: WriteOperationKey, args: unknown, role: 'member' | 'admin', c: Partial<CeilingFacts> = {}) => {
    const r = await resolve(facts, { operation, args })
    if ('refuse' in r) throw new Error('did not resolve')
    const f: DecideFacts = { ceiling: { [operation]: { ...ceiling, ...c } }, grants: [grant(r)], allowOnceCount: 0 }
    return decideCore(f, ctx(role), r)
  }

  it.each(CALLS)('%s is an exact card for a customer\'s sake, whoever asks and whatever grant exists', async (operation, args) => {
    // Marking shipped can take a payment, so a Member's ask waits for an Admin; the other four are the asker's to approve.
    const adminOnly = operation === 'shopify.fulfillment.create'
    expect(await decide(operation, args, 'member')).toEqual({ verdict: 'exact', guardrail: 'customer', approver: adminOnly ? 'admins' : 'asker' })
    expect(await decide(operation, args, 'admin')).toEqual({ verdict: 'exact', guardrail: 'customer', approver: 'asker' })
    const e = OPERATIONS[operation]
    expect([e.defaults.grant, e.always, e.coalesces, e.idempotent, e.memberMay, e.customerNotTold]).toEqual([null, undefined, false, false, !adminOnly, undefined])
  })

  it('one yes covers one shipment, and a return once: what a second step of a card would take is named', () => {
    expect(ship.oncePerCard!(FulfillmentCreateArgsSchema.parse({ orderId: ORDER }))).toEqual(ship.oncePerCard!(FulfillmentCreateArgsSchema.parse({ orderId: 'gid://shopify/Order/7', tracking: TRACKING })))
    const taken = (returnName: string, place: number) => process.oncePerCard!(ReturnProcessArgsSchema.parse({ ...WHOLE, returnName, locationId: `gid://shopify/Location/${place}` }))
    expect(taken('#1042-R1', 601)).toEqual(taken('#1042-R1', 602))
    expect(taken('#1042-R1', 601)).not.toEqual(taken('#1042-R2', 601))
    for (const e of [approve, decline, track]) expect(e.oncePerCard, e.key).toBeUndefined()
    expect(ship.oncePerCardRefusal).toMatch(/^A card marks one order shipped at most/)
    expect(process.oncePerCardRefusal).toMatch(/^An earlier step already processes this return/)
  })

  it('each reaches a customer, none moves money, and only processing a return can\'t be taken back', () => {
    for (const e of [approve, decline, ship, track]) expect(e.effects, e.key).toEqual({ money: false, customer: true, destructive: false, access: false, unreviewed: false })
    expect(process.effects).toEqual({ money: false, customer: true, destructive: true, access: false, unreviewed: false })
    for (const e of [approve, decline, process, ship, track]) expect(e.amount, e.key).toBeUndefined()
    expect([approve, decline, process, ship, track].map(e => e.reversible)).toEqual([false, false, false, false, true])
  })

  it('resolves to the shop, one record, and a processed return\'s units as its size; more than the largest call is refused', async () => {
    for (const [operation, args] of CALLS) {
      const r = await resolve(facts, { operation, args })
      expect(r, operation).toMatchObject({ accountId: 'shopify:store', scope: { shop: 'store-a' }, records: 1, units: operation === 'shopify.return.process' ? 3 : 1 })
    }
    expect(await decide('shopify.return.process', { ...WHOLE, units: 501 }, 'admin')).toEqual({ verdict: 'refuse', reason: 'over_limit' })
    expect(await decide('shopify.return.process', WHOLE, 'admin', { enabled: false })).toEqual({ verdict: 'refuse', reason: 'over_ceiling' })
  })
})

describe('the arguments', () => {
  it('Shopify\'s email is off unless the call says so, in every one of them', () => {
    expect(ReturnApproveArgsSchema.parse(RETURN).notifyCustomer).toBe(false)
    expect(ReturnDeclineArgsSchema.parse({ ...RETURN, reason: 'other' }).notifyCustomer).toBe(false)
    expect(ReturnProcessArgsSchema.parse(WHOLE).notifyCustomer).toBe(false)
    expect(FulfillmentCreateArgsSchema.parse({ orderId: ORDER }).notifyCustomer).toBe(false)
    expect(TrackingUpdateArgsSchema.parse({ orderId: ORDER, tracking: TRACKING }).notifyCustomer).toBe(false)
    expect(ReturnProcessArgsSchema.parse({ ...WHOLE, notifyCustomer: true }).notifyCustomer).toBe(true)
  })

  it('processing a return takes no field that moves money, and nothing past the return, the place, the units and the email', () => {
    for (const extra of [
      { refund: true }, { amount: { minor: 100, currency: 'USD' } }, { financialTransfer: {} }, { refundShipping: { fullRefund: true } }, { refundDuties: [] },
      { exchangeLineItems: [] }, { tipLineId: 'gid://shopify/TipLine/1' }, { note: 'x' }, { returnLineItems: [] }, { restock: false },
    ]) expect(ReturnProcessArgsSchema.safeParse({ ...WHOLE, ...extra }).success, JSON.stringify(extra)).toBe(false)
    for (const bad of [{ ...WHOLE, units: 0 }, { ...WHOLE, units: 1.5 }, { ...WHOLE, units: RETURN_UNITS_MAX + 1 }, { ...WHOLE, locationId: '601' }, { ...RETURN, units: 3 }, { ...RETURN, locationId: PLACE }]) {
      expect(ReturnProcessArgsSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false)
    }
    expect(ReturnProcessArgsSchema.safeParse({ ...WHOLE, units: RETURN_UNITS_MAX }).success).toBe(true)
  })

  it('a return is named by its order and one plain line; a decline takes a known reason and a note of up to 500 characters', () => {
    for (const bad of [{ ...RETURN, returnName: '' }, { ...RETURN, returnName: 'x'.repeat(41) }, { ...RETURN, returnName: '#1\n#2' }, { ...RETURN, orderId: 'gid://shopify/Return/1' }, { ...RETURN, returnId: 'gid://shopify/Return/1' }]) {
      expect(ReturnApproveArgsSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false)
    }
    expect(ReturnDeclineArgsSchema.safeParse(RETURN).success).toBe(false)
    for (const bad of [{ reason: 'OTHER' }, { reason: 'other', note: '' }, { reason: 'other', note: 'x'.repeat(501) }, { reason: 'other', note: 'tab\there' }]) {
      expect(ReturnDeclineArgsSchema.safeParse({ ...RETURN, ...bad }).success, JSON.stringify(bad)).toBe(false)
    }
    expect(ReturnDeclineArgsSchema.safeParse({ ...RETURN, reason: 'return_period_ended', note: 'Past the 30 days.\nSorry.' }).success).toBe(true)
  })

  it('tracking is a plain number, a carrier on one line and an https link; a shipment takes nothing else', () => {
    for (const tracking of [{}, { number: 'TRK 7' }, { number: '-TRK' }, { number: 'x'.repeat(65) }, { number: 'TRK7', company: ' Post' }, { number: 'TRK7', url: 'http://track.example/7' }, { number: 'TRK7', url: 'https://track.example/a b' }, { number: 'TRK7', numbers: ['A'] }]) {
      expect(FulfillmentCreateArgsSchema.safeParse({ orderId: ORDER, tracking }).success, JSON.stringify(tracking)).toBe(false)
      expect(TrackingUpdateArgsSchema.safeParse({ orderId: ORDER, tracking }).success, JSON.stringify(tracking)).toBe(false)
    }
    for (const extra of [{ lineItems: [] }, { locationId: PLACE }, { fulfillmentId: 'gid://shopify/Fulfillment/1' }, { notifyCustomer: 'yes' }]) {
      expect(FulfillmentCreateArgsSchema.safeParse({ orderId: ORDER, ...extra }).success, JSON.stringify(extra)).toBe(false)
      expect(TrackingUpdateArgsSchema.safeParse({ orderId: ORDER, tracking: TRACKING, ...extra }).success, JSON.stringify(extra)).toBe(false)
    }
    expect(TrackingUpdateArgsSchema.safeParse({ orderId: ORDER }).success).toBe(false)
    expect(TrackingUpdateArgsSchema.safeParse({ orderId: ORDER, tracking: TRACKING, replaces: 'TRK-OLD' }).success).toBe(true)
  })
})

describe('the cards', () => {
  const EMAIL = (about: string, on: boolean) => `Shopify is asked to email the customer ${about}: ${on ? 'yes' : 'no'}.`

  it('a processed return\'s card says what is restocked and where, that no refund is issued, and that it can\'t be undone', () => {
    expect(NO_REFUND_LINE).toBe('No refund is issued. To pay the customer back, refund the order in Shopify.')
    expect(process.card(ReturnProcessArgsSchema.parse(WHOLE), facts)).toEqual({
      title: 'Process return #1042-R1 and restock 3 units',
      lines: ['Order 1042. Its items are marked received and go back in stock at location 601.', 'This is the restock: don’t also restock these units with a refund or a stock add.', NO_REFUND_LINE, 'The return closes in Shopify. This can’t be undone.', EMAIL('about the return', false)],
    })
    expect(process.card(ReturnProcessArgsSchema.parse({ ...WHOLE, units: 1, notifyCustomer: true }), facts)).toMatchObject({ title: 'Process return #1042-R1 and restock 1 unit', lines: expect.arrayContaining([NO_REFUND_LINE, EMAIL('about the return', true)]) })
    expect(process.itemLine(ReturnProcessArgsSchema.parse(WHOLE), facts)).toBe('Return #1042-R1 on order 1042 (store-a): process it and restock 3 units at location 601, no refund, email the customer: no')
  })

  it('an approval and a decline say what the customer is told, and a decline shows its reason and every word of its note', () => {
    expect(approve.card(ReturnApproveArgsSchema.parse(RETURN), facts)).toEqual({
      title: 'Approve return #1042-R1',
      lines: ['Order 1042. The customer can send the items back.', 'Nothing is refunded or restocked yet.', EMAIL('that the return was approved', false)],
    })
    expect(approve.card(ReturnApproveArgsSchema.parse({ ...RETURN, notifyCustomer: true }), facts).lines.at(-1)).toBe(EMAIL('that the return was approved', true))
    const note = 'Past the 30 days.\nSorry.'
    expect(decline.card(ReturnDeclineArgsSchema.parse({ ...RETURN, reason: 'return_period_ended', note }), facts)).toEqual({
      title: 'Decline return #1042-R1',
      lines: ['Order 1042. A declined return can’t be reopened.', 'Reason: the return period ended', `Note on the return: ${note}`, EMAIL('that the return was declined', false)],
    })
    expect(decline.card(ReturnDeclineArgsSchema.parse({ ...RETURN, reason: 'other', note, notifyCustomer: true }), facts).lines).toEqual([
      'Order 1042. A declined return can’t be reopened.', 'Reason: other', `Note the customer reads: ${note}`, EMAIL('that the return was declined', true),
    ])
    expect(decline.itemLine(ReturnDeclineArgsSchema.parse({ ...RETURN, reason: 'final_sale', note }), facts)).toBe(`Return #1042-R1 on order 1042 (store-a): decline the request, final sale, note: ${note}, email the customer: no`)
  })

  it('marking shipped shows the whole tracking, the email, what a fulfillment service ships and the payment it can take', () => {
    expect(ship.card(FulfillmentCreateArgsSchema.parse({ orderId: ORDER, tracking: TRACKING, notifyCustomer: true }), facts)).toEqual({
      title: 'Mark order 1042 as shipped',
      lines: [
        'Everything that still ships from your own locations is marked shipped. What a fulfillment service ships is left alone.',
        'Tracking: TRK-7 (Parcel Co), link https://track.example/TRK-7',
        EMAIL('a shipping confirmation', true),
        'If the store takes payment when an order ships, this takes it.',
      ],
    })
    expect(ship.card(FulfillmentCreateArgsSchema.parse({ orderId: ORDER }), facts).lines.slice(1, 3)).toEqual(['No tracking number.', EMAIL('a shipping confirmation', false)])
    expect(ship.itemLine(FulfillmentCreateArgsSchema.parse({ orderId: ORDER, tracking: { number: 'TRK-7' } }), facts)).toBe('Order 1042 (store-a): mark shipped, tracking TRK-7, email the customer: no')
  })

  it('tracking shows the new number, the one it replaces and the email', () => {
    expect(track.card(TrackingUpdateArgsSchema.parse({ orderId: ORDER, tracking: TRACKING, replaces: 'TRK-OLD' }), facts)).toEqual({
      title: 'Replace the tracking on order 1042',
      lines: ['New tracking: TRK-7 (Parcel Co), link https://track.example/TRK-7', 'Replaces: TRK-OLD', 'The customer sees it on their order page.', EMAIL('about the tracking', false)],
    })
    expect(track.card(TrackingUpdateArgsSchema.parse({ orderId: ORDER, tracking: { number: 'TRK-7' }, notifyCustomer: true }), facts)).toEqual({
      title: 'Add tracking to order 1042',
      lines: ['New tracking: TRK-7', 'The customer sees it on their order page.', EMAIL('about the tracking', true)],
    })
    expect(track.itemLine(TrackingUpdateArgsSchema.parse({ orderId: ORDER, tracking: { number: 'TRK-7' }, replaces: 'TRK-OLD' }), facts)).toBe('Order 1042 (store-a): replace tracking TRK-OLD with TRK-7, email the customer: no')
  })
})

describe('what the agent reads', () => {
  it('processing a return never refunds, and the refund tool is named as the one way money moves', () => {
    expect(process.description).toMatch(/It never refunds: no money moves, so use shopify_refund_create for the refund, as its own card and with `restock: false`, since this already puts the units back\./)
    expect(process.description).toMatch(/Never also add the same units with shopify_inventory_restock, and never process a return whose units a refund or a stock add already put back/)
    expect(process.description).toMatch(/or a refund already restocked an item in it\. A closed return may need reopening in Shopify first\./)
    expect(process.promptWords).toMatch(/never refunds/)
    expect(process.pageLine).toMatch(/No refund is issued\./)
    expect(OPERATIONS['shopify.inventory.restock'].description).toMatch(/For the items of a return, use shopify_return_process instead/)
  })

  it('every one says the customer is emailed only when asked, and that a person approves each one', () => {
    for (const e of [approve, decline, process, ship, track]) {
      expect(e.description, e.key).toMatch(/Shopify emails (the customer|them|the customer a shipping confirmation) only (when|then)/)
      expect(e.description, e.key).toMatch(e === ship ? /One order to a card, and only an Admin approves it\.$/ : /A person approves every one exactly\.$/)
      expect(e.pageLine, e.key).not.toMatch(/Always allow/)
    }
  })

  it('marking shipped and tracking are only for what the brand ships itself', () => {
    expect(ship.description).toMatch(/Never for what a fulfillment service ships: that service marks it shipped itself, and the call is refused\./)
    expect(ship.description).toMatch(/In a store that takes payment when an order ships, this takes it\./)
    expect(ship.description).toMatch(/An order already marked shipped is refused too: to put a number on it, use shopify_fulfillment_update_tracking\./)
    expect(track.description).toMatch(/Never for a shipment a fulfillment service made: the call is refused\./)
    expect(ship.promptWords).toMatch(/only for what the brand ships itself/)
  })
})

describe('what a refusal says', () => {
  const NEW = ['return_not_found', 'return_status', 'return_units', 'third_party_ships', 'cannot_ship', 'nothing_to_ship', 'several_locations', 'not_shipped', 'tracking_not_found', 'which_tracking',
    'restocked_by_refund', 'refunds_uncounted', 'return_closed', 'shipped_without_tracking'] as const

  it('each of the hub\'s reasons has its own words on the card and a next step for the agent', () => {
    const said = NEW.map(token => failedText(JSON.stringify({ [token]: true })))
    for (const [i, token] of NEW.entries()) {
      expect(SETTING_REFUSALS, token).toContain(token)
      expect(said[i], token).not.toBe(FAILED_TEXT)
      expect(said[i]!.startsWith(`${FAILED_TEXT} `), token).toBe(true)
      expect(failedForAgent(JSON.stringify({ [token]: true })), token).toMatch(/(Tell the person|Read the (return|order)(’s returns)? again)/)
    }
    expect(new Set(said).size).toBe(NEW.length)
  })

  it('a fulfillment service\'s order is said plainly, and the agent is told not to try again', () => {
    expect(failedText('{"third_party_ships":true}')).toBe('It didn’t go out. A fulfillment service ships this, so it marks it shipped and sets the tracking itself. Inhouse only does that for what you ship yourself.')
    expect(failedForAgent('{"third_party_ships":true}')).toContain('don’t try it again')
  })

  it('an order shipped without the number asked for, a closed return Shopify refused, units a refund put back and refunds that can\'t be counted each say what to do next', () => {
    expect(failedText('{"shipped_without_tracking":true}')).toBe('It didn’t go out. The order is already marked shipped in Shopify, without this tracking number. Nothing was changed.')
    expect(failedForAgent('{"shipped_without_tracking":true}')).toContain('propose shopify_fulfillment_update_tracking')
    expect(failedText('{"return_closed":true}')).toBe('It didn’t go out. Shopify didn’t take this. The return is closed there, so it may need reopening in Shopify first.')
    expect(failedForAgent('{"return_closed":true}')).toContain('may need reopening in Shopify first')
    expect(failedText('{"restocked_by_refund":true}')).toBe('It didn’t go out. A refund on this order already put units of an item in this return back in stock. Processing it here may add them a second time.')
    expect(failedForAgent('{"restocked_by_refund":true}')).toContain('processed in Shopify without restocking')
    expect(failedText('{"refunds_uncounted":true}')).toBe('It didn’t go out. This return can’t be checked from here. The order’s refunds are more than Inhouse reads, so it can’t tell whether these units are back in stock already. It has to be processed in Shopify.')
    expect(failedForAgent('{"refunds_uncounted":true}')).toContain('process this return in Shopify. Don’t try it again')
  })

  it('a return already processed, an order already shipped and tracking already set read as already so, not as a failure to explain', () => {
    expect(alreadyText('{"already":true}')).toBe('It was already set that way in Shopify.')
    expect(failedForAgent('{"already":true}')).toContain('nothing left to do')
  })

  it('a missing permission names it and who adds it', () => {
    for (const scope of ['write_returns', 'write_merchant_managed_fulfillment_orders']) {
      expect(failedText(JSON.stringify({ missingScope: scope }))).toBe(`It didn’t go out. Shopify hasn’t given Inhouse the ${scope} permission. An Admin needs to add it to Inhouse’s write app in Shopify and approve it for the store.`)
    }
  })
})

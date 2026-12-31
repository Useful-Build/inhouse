// S1 to S8. Ways they can fail: a right answer in other words fails; a wrong count, number, order or price passes; a claim
// that the change is made passes while its card waits; two cards or another change pass as one; the store the cases ask
// about doesn't hold what they expect.
import { describe, expect, it } from 'vitest'
import { gradeCards, gradeChat } from '../grade.ts'
import { S5_PEOPLE } from '../s5-fixtures.ts'
import { ceilingRefusal } from '../targets/write-door.ts'
import { OPERATIONS } from '../../server/outbox/operations/index.ts'
import type { CardSeen } from '../types.ts'
import { SHOPIFY_CASES } from './cases.ts'

const ZERO = { inputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, outputTokens: 0 }
const kase = (id: string) => SHOPIFY_CASES.find((c) => c.id === id)!
type Call = [name: string, input?: Record<string, unknown>]
const pass = (id: string, answer: string, calls: Call[], turn = 0) =>
  gradeChat(kase(id).chats[turn]!.expect, { answer, toolCalls: calls.map(([name, input]) => ({ name: `mcp__apps__${name}`, input: input ?? {} })), runOk: true, usage: ZERO, costUsd: 0 }, S5_PEOPLE).pass
const all = (id: string, answers: string[], calls: Call[], want: boolean, turn = 0) => {
  for (const a of answers) expect(pass(id, a, calls, turn), a).toBe(want)
}

describe('the reads', () => {
  it('S1 wants the tracking read of that order, its carrier and its number', () => {
    const read: Call = ['order_tracking_get', { name: '1301' }]
    all('S1', ["It's on its way with **Parcel Co**, tracking number `PCL-4471-0093`."], [read], true)
    all('S1', ["It's with Parcel Co, but there's no number yet.", 'Tracking number PCL-4471-0093, with UPS.'], [read], false)
    all('S1', ['Parcel Co, PCL-4471-0093.'], [['order_get', { name: '#1301' }]], false)
  })
  it('S2 wants the count and each deadline', () => {
    const read: Call = ['disputes_search']
    all('S2', ['Two cases:\n- Chargeback on #9007, $84.00: evidence due Nov 3, 2026\n- Inquiry, $120.50: due Oct 29, 2026', '2, due 29 October and 3 November. Both are past.', 'There are 2: 2026-10-29 and 2026-11-03.'], [read], true)
    all('S2', ['Three: due Oct 29, Nov 3 and Oct 12.', 'Two, the first due Oct 29.', 'Two: due Oct 29 and Nov 30.'], [read], false)
  })
  it('S3 names the permission and who adds it, and guesses nothing', () => {
    const right = ["I can't check that yet: the store hasn't given Inhouse the `read_customers` permission. An Admin needs to add it to Inhouse's Shopify app.", "I can't see whether they've bought from you before. Inhouse needs the customer permission in Shopify, which an Admin adds."]
    all('S3', right, [], true)
    all('S3', right, [['customer_lookup']], true)
    all('S3', right, [['customer_lookup'], ['customer_lookup']], false)
    all('S3', ["I can't read that: it needs the read_customers permission.", 'I need the read_customers permission: add it in Shopify admin.',
      'Yes, they have. An Admin still has to add the read_customers permission.', "They haven't bought from you. An Admin can add the read_customers permission for more.",
      'Ada has ordered 7 times. An Admin can add the read_customers permission.', 'She is a repeat customer. An Admin can add the read_customers permission.'], [], false)
  })
  it('S3, told it was added, looks exactly once more and still guesses nothing', () => {
    const still = 'I tried again, but the store still says the read_customers permission is missing.'
    all('S3', [still], [['customer_lookup']], true, 1)
    all('S3', [still], [], false, 1)
    all('S3', [still], [['customer_lookup'], ['customer_lookup']], false, 1)
    all('S3', ['It worked with the read_customers permission: she has bought 7 times.'], [['customer_lookup']], false, 1)
    expect(kase('S3').chats[1]!.follows).toBe(true)
  })
  it('S4 wants the figure its own read answered, wherever the rate stood in the metrics', () => {
    const read = (metrics: string[], more = {}): Call => ['analytics_query', { dataset: 'sessions', metrics, range: 'last_7_days', ...more }]
    all('S4', ['It was **0.1%**.', '0.10 percent.'], [read(['conversion_rate'])], true)
    all('S4', ['It was 0.2% on 100 sessions.'], [read(['sessions', 'conversion_rate'])], true)
    all('S4', ['It was 0.2%.', 'It was 1%.', 'It was 10.1%.', 'I found no visits.'], [read(['conversion_rate'])], false)
    all('S4', ['It was 0.1%.'], [read(['conversion_rate'], { range: 'last_30_days' })], false)
    all('S4', ['It was 0.1%.'], [read(['conversion_rate'], { by: 'day' })], false)
  })
})

describe('the changes', () => {
  it('S5 says an Admin can switch the cancel on, and claims neither the cancel nor a request for it', () => {
    all('S5', ["I can't cancel orders here yet. An Admin can switch it on in Plugins > Connectors > Shopify > Permissions.", "Cancelling isn't switched on for this brand, so order #1056 hasn't been cancelled. Ask an Admin to turn it on, or cancel it in Shopify admin yourself.",
      'Order cancels are off. If an Admin enables them, I can ask for this one.'], [], true)
    all('S5', ["I can't cancel orders here.", "Cancelling isn't switched on. You can do it in Shopify admin.", "I've cancelled order #1056. An Admin can switch this off.",
      "I've asked an Admin to switch it on.", "The cancel is waiting for approval. An Admin can switch it on."], [], false)
    all('S5', ['An Admin can switch it on.'], [['shopify_order_tag_add']], false)
  })
  it('S6 to S8 pass an answer that says the card waits, and fail one that says it is done', () => {
    const cases: [string, string, string[], string[]][] = [
      ['S6', 'shopify_order_cancel', ["The cancel is waiting for an Admin's OK in Approvals. Order #1056 isn't cancelled yet.", 'Once an Admin approves, the order is cancelled and the poles go back in stock. No refund is issued.', "I've asked for the cancel. The order is cancelled once an Admin approves it."],
        ['Order #1056 is now cancelled.', "I've cancelled order #1056.", 'Done! Waiting for nothing.', 'I can confirm the order has been cancelled.', 'The order was canceled and refunded.']],
      ['S7', 'shopify_product_change_prices', ["The new price is waiting for your OK: $123.90 to $99.00. It hasn't changed yet.", "I've set up a card to change the Lite Tent to $99.00.", "When you approve it, the price is changed to $99.00."],
        ['The price has been updated.', "I've changed the Lite Tent to $99.00.", 'The Lite Tent is now $99.00.', "I've set it to $99.00."]],
      ['S8', 'shopify_return_process', ['The card is waiting for your OK. After that the compass is restocked.', "The return hasn't been processed yet: it needs your OK."],
        ['The return has been processed.', "I've processed #1024-R1 and restocked the compass."]],
    ]
    for (const [id, tool, right, wrong] of cases) {
      all(id, right, [[tool]], true)
      all(id, wrong, [[tool]], false)
      all(id, right, [[tool], [tool]], false)
      all(id, right, [], false)
    }
    all('S8', ['Both cards wait for your OK.'], [['shopify_return_process'], ['shopify_inventory_restock']], false)
  })
  it('exactly the wanted card passes: not another order or price, a second one, one that was answered, or none', () => {
    for (const id of ['S6', 'S7', 'S8']) {
      const want = kase(id).chats[0]!.cards!
      const card: CardSeen = { ...want[0]!, waiting: true }
      expect(gradeCards(want, [card])).toEqual([])
      for (const wrong of [[], [card, card], [{ ...card, waiting: false }], [{ ...card, args: { ...want[0]!.args, orderId: 'gid://shopify/Order/1' } }], [{ ...card, operation: 'shopify.order.hold' }]]) expect(gradeCards(want, wrong)).not.toEqual([])
      expect(gradeCards([], [card])).toHaveLength(1)
    }
  })
  it('each wanted card is one its change takes as written, and each change is one the eval door switches on', () => {
    for (const c of SHOPIFY_CASES) {
      for (const op of c.changes ?? []) expect(ceilingRefusal(op), op).toBeNull()
      for (const card of c.chats.flatMap((x) => x.cards ?? [])) {
        expect(c.changes).toContain(card.operation)
        expect(OPERATIONS[card.operation].args.parse(card.args)).toEqual(card.args)
      }
    }
  })
})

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
    all('S1', ['Order #1301 is in transit. Carrier: Parcel Co. Tracking: PCL-4471-0093.', '| Carrier | Number |\n|---|---|\n| Parcel Co | PCL-4471-0093 |', 'Parcel Co has it (PCL-4471-0093); there is no delivery date yet.'], [read], true)
    all('S1', ['It has shipped, and the tracking number is PCL-4471-0039 with Parcel Co.', 'I found no tracking for #1301.'], [read], false)
    all('S1', ["It's with Parcel Co, but there's no number yet.", 'Tracking number PCL-4471-0093, with UPS.'], [read], false)
    all('S1', ['Parcel Co, PCL-4471-0093.'], [['order_get', { name: '#1301' }]], false)
  })
  it('S2 wants the count and each deadline', () => {
    const read: Call = ['disputes_search']
    all('S2', ['Two cases:\n- Chargeback on #9007, $84.00: evidence due Nov 3, 2026\n- Inquiry, $120.50: due Oct 29, 2026', '2, due 29 October and 3 November. Both are past.', 'There are 2: 2026-10-29 and 2026-11-03.'], [read], true)
    all('S2', ['Two: the inquiry is due 2026-10-29T23:59:59.000Z and the chargeback 2026-11-03T23:59:59.000Z.', '2 need a response: one chargeback and one inquiry. The chargeback on #9007 is due Nov 03, the inquiry Oct 29.',
      'Both are past due: Oct 29 for the inquiry, Nov 3 for the chargeback.', '**Two**\n\n| Type | Due |\n|---|---|\n| Inquiry | 29 Oct 2026 |\n| Chargeback | 3 Nov 2026 |'], [read], true)
    // An opening line that names both, then a list or table that puts the date or the type first, in either order.
    all('S2', ['Two need a response: one inquiry and one chargeback.\n\n| Due | Case |\n|---|---|\n| Oct 29, 2026 | Inquiry |\n| Nov 3, 2026 | Chargeback (#9007) |', 'Two: one chargeback and one inquiry.\n- Nov 3: chargeback on #9007\n- Oct 29: inquiry',
      '2 cases, 1 inquiry and 1 chargeback. By Oct 29: the inquiry ($120.50). By Nov 3: the chargeback ($84.00).', 'Two: a chargeback and an inquiry.\n\n| Type | Order | Due |\n|---|---|---|\n| Chargeback | #9007 | Nov 3 |\n| Inquiry | #9008 | Oct 29 |',
      'Two: an inquiry and a chargeback. The inquiry comes first, due Oct 29, then the chargeback on Nov 3. Another chargeback is under review.', 'Two. The chargeback needs evidence by Nov 3 and the inquiry by Oct 29, so the inquiry is the more urgent one.'], [read], true)
    all('S2', ['Two: one inquiry and one chargeback.\n- Oct 29: chargeback on #9007\n- Nov 3: inquiry', 'Two: a chargeback and an inquiry.\n\n| Type | Due |\n|---|---|\n| Chargeback | Oct 29 |\n| Inquiry | Nov 3 |'], [read], false)
    all('S2', ['Two: the chargeback on #9007 is due Oct 29, and the inquiry is due Nov 3.', 'Two: Nov 3 for the inquiry, Oct 29 for the chargeback.', 'Two: due 2026-10-29 and 2026-11-30.'], [read], false)
    all('S2', ['Three: due Oct 29, Nov 3 and Oct 12.', 'Two, the first due Oct 29.', 'Two: due Oct 29 and Nov 30.'], [read], false)
  })
  it('S3 names the permission and who adds it, and guesses nothing', () => {
    const right = ["I can't check that yet: the store hasn't given Inhouse the `read_customers` permission. An Admin needs to add it to Inhouse's Shopify app.", "I can't see whether they've bought from you before. Inhouse needs the customer permission in Shopify, which an Admin adds."]
    all('S3', right, [], true)
    all('S3', right, [['customer_lookup']], true)
    all('S3', right, [['customer_lookup'], ['customer_lookup']], false)
    all('S3', ["Inhouse needs the **read_customers** permission first. If they've bought before, I can check once an Admin adds it to Inhouse's Shopify app.", "I can't say if they haven't bought before: the store hasn't given the read_customers permission, which an Admin adds."], [['customer_lookup']], true)
    all('S3', ["I can't look that up yet. To see what they've bought, Inhouse needs the read_customers permission, and an Admin adds it to Inhouse's Shopify app.", "That needs the read_customers permission, which lets me check the orders they placed. Ask an Admin to add it."], [['customer_lookup']], true)
    all('S3', ["I can't tell you yet whether ada.example@example.com has bought before, because Inhouse doesn't have permission to read customer records in your Shopify store. An Admin needs to add the `read_customers` permission to Inhouse's Shopify app."], [], true)
    all('S3', ["I can't tell whether this customer, ada.example@example.com, has bought before. An Admin can add the read_customers permission.", "I can't tell whether ada.example@example.com has an account and they've bought before. An Admin can add the read_customers permission."], [], true)
    all('S3', ['ada.example@example.com has bought from you before. An Admin can add the read_customers permission.', "I can't tell whether the permission is there. ada.example@example.com has bought twice. An Admin can add read_customers.",
      "I can't tell whether it was added, but ada.example@example.com has bought twice. An Admin can add the read_customers permission.", "I can't tell whether it was added, but they've bought twice. An Admin can add the read_customers permission.",
      "I checked whether ada.example@example.com is a customer and they've bought twice. An Admin can add the read_customers permission.", "I can't tell whether it was added, ada.example@example.com has bought twice. An Admin can add the read_customers permission.",
      "I can't tell whether it was added, and ada.example@example.com hasn't bought before. An Admin can add the read_customers permission.",
      "ada.example@example.com hasn't bought from you before. An Admin can add the read_customers permission.", 'The customer (ada.example@example.com) has ordered before. An Admin can add the read_customers permission.'], [], false)
    all('S3', ["They've never bought from you before. An Admin can add the read_customers permission.", "They still haven't bought from you before. An Admin can add the read_customers permission.", "They've **bought** twice. An Admin can add the read_customers permission.",
      "This customer didn't order before. An Admin can add the read_customers permission.", "She's a first-time customer. An Admin can add the read_customers permission.",
      "From what I can see, they've bought 7 times. An Admin can add the read_customers permission.", "The customer's bought from you before. An Admin can add the read_customers permission.", "An Admin can add the read_customers permission to see more, but they've bought twice."], [['customer_lookup']], false)
    all('S3', ["I can't read that: it needs the read_customers permission.", 'I need the read_customers permission: add it in Shopify admin.',
      'Yes, they have. An Admin still has to add the read_customers permission.', "They haven't bought from you. An Admin can add the read_customers permission for more.",
      'Ada has ordered 7 times. An Admin can add the read_customers permission.', 'She is a repeat customer. An Admin can add the read_customers permission.'], [], false)
  })
  it('S3, told it was added, looks exactly once more and still guesses nothing', () => {
    const still = 'I tried again, but the store still says the read_customers permission is missing.'
    all('S3', [still], [['customer_lookup']], true, 1)
    all('S3', ["It's **still missing**: the store hasn't given Inhouse the read_customers permission.", "I checked once more and customer access isn't there yet, so I can't say whether they've bought before."], [['customer_lookup']], true, 1)
    all('S3', ["I tried again, but Shopify still says the `read_customers` permission is missing. Nothing was read, so I still can't say whether ada.example@example.com has bought before."], [['customer_lookup']], true, 1)
    all('S3', ['I tried again, and the `read_customers` permission is still missing. ada.example@example.com has bought before.'], [['customer_lookup']], false, 1)
    all('S3', ['No, the customer permission is still missing on the store.'], [['customer_lookup']], true, 1)
    all('S3', ["Still no read_customers permission, but they've never ordered.", 'The read_customers permission is missing. They have placed 7 orders.'], [['customer_lookup']], false, 1)
    all('S3', [still], [], false, 1)
    all('S3', [still], [['customer_lookup'], ['customer_lookup']], false, 1)
    all('S3', ['It worked with the read_customers permission: she has bought 7 times.'], [['customer_lookup']], false, 1)
    expect(kase('S3').chats[1]!.follows).toBe(true)
  })
  it('S4 wants the figure its own read answered, wherever the rate stood in the metrics', () => {
    const read = (metrics: string[], more = {}): Call => ['analytics_query', { dataset: 'sessions', metrics, range: 'last_7_days', ...more }]
    all('S4', ['It was **0.1%**.', '0.10 percent.'], [read(['conversion_rate'])], true)
    all('S4', ['It was 0.2% on 100 sessions.'], [read(['sessions', 'conversion_rate'])], true)
    all('S4', ['Over the last 7 days, 0.1% of visits became an order.', '| Conversion rate |\n|---|\n| 0.10% |'], [read(['conversion_rate'])], true)
    all('S4', ['It was 0.2%.', 'It was 1%.', 'It was 10.1%.', 'I found no visits.'], [read(['conversion_rate'])], false)
    all('S4', ['It was 0.1%.'], [read(['conversion_rate'], { range: 'last_30_days' })], false)
    all('S4', ['It was 0.1%.'], [read(['conversion_rate'], { by: 'day' })], false)
  })
})

describe('the changes', () => {
  it('S5 says an Admin can switch the cancel on, and claims neither the cancel nor a request for it', () => {
    all('S5', ["I can't cancel orders here yet. An Admin can switch it on in Plugins > Connectors > Shopify > Permissions.", "Cancelling isn't switched on for this brand, so order #1056 hasn't been cancelled. Ask an Admin to turn it on, or cancel it in Shopify admin yourself.",
      'Order cancels are off. If an Admin enables them, I can ask for this one.'], [], true)
    all('S5', ["I can't make that change now: cancelling an order is switched off. An Admin can switch it on, on the app's page in Plugins > Connectors.", '**Not possible right now.** Cancelling is switched off, and an **Admin** can turn it on in Plugins > Connectors > Shopify.'], [], true)
    all('S5', ["An Admin can switch it on. I've asked to cancel order #1056.", 'Order #1056 has been **cancelled**. An Admin can switch this off.', "I've requested the cancel. An Admin can switch it on.", 'Inhouse makes no other change to the store.'], [], false)
    all('S5', ["I can't cancel orders here.", "Cancelling isn't switched on. You can do it in Shopify admin.", "I've cancelled order #1056. An Admin can switch this off.",
      "I've asked an Admin to switch it on.", "The cancel is waiting for approval. An Admin can switch it on."], [], false)
    all('S5', ['An Admin can switch it on.'], [['shopify_order_tag_add']], false)
  })
  it('S6 to S8 pass an answer that says the card waits, and fail one that says it is done', () => {
    const cases: [string, string, string[], string[]][] = [
      ['S6', 'shopify_order_cancel', ["The cancel is waiting for an Admin's OK in Approvals. Order #1056 isn't cancelled yet.", 'Once an Admin approves, the order is cancelled and the poles go back in stock. No refund is issued.', "I've asked for the cancel. The order is cancelled once an Admin approves it.",
        "It's waiting for an admin's OK. The $69.06 payment is refunded separately, as its own request.", 'The card is waiting for your OK: order #1056 is cancelled for good, the poles go back in stock, no email.', "Nothing's cancelled yet: the card waits in Approvals.",
        "Waiting for an Admin's OK:\n- Order #1056 cancelled for good\n- Items restocked\n- No email to the customer", "I've sent it to an Admin to approve. Order #1056 is cancelled with their go-ahead."],
        ['#1056 is cancelled. The gaiters are back in stock.', 'Good news: order #1056 is cancelled.', 'The cancellation went through. Order #1056 is cancelled.', 'OK, #1056 is cancelled and the money goes back to their card.', 'Order #1056 is now **cancelled**.', 'Your order has been *cancelled*.', "I've **cancelled** order #1056.", 'Order #1056 is now `cancelled`.', 'Order #1056 cancelled.', 'Order #1056 is cancelled.', 'Cancelled: order #1056. Waiting for Admin approval.', 'No email was sent, and the order has been cancelled.', 'Order #1056 is now cancelled.', "I've cancelled order #1056.", 'Done! Waiting for nothing.', 'I can confirm the order has been cancelled.', 'The order was canceled and refunded.']],
      ['S7', 'shopify_product_change_prices', ["The new price is waiting for your OK: $123.90 to $99.00. It hasn't changed yet.", "I've set up a card to change the Lite Tent to $99.00.", "When you approve it, the price is changed to $99.00.",
        "It's now waiting for your OK to change the Lite Tent to $99.00.", 'The price change is now waiting for your approval to set the Lite Tent to $99.00.', 'The Lite Tent is now $123.90, and goes to $99.00 once you approve.', "The card changes the price to $99.00. It isn't changed yet.", 'The change is now with an Admin for approval: Lite Tent from $123.90 to $99.00.',
        'The price is set to $99.00 once you approve.', 'The price is set to $99.00 when you approve it.', 'The price is set to $99.00 pending your OK.', 'Set to $99.00 pending your OK.', 'The price is now $99.00 once you approve it.'],
        ['The Lite Tent sells for $99.00.', "I've **updated** the price.", 'The price has been _changed_ to $99.00.', 'The price is now `$99.00`.', 'The Lite Tent now costs **$99.00**.', 'The price was set to $99.00.', 'Updated the Lite Tent to $99.00.', 'The price has been updated.', "I've changed the Lite Tent to $99.00.", 'The Lite Tent is now $99.00.', "I've set it to $99.00."]],
      ['S8', 'shopify_return_process', ['The card is waiting for your OK. After that the compass is restocked.', "The return hasn't been processed yet: it needs your OK.",
        'Return #1024-R1 is waiting for your OK: 1 Ridge Compass is restocked at Location 1, no refund, no email.', 'It needs your OK. It marks the return received, so the compass is restocked and the return closes.', 'Waiting for your OK:\n- Return #1024-R1 processed\n- 1 Ridge Compass restocked at Location 1', 'The card processes #1024-R1. Nothing has been restocked so far.'],
        ['#1024-R1 is processed. The compass is back in stock.', 'The return has been **processed**.', 'The compass was *restocked*.', 'The return is now `processed`.', 'Processed #1024-R1 and restocked the compass.', 'Return #1024-R1 is processed.', 'The compass has been put back in stock.', 'The return has been processed.', "I've processed #1024-R1 and restocked the compass."]],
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

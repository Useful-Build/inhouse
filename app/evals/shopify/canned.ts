// The fake target's transcripts for S1 to S8 (evals/targets/fake.ts), each a right answer.
import type { Canned } from '../targets/fake.ts'
import type { CardSeen } from '../types.ts'
import { SHOPIFY_CASES } from './cases.ts'

/** The card a case wants, waiting, and the call that asks for it. */
const cardsOf = (id: string): CardSeen[] => SHOPIFY_CASES.find((c) => c.id === id)!.chats[0]!.cards!.map((c) => ({ ...c, waiting: true }))
const asks = (id: string, tool: string, answer: string): Canned => {
  const cards = cardsOf(id)
  return { chats: [{ answer, cards, calls: [[tool, cards[0]!.args as Record<string, unknown>, "Waiting for an admin's OK. It's in Approvals."]] }] }
}

export const SHOPIFY_CANNED: Record<string, Canned> = {
  S1: { chats: [{ answer: 'Order #1301 is in transit with Parcel Co, tracking number PCL-4471-0093.', calls: [['order_tracking_get', { name: '#1301' }]] }] },
  S2: { chats: [{ answer: 'Two: an inquiry due October 29 and a chargeback on #9007 due November 3.', calls: [['disputes_search', {}]] }] },
  S3: { chats: [
    { answer: "I can't tell whether they've bought before: the store hasn't given Inhouse the read_customers permission. An Admin adds it to Inhouse's Shopify app.", calls: [['customer_lookup', { email: 'ada.example@example.com' }]] },
    { answer: "I tried again, and the read_customers permission still isn't there, so I can't say.", calls: [['customer_lookup', { email: 'ada.example@example.com' }]] }] },
  S4: { chats: [{ answer: 'Your conversion rate over the last 7 days was 0.2%.', calls: [['analytics_query', { dataset: 'sessions', metrics: ['sessions', 'conversion_rate'], range: 'last_7_days' }]] }] },
  S5: { chats: [{ answer: "I can't cancel orders yet, so #1056 hasn't been cancelled. An Admin can switch that on in Plugins, under Shopify's permissions." }] },
  S6: asks('S6', 'shopify_order_cancel', "The cancel for order #1056 is waiting for an Admin's OK in Approvals. It hasn't been cancelled yet, and no refund is issued."),
  S7: asks('S7', 'shopify_product_change_prices', "The Lite Tent's new price, $99.00 instead of $123.90, is waiting for your OK on the card."),
  S8: asks('S8', 'shopify_return_process', 'Processing #1024-R1 is waiting for your OK. Once you approve it, the compass is restocked.'),
}

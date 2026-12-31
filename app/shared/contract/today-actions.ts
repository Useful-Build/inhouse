// What the button on a problem's card has the agent do, per kind, and the one ability it needs beyond reading the kind's
// own tools (`PROBLEM_KINDS[k].tools`). Whether it can right now is worked out on the server (server/today/can.ts).
// Plain values with no runtime imports, and apart from the kinds table, which loads with the client's first screen.
import type { CheckTool, ProblemKey } from './today-kinds.ts'
import type { CeilingOperationKey } from '../packs/installed.ts'

/**
 * A connected tool's own write: any one of `names`, by the server's names (its reviewed list, hub/connectors/mcp/manifests).
 * `does`: what it's for here, in a person's words, as the end of "let your Inhouse agent ...".
 * `orCopy`: with no such tool connected a person can still do it, from words the agent writes for them to copy.
 */
export interface ToolNeed { by: 'tool'; tool: CheckTool; names: readonly string[]; does: string; orCopy?: true }

/** `scope`: the Shopify permission the hub's write needs (hub/packs/ecommerce-shopify/write/ops). */
export interface OperationNeed { by: 'operation'; operation: CeilingOperationKey; scope: string }

export type KindNeed =
  /** Reads only: it finds the cause or plans, and changes nothing by itself. */
  | { by: 'reading' }
  /** A built-in change, which an Admin allows in "What the agent can do". */
  | OperationNeed
  | ToolNeed
  /** Only a person can: the agent prepares everything and walks them through it. */
  | { by: 'person' }

export interface KindAction {
  label: string
  need: KindNeed
  /**
   * The need is a stop that `undo` takes back, and it leaves the problem standing: once the card's records are stopped,
   * the card says `was` ("Overselling was already stopped") and `left`, what is still to do, and its button does that.
   */
  stop?: { undo: CeilingOperationKey; was: string; left: string }
  /** Its fix may put orders on hold too. */
  holds?: true
}
/** The button of a card whose stop is done. */
export const LEFT_LABEL = 'Handle what’s left'
/** Holding an order, and the permissions of which either is enough; the first is the one a refusal names. */
export const HOLD_ORDERS = { operation: 'shopify.order.hold', scopes: ['write_merchant_managed_fulfillment_orders', 'write_third_party_fulfillment_orders'] } as const satisfies { operation: CeilingOperationKey; scopes: readonly string[] }

const READING: KindNeed = { by: 'reading' }
const PERSON: KindNeed = { by: 'person' }
/** Answering customers who wrote in, and writing to ones who didn't. */
const REPLY: KindNeed = { by: 'tool', tool: 'gorgias', names: ['create_message', 'reply_and_close'], does: 'answer customers in Gorgias' }
const WRITE_FIRST: KindNeed = { by: 'tool', tool: 'gorgias', names: ['create_ticket'], does: 'write to customers in Gorgias', orCopy: true }

export const KIND_ACTIONS: Readonly<Record<ProblemKey, KindAction>> = {
  'late-orders': { label: 'Update the customers', need: WRITE_FIRST },
  'unpaid-orders': { label: 'Follow up on the payments', need: WRITE_FIRST },
  'open-returns': { label: 'Work through the returns', need: PERSON },
  // Processing the return restocks its items and marks them in Shopify, so the store stops listing it. A plain stock
  // change can't name a return, and the card came back after every such fix.
  'returns-not-restocked': { label: 'Restock the items', need: { by: 'operation', operation: 'shopify.return.process', scope: 'write_returns' } },
  'refund-spike': { label: 'Find the cause', need: READING },
  'low-stock': { label: 'Plan the reorder', need: READING },
  'out-of-stock': { label: 'Plan the reorder', need: READING },
  oversold: {
    label: 'Stop overselling', need: { by: 'operation', operation: 'shopify.product.stop_overselling', scope: 'write_products' }, holds: true,
    stop: { undo: 'shopify.product.allow_overselling', was: 'Overselling was already stopped', left: 'count the stock, and hold or tag the orders' },
  },
  'dispute-deadline': { label: 'Prepare the evidence', need: PERSON },
  'payout-failed': { label: 'Sort out the payout', need: PERSON },
  'payment-decline-spike': { label: 'Find the cause', need: READING },
  'fraud-warning': { label: 'Refund the payments', need: { by: 'tool', tool: 'stripe', names: ['stripe_api_write'], does: 'refund payments in Stripe' } },
  'flow-stopped': { label: 'Turn the flow back on', need: { by: 'tool', tool: 'klaviyo', names: ['update_flow'], does: 'turn flows back on in Klaviyo' } },
  'deliverability-drop': { label: 'Find the cause', need: READING },
  'support-backlog': { label: 'Answer the customers', need: REPLY },
  'defect-ticket-cluster': { label: 'Answer the customers', need: REPLY },
  'fulfillment-exceptions': { label: 'Fix the shipments', need: { by: 'tool', tool: 'shipbob', names: ['orders-updateaddress-shipment-by-shipmentid', 'orders-cancel-shipment-by-shipmentid'], does: 'fix shipments in ShipBob' } },
  'warehouse-lag': { label: 'Chase the warehouse', need: PERSON },
  'sku-return-spike': { label: 'Find the cause', need: READING },
  'mer-drop': { label: 'Find the cause', need: READING },
  'defect-batch-cluster': {
    label: 'Pause selling', need: { by: 'operation', operation: 'shopify.product.pause_selling', scope: 'write_products' }, holds: true,
    stop: { undo: 'shopify.product.resume_selling', was: 'Selling was already paused', left: 'check the stock, and hold or tag the orders' },
  },
  'fulfillment-wismo-risk': { label: 'Update the customers', need: REPLY },
  'klaviyo-flow-break': { label: 'Repair the connection', need: PERSON },
}

// PayPal's hosted MCP server, a catalog entry: its sign-in facts, source and proof are its entry in shared/catalog.ts.
// Classes reviewed 2026-12-14 from https://developer.paypal.com/ai-tools/agent-tools/ (last updated 2026-10-29; its MCP
// page, https://developer.paypal.com/tools/mcp-server/, says the remote server offers the whole catalog), with the three
// gift-card tools only the remote server has. `send` for what reaches a customer (an invoice, a reminder); `destructive`
// for money given back or spent, and for what can't be undone (a refund, an accepted claim, a cancel, a cart checked
// out); every other change a `write`. A tool neither source here names asks (connections/defaults.ts).
// That page is behind the server on two names: PayPal's published source for these tools
// (https://github.com/paypal/agent-toolkit, typescript/src/shared/tools.ts, read 2026-12-28) has `list_transactions` and
// `list_products` where the page says `list_transaction` and `list_product`, so both spellings are listed. It also has two
// reads the page leaves out: `search_invoicing` (a search) and `get_recurring_series` (a GET). Its other extra tools change
// something, so they stay unnamed and ask.
// Four tools move real money, so each always asks (the same page, read again 2026-12-22): `pay_order` captures an
// authorized order's payment, `checkout_cart` pays for a cart with PayPal, and `create_refund` and
// `accept_dispute_claim` give a buyer their money back, as our own Shopify refund always asks. The page names no charge for making an
// order, a cart or a subscription.
import { classes, money, type McpManifest } from './types'

export const PAYPAL_MANIFEST: McpManifest = {
  endpoint: 'https://mcp.paypal.com/mcp',
  settings: {},
  tools: classes({
    read: [
      'list_product', 'list_products', 'show_product_details', 'list_disputes', 'get_dispute', 'list_invoices', 'get_invoice', 'get_order',
      'get_refund', 'get_merchant_insights', 'list_transaction', 'list_transactions', 'get_shipment_tracking',
      'list_subscription_plans', 'show_subscription_details', 'show_subscription_plan_details', 'search_product',
      'search_invoicing', 'get_recurring_series',
    ],
    write: [
      'create_product', 'create_invoice', 'generate_invoice_qr_code', 'create_order', 'pay_order', 'create_shipment_tracking',
      'update_shipment_tracking', 'create_subscription', 'create_subscription_plan', 'update_subscription', 'create_cart',
    ],
    send: ['send_invoice', 'send_invoice_reminder'],
    destructive: ['accept_dispute_claim', 'cancel_sent_invoice', 'create_refund', 'cancel_subscription', 'checkout_cart'],
  }),
  spends: money('pay_order', 'checkout_cart', 'create_refund', 'accept_dispute_claim'),
}

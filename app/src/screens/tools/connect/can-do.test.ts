// What the connect dialog says a catalog tool can do. Ways it could break, written first:
//  - an entry joins or leaves the catalog and its list doesn't follow;
//  - a line claims something the tool's reviewed manifest doesn't have, or says a tool that asks reads freely;
//  - a tool with nothing reviewed gets a guess, or one that has been reviewed since still says nothing.
import { describe, expect, test } from 'vitest'
import { CATALOG, listedCatalog, type CatalogKey } from '../../../../shared/catalog'
import { CAN_DO } from './can-do'

/** A manifest's fields read here. The rest of its type is the hub's own, which the app's type check leaves out. */
type Reviewed = { endpoint: string; tools: Record<string, string>; spends?: Record<string, unknown>; mediaFields?: Record<string, unknown> }
const files = import.meta.glob<Record<string, unknown>>(
  ['../../../../hub/connectors/mcp/manifests/*.ts', '!**/*.test.ts', '!**/index.ts', '!**/types.ts', '!**/fixtures.ts'], { eager: true })
const isReviewed = (v: unknown): v is Reviewed => typeof v === 'object' && v !== null && 'endpoint' in v && 'tools' in v
const MANIFESTS = Object.values(files).flatMap(f => Object.values(f)).filter(isReviewed)
const manifestOf = (key: string): Reviewed => {
  const endpoint = CATALOG.find(e => e.key === key)?.endpoint
  const m = MANIFESTS.find(x => x.endpoint === endpoint)
  if (m === undefined) throw new Error(`no manifest for ${key}`)
  return m
}

/** The manifest's tools behind each line. */
const BEHIND: Partial<Record<CatalogKey, Record<string, string[]>>> = {
  klaviyo: {
    'Campaigns, flows and their results': ['get_campaigns', 'get_flows', 'get_campaign_report', 'get_flow_report'],
    'Customer profiles, lists and segments': ['get_profiles', 'get_lists', 'get_segments'],
    'Create and edit campaigns, flows and emails': ['create_campaign', 'update_campaign', 'create_flow', 'update_flow', 'create_email_template', 'update_email_template'],
    'Send or schedule campaigns': ['send_campaign', 'schedule_campaign_message'],
    'Update profiles and lists': ['update_profile', 'update_list', 'add_profiles_to_list'],
  },
  notion: {
    'Pages, databases and files': ['notion-list-pages', 'notion-fetch', 'notion-query-data-sources', 'notion-download-attachment'],
    'Comments and meeting notes': ['notion-get-comments', 'notion-query-meeting-notes'],
    'Calendar events': ['notion-calendar-list-events'],
    'Create, edit and delete pages': ['notion-create-pages', 'notion-update-page', 'notion-delete-pages'],
    'Add comments and calendar events': ['notion-create-comment', 'notion-calendar-create-events'],
  },
  airtable: {
    'Bases, tables and records': ['list_bases', 'list_tables_for_base', 'list_records_for_table'],
    'Forms and automations': ['get_form_schema', 'list_automations', 'get_automation'],
    'Add, edit and delete records': ['create_records_for_table', 'update_records_for_table', 'delete_records_for_table'],
    'Create and edit tables and fields': ['create_table', 'update_table', 'create_field', 'update_field'],
    'Create and edit automations': ['create_automation', 'update_automation'],
  },
  mailchimp: {
    'Audiences, segments and contacts': ['mailchimp_get_lists', 'mailchimp_list_segments', 'mailchimp_get_segment_contacts'],
    'Campaigns and their results': ['mailchimp_get_campaigns', 'mailchimp_get_reports_id'],
    'Create and edit campaigns and segments': ['mailchimp_post_campaigns', 'mailchimp_patch_campaigns_id', 'mailchimp_post_lists_id_segments', 'mailchimp_patch_lists_id_segments_id'],
    'Schedule campaigns and send tests': ['mailchimp_post_campaigns_id_actions_schedule', 'mailchimp_post_campaigns_id_actions_test'],
    'Other Mailchimp actions, deletes included': ['mailchimp_call_tool'],
  },
  gorgias: {
    'Tickets and customers': ['list_tickets', 'get_ticket', 'list_customers', 'get_customer'],
    'Macros, rules and tags': ['list_macros', 'list_rules', 'list_tags'],
    'Support reports': ['get_reporting_stats', 'get_ticket_analytics'],
    'Reply to customers and close tickets': ['create_message', 'reply_and_close'],
    'Edit tickets, macros and rules': ['update_tickets', 'update_macro', 'update_rule'],
  },
  stripe: {
    'Your balance': ['get_balance_summary'],
    'Payments, customers and invoices': ['stripe_api_read', 'stripe_api_search'],
    'Make refunds, payouts and charges': ['stripe_api_write'],
    'Cancel, void or delete records': ['stripe_api_write'],
    'Send money and move it between balances': ['send_money', 'transfer_money'],
  },
  paypal: {
    'Orders, invoices and transactions': ['get_order', 'list_invoices', 'list_transaction'],
    'Disputes, refunds and subscriptions': ['list_disputes', 'get_refund', 'show_subscription_details'],
    'Create and send invoices': ['create_invoice', 'send_invoice'],
    'Give refunds and accept disputes': ['create_refund', 'accept_dispute_claim'],
    'Collect order payments and pay for carts': ['pay_order', 'checkout_cart'],
  },
  customerio: {
    "What's in your Customer.io account": ['cio_read_api'],
    "Add and edit what's in your account": ['cio_write_api'],
    'Send messages and start broadcasts': ['cio_write_api'],
    'Delete from your account': ['cio_delete_api'],
  },
  shipbob: {
    'Orders, shipments and tracking': ['lookup-order', 'search-shipments', 'tracking-get-tracking'],
    'Products, stock and returns': ['products-get-product', 'inventory-get-inventory-level', 'returns-get-return'],
    'ShipBob invoices and fees': ['billing-get-invoices', 'billing-get-transaction-fees'],
    'Create and cancel orders': ['orders-create-order', 'orders-cancel-order-by-orderid'],
    'Edit products, returns and shipping addresses': ['products-update-product-by-productid', 'returns-update-return-by-id', 'orders-updateaddress-shipment-by-shipmentid'],
  },
  loopreturns: {
    'Returns and their history': ['list-returns-tool', 'get-return-tool', 'get-return-timeline-tool'],
    'Return policies and workflows': ['read-return-policies-tool', 'list-workflows-tool'],
    'Process returns, refunds included': ['process-return-tool'],
    'Reject, cancel or flag returns': ['reject-return-tool', 'cancel-return-tool', 'flag-return-tool'],
    'Edit the allow and block lists': ['add-to-allowlist-tool', 'remove-from-allowlist-tool', 'add-to-blocklist-tool', 'remove-from-blocklist-tool'],
  },
  triplewhale: {
    "Your shop's key numbers": ['get-summary-kpis'],
    'Why a number went up or down': ['explain-metric-change'],
    'Which ads led to sales': ['pixel-attribution'],
    "Run its own query on your shop's data": ['run-sql'],
  },
  higgsfield: {
    'The images and videos it made': ['job_status', 'jobs_wait'],
    'Make images, videos and audio': ['generate_image', 'generate_video', 'generate_audio'],
    'Edit and upscale images': ['outpaint_image', 'remove_background', 'upscale_image'],
    'Change live Meta ads': ['meta_ads_write'],
    'Buy Higgsfield credits': ['confirm_billing_purchase'],
  },
}

describe('what a catalog tool can do', () => {
  test('every listed catalog entry has its list, and nothing else does', () => {
    expect(Object.keys(CAN_DO).sort()).toEqual(listedCatalog().map(e => e.key).sort())
  })
  test('a tool has no list only while its manifest names no tool; any other has three to five lines', () => {
    for (const [key, can] of Object.entries(CAN_DO)) {
      const m = manifestOf(key)
      const named = Object.keys({ ...m.tools, ...m.spends, ...m.mediaFields })
      expect(can === null, key).toBe(named.length === 0)
      if (can === null) continue
      const lines = can.reads.length + can.changes.length
      expect(lines, key).toBeGreaterThanOrEqual(3)
      expect(lines, key).toBeLessThanOrEqual(5)
    }
  })
  test('each line rests on tools its manifest names: a read line on reads alone, a change line on tools that ask', () => {
    for (const [key, can] of Object.entries(CAN_DO)) {
      const behind = BEHIND[key as CatalogKey] ?? {}
      expect(Object.keys(behind), key).toEqual([...can?.reads ?? [], ...can?.changes ?? []])
      const m = manifestOf(key)
      for (const [line, tools] of Object.entries(behind)) {
        const reads = can!.reads.includes(line)
        expect(tools.length, `${key}: ${line}`).toBeGreaterThan(0)
        for (const t of tools) {
          // Higgsfield's review classes no tool: it names the ones that spend and the ones whose answer carries a finished file.
          const cls = m.tools[t] ?? (m.spends?.[t] !== undefined ? 'spends' : m.mediaFields?.[t] !== undefined ? 'read' : 'not in the manifest')
          expect(reads ? ['read'] : ['write', 'send', 'destructive', 'spends'], `${key}: ${line} (${t})`).toContain(cls)
        }
      }
    }
  })
})

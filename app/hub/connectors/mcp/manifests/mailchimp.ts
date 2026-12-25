// Mailchimp's hosted MCP server, a catalog entry: its sign-in facts, source and proof are its entry in shared/catalog.ts.
// Classes reviewed 2026-12-14 from https://mailchimp.com/developer/mcp/available-tools/core-catalog (its Permission
// column: Read, Write, Send) and .../available-tools/overview, which adds the two tools that reach the full catalog. A
// read only where Mailchimp says Read; `mailchimp_get_advanced_segment_contacts` is a write, as Mailchimp marks it.
// `mailchimp_call_tool` runs any tool of the full catalog, deletes and sends included, so it's `destructive`. A tool the
// pages don't name asks (connections/defaults.ts).
import { classes, type McpManifest } from './types'

export const MAILCHIMP_MANIFEST: McpManifest = {
  endpoint: 'https://mcp.mailchimp.com/mcp',
  settings: {},
  // Link hosts (https://mailchimp.com/developer/guides/marketing-api-quick-start/, read 2026-12-17): the signed-in app sits on the account's data center, as in `https://us19.admin.mailchimp.com/`; `mailchi.mp` and the campaign archive are public pages, so not listed.
  linkHosts: ['*.admin.mailchimp.com'],
  tools: classes({
    read: [
      'mailchimp_get_search_campaigns', 'mailchimp_get_campaigns', 'mailchimp_get_campaigns_id',
      'mailchimp_get_campaigns_id_content', 'mailchimp_get_reports_id', 'mailchimp_get_reports_id_click_details',
      'mailchimp_get_reports_id_open_details', 'mailchimp_get_reports_id_domain_performance',
      'mailchimp_get_lists_id_growth_history', 'mailchimp_get_lists_id_activity', 'mailchimp_get_lists', 'mailchimp_get_lists_id',
      'mailchimp_list_segments', 'mailchimp_list_all_segments', 'mailchimp_get_segment_contacts',
      'mailchimp_get_lists_id_segments_id', 'mailchimp_get_search_members', 'mailchimp_get_list_member_tags',
      'mailchimp_search_tags_by_name', 'mailchimp_get_templates', 'mailchimp_get_templates_id',
      'mailchimp_get_campaigns_id_send_checklist', 'mailchimp_get_ecommerce_stores_id_products',
      'mailchimp_get_reports_id_ecommerce_product_activity', 'mailchimp_search_tools',
    ],
    write: [
      'mailchimp_get_advanced_segment_contacts', 'mailchimp_post_lists_id_segments', 'mailchimp_patch_lists_id_segments_id',
      'mailchimp_post_campaigns', 'mailchimp_patch_campaigns_id', 'mailchimp_put_campaigns_id_content',
      'mailchimp_post_campaigns_id_actions_unschedule',
    ],
    send: ['mailchimp_post_campaigns_id_actions_test', 'mailchimp_post_campaigns_id_actions_schedule'],
    destructive: ['mailchimp_call_tool'],
  }),
}

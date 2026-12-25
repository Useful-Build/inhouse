// Airtable's hosted MCP server, a catalog entry: its sign-in facts, source and proof are its entry in shared/catalog.ts.
// Classes reviewed 2026-12-14 from https://airtable.com/developers/agents/mcp/tools (46 tools). A read only for a tool
// that lists, gets, searches, describes or shows; a webhook trigger's test, a form submitted and an action reverted are
// writes; `destructive` for each delete. A tool the page doesn't name asks (connections/defaults.ts).
import { classes, type McpManifest } from './types'

export const AIRTABLE_MANIFEST: McpManifest = {
  endpoint: 'https://mcp.airtable.com/mcp',
  settings: {},
  // Link hosts (https://support.airtable.com/docs/finding-airtable-ids, read 2026-12-17): a base's address is `https://airtable.com/app.../tbl.../viw...`.
  linkHosts: ['airtable.com'],
  // Its resource metadata names https://mcp.airtable.com (read 2026-12-08): a same-origin prefix of the endpoint, which
  // detect and the sign-in take as it is, so no `resource` is pinned here.
  tools: classes({
    read: [
      'fetch_automation_input_data', 'get_automation', 'get_create_automation_instructions', 'list_automations', 'list_bases',
      'list_permission_sets', 'search_bases', 'get_form_schema', 'list_records_for_page', 'get_record_for_page',
      'describe_page_element', 'describe_page_type', 'describe_custom_element', 'list_pages_for_base',
      'get_custom_element_documentation', 'display_records_for_table', 'list_records_for_table',
      'search_candidate_linked_records', 'search_records', 'get_table_schema', 'list_views_for_table', 'list_tables_for_base',
      'list_workspaces', 'list_external_accounts',
    ],
    write: [
      'create_automation', 'test_automation_webhook_trigger', 'update_automation', 'create_base', 'create_field', 'update_field',
      'submit_form', 'build_custom_element', 'create_page', 'create_interface', 'create_custom_element',
      'update_custom_element_config', 'create_records_for_table', 'revert_action', 'update_records_for_table', 'create_table',
      'update_table',
    ],
    destructive: ['delete_automation', 'delete_interface', 'delete_page', 'delete_records_for_table', 'delete_table'],
  }),
}

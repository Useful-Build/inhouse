// Gorgias's hosted MCP server, a catalog entry: its sign-in facts, source and proof are its entry in shared/catalog.ts.
// Classes reviewed 2026-12-14 from the server's own `tools/list` (https://mcp.gorgias.com/mcp answers it with no
// credential; 247 tools): a read only where Gorgias marks it read-only and its description says it changes nothing;
// `send` for what reaches a customer or anyone outside the brand (a reply, a new ticket, a macro's reply, a published
// article, an invitation email, a feature request filed with Gorgias); `destructive` for each delete; every other tool a
// `write`. Five Gorgias marks read-only still ask, as a `write`: `request_app_authentication` makes an app's sign-in link,
// and the integration reads (`list_integrations`, `get_integration`, `list_http_integrations`, `get_http_integration`)
// return configs whose HTTP headers can hold a credential, which Gorgias doesn't say it hides. A tool added since asks
// (connections/defaults.ts).
import { classes, type McpManifest } from './types'

export const GORGIAS_MANIFEST: McpManifest = {
  endpoint: 'https://mcp.gorgias.com/mcp',
  settings: {},
  // Link hosts (https://docs.gorgias.com/en-US/rest-api-208286, read 2026-12-17): each helpdesk is its own subdomain, `https://<account>.gorgias.com`.
  linkHosts: ['*.gorgias.com'],
  tools: classes({
    read: [
      'get_knowledge_version_history', 'get_help_center_article_version', 'list_gaia_connectors', 'list_gaia_goals',
      'get_gaia_goal', 'list_gaia_tasks', 'get_gaia_task', 'list_gaia_task_approvals', 'list_gaia_memory',
      'get_gaia_memory_item', 'list_gaia_skills', 'get_gaia_skill', 'list_gaia_skill_versions',
      'get_gaia_skill_version', 'list_deleted_gaia_skills', 'get_gaia_instructions', 'get_instruction',
      'list_metric_cards', 'get_reporting_stats_schema', 'get_reporting_stats', 'list_routines', 'get_routine',
      'list_routine_runs', 'list_slack_channels', 'get_gaia_chat', 'list_users', 'get_current_user', 'list_views',
      'get_view', 'list_view_sections', 'get_view_section', 'list_customers', 'get_customer', 'list_tickets',
      'search_tickets', 'get_ticket', 'list_custom_fields', 'get_custom_field', 'list_tags', 'list_teams', 'get_team',
      'list_voice_queues', 'list_sla_policies', 'list_holiday_hours', 'get_holiday_hours',
      'list_holiday_hours_eligible_integrations', 'check_holiday_hours_overlaps', 'get_business_hours',
      'get_ticket_assignment_settings', 'get_auto_merge_settings', 'get_satisfaction_survey_settings', 'list_macros',
      'get_macro', 'get_job', 'list_guidances', 'get_guidance', 'list_skills', 'get_skill', 'list_skill_versions',
      'get_skill_version', 'list_intents', 'list_help_centers', 'list_help_center_locales',
      'list_help_center_categories', 'list_help_center_articles', 'get_help_center_article', 'get_help_center_theme',
      'get_help_center_extra_html', 'list_snippets', 'get_snippet', 'list_snippet_sources', 'get_snippet_source',
      'list_agent_configurations', 'get_agent_configuration', 'search_support_action_examples',
      'get_support_action_example', 'list_support_actions', 'get_support_action', 'list_support_action_executions',
      'get_support_action_execution', 'list_action_templates', 'get_action_template', 'get_ai_agent_preview_session',
      'get_ai_reasoning', 'list_ai_agent_preview_options', 'preview_tone_of_voice', 'search_simulation_tickets',
      'get_simulation_run_report', 'get_simulation_scenario_details', 'list_apps', 'get_app_details',
      'list_http_integration_logs', 'search_products', 'get_product_custom_info',
      'list_product_metafield_definitions', 'list_opportunities', 'get_opportunity', 'get_segmentation_conditions',
      'list_segments', 'get_segment', 'get_saved_segment_size', 'get_direct_audience_size', 'query_audience_membership',
      'list_rules', 'get_rule', 'simulate_rule_event', 'list_ticket_audit_events', 'list_rule_audit_events', 'query',
      'get_tables', 'get_table_metadata', 'list_guidance_templates', 'get_tickets', 'get_ticket_analytics',
      'get_ticket_executions', 'find_tickets_by_topic', 'ticket_pattern_breakdown', 'ai_performance_metrics',
      'csat_investigation', 'execution_outcome_breakdown', 'list_widgets', 'get_widget',
    ],
    write: [
      'request_app_authentication', 'list_integrations', 'get_integration', 'list_http_integrations',
      'get_http_integration',
      'create_gaia_connector', 'update_gaia_connector', 'connect_gaia_connector', 'disconnect_gaia_connector',
      'test_gaia_connector', 'create_gaia_goal', 'update_gaia_goal', 'create_gaia_task', 'update_gaia_task',
      'answer_gaia_task_approvals', 'create_gaia_memory_item', 'update_gaia_memory_item', 'create_gaia_skill',
      'update_gaia_skill', 'set_gaia_skill_enabled', 'restore_gaia_skill_version', 'undelete_gaia_skill',
      'create_routine', 'update_routine', 'trigger_routine', 'set_routine_enabled', 'ask_gaia', 'answer_gaia_cards',
      'update_user_role', 'create_view', 'update_view', 'create_view_section', 'update_view_section', 'update_customer',
      'create_custom_field', 'add_internal_note', 'update_ticket_custom_fields', 'update_tickets', 'remove_ticket_tags',
      'update_satisfaction_survey', 'snooze_ticket', 'escalate_ticket', 'create_tag', 'create_team', 'update_team',
      'create_holiday_hours', 'update_holiday_hours', 'update_business_hours', 'update_ticket_assignment_settings',
      'update_auto_merge_settings', 'update_satisfaction_survey_settings', 'create_macro', 'update_macro',
      'archive_macros', 'restore_macros', 'create_draft_guidance', 'update_draft_guidance', 'publish_guidance',
      'disable_guidance', 'discard_draft_guidance', 'update_intent_status', 'create_draft_skill', 'update_draft_skill',
      'publish_skill', 'discard_draft_skill', 'disable_skill', 'create_help_center_article',
      'update_help_center_article', 'unlist_help_center_article', 'discard_help_center_article_draft',
      'update_help_center_theme', 'update_help_center_extra_html', 'set_snippet_status', 'update_tone_of_voice',
      'update_excluded_handover_topics', 'update_shopping_assistant_settings', 'enable_ai_agent_on_channel',
      'update_ai_agent_ticket_fields', 'create_support_action', 'duplicate_support_action', 'update_support_action',
      'enable_support_action', 'disable_support_action', 'convert_to_advanced_view', 'create_action_from_template',
      'preview_ai_agent', 'preview_ai_agent_with_live_actions', 'continue_ai_agent_preview',
      'continue_ai_agent_preview_with_live_actions', 'compare_ai_agent_previews',
      'compare_ai_agent_previews_with_live_actions', 'save_simulation_plan_draft', 'freeze_simulation_plan',
      'run_simulations', 'cancel_simulation_run', 'create_chat_widget', 'link_app_store', 'create_http_integration',
      'set_product_custom_info', 'pin_metafield_definition', 'ai_agent_setup_completion', 'create_rule', 'update_rule',
      'enable_rule', 'disable_rule', 'update_widget', 'create_widget',
    ],
    send: [
      'submit_feature_request', 'create_user', 'create_message', 'reply_and_close', 'create_ticket', 'apply_macro',
      'publish_help_center_article',
    ],
    destructive: [
      'delete_gaia_connector', 'delete_gaia_goal', 'delete_gaia_task', 'delete_gaia_memory_item', 'delete_gaia_skill',
      'delete_routine', 'delete_user', 'delete_view', 'delete_view_section', 'delete_support_action', 'delete_widget',
    ],
  }),
}

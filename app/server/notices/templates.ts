// The bell's fixed notices (p4-w4 section 2, revisions 3.2): a literal table, one row per template. A row names its
// fields (counts and fixed codes, see ../activity/fields.ts) and fills `{field}` slots at read time; `{person}` is the
// notice's `person_id` rendered from the members table. `body: { max }` marks the templates that may carry plain text
// (P5 and P6 content, in code points); every other template refuses a body. P5 W4 adds its eleven rows here as lines
// only (`notify_message`, `notify_report` at 1,622; the nine system kinds at 300): p5-w4.md section 3.
import type { FieldSpec } from '../activity/fields.ts'

export interface NoticeTemplate {
  /** The notice's producer: stored in `notices.source`. */
  source: string
  /** The notice's headline; `{field}` slots only. */
  text: string
  /** The notice's `who` line. */
  who: string
  fields: FieldSpec
  /**
   * Present on the templates whose notices carry a `body`: the most code points it may hold, and `optional` when a notice
   * of this template may also come without one (P5 W4's system notices; B2, 2026-11-21).
   */
  body?: { max: number; optional?: true }
}

export const NOTICE_TEMPLATES: Readonly<Record<string, NoticeTemplate>> = {
  routine_failed: {
    source: 'routine-slot', text: 'A routine failed', who: 'Your Inhouse agent', fields: { code: 'code' },
  },
  morning_check_found: {
    source: 'morning-check', text: 'The morning check found {items:thing}', who: 'Your Inhouse agent', fields: { items: 'number' },
  },
  // P8a F2: Shopify sent a privacy (compliance) request for this store. To the brand's admins; no field names the customer.
  privacy_data_request: {
    source: 'shopify-privacy', text: 'Shopify sent a customer data request. The Inhouse team will answer it within 30 days', who: 'Inhouse', fields: {},
  },
  privacy_customer_redact: {
    source: 'shopify-privacy', text: "Shopify asked to erase a customer's data. The Inhouse team will handle it within 30 days", who: 'Inhouse', fields: {},
  },
  privacy_shop_redact: {
    source: 'shopify-privacy', text: "Shopify asked to erase this store's data. The Inhouse team will follow up with you", who: 'Inhouse', fields: {},
  },
  // P5 (p5-w4): the agent's notification_send (title and text in `body`) and the server's own notices (sendSystemNotice;
  // the title is the row's, model text only ever in `body`).
  notify_message: { source: 'notify', text: 'Message from your Inhouse agent', who: 'Your Inhouse agent', fields: {}, body: { max: 1622 } },
  notify_report: { source: 'notify', text: 'Report from your Inhouse agent', who: 'Your Inhouse agent', fields: {}, body: { max: 1622 } },
  approval_waiting: { source: 'approvals', text: 'Approval waiting', who: 'Inhouse', fields: {}, body: { max: 300, optional: true } },
  approval_lapsed: { source: 'approvals', text: 'Approval sent back', who: 'Inhouse', fields: {}, body: { max: 300, optional: true } },
  approval_sent: { source: 'approvals', text: 'Approved action sent', who: 'Inhouse', fields: {}, body: { max: 300, optional: true } },
  approval_failed: { source: 'approvals', text: "An approved action didn't go out", who: 'Inhouse', fields: {}, body: { max: 300, optional: true } },
  needs_check: { source: 'approvals', text: 'A send needs a check', who: 'Inhouse', fields: {}, body: { max: 300, optional: true } },
  approval_expired: { source: 'approvals', text: 'An approval expired', who: 'Inhouse', fields: {}, body: { max: 300, optional: true } },
  restore_reconciled: { source: 'approvals', text: 'Sends checked after a restore', who: 'Inhouse', fields: {}, body: { max: 300, optional: true } },
  question_waiting: { source: 'questions', text: 'A question is waiting', who: 'Inhouse', fields: {}, body: { max: 300, optional: true } },
  question_closed: { source: 'questions', text: 'A question was closed', who: 'Inhouse', fields: {}, body: { max: 300, optional: true } },
  // Stage 1 M1-B (N3): a long job's one notice, to its owner, bell only. `job_stopped` says why in a fixed server line
  // (jobs/notice.ts), and for the budget what to raise.
  job_finished: { source: 'jobs', text: 'A long job finished', who: 'Your Inhouse agent', fields: {} },
  job_stopped: { source: 'jobs', text: 'A long job stopped', who: 'Your Inhouse agent', fields: {}, body: { max: 300 } },
  // Stage 1 M4-H (N43): a connected tool the Inhouse team confirmed changed, left the list or broke its bounds, so the
  // hub hides it. To the admins, once per change (the sync, db/tool-connections.ts). Nothing from the server's text.
  connection_tool_changed: {
    source: 'connections', text: "A connected tool changed. Your agent won't use it until the Inhouse team reviews it", who: 'Inhouse', fields: {},
  },
  // Stage 1 M4-X (W1): the Admin's credential step. To the admins: a tool the Inhouse team prepared waits for an admin's
  // sign-in or key; and an admin gave it, so the Inhouse team reviews its tools next (db/tool-connections.ts).
  connection_admin_step: { source: 'connections', text: 'A tool is ready for an admin to sign in and finish connecting it', who: 'Inhouse', fields: {} },
  connection_login_given: { source: 'connections', text: 'An admin gave a tool its login. The Inhouse team reviews its tools next', who: 'Inhouse', fields: {} },
  // Stage 1 M5 (N56, N58, N68 to N70; M5-R lands the rows, each package writes its own). Fixed words only, no fields and
  // no body: never a check's name or script, a tool's result or model text. `finding_urgent` (M5-N, to the team, id
  // `fu_<dedupe_key>_<episode>`) is a server notice kind (shared/contract/audit.ts), so its title is the Slack line's too.
  finding_urgent: { source: 'proactive', text: 'Inhouse found something urgent', who: 'Inhouse', fields: {} },
  // M5-B (N69): the morning brief, to the team, `pb_<date>`; the card on Today holds the counts.
  proactive_brief: { source: 'proactive', text: 'Your morning brief is ready', who: 'Your Inhouse agent', fields: {} },
  // M5-L (N58): the pool reached the month's budget, to the admins, once a month (`pp_<month>`).
  proactive_paused: { source: 'proactive', text: 'Background work used this month\'s budget and stopped until next month', who: 'Inhouse', fields: {} },
  // M5-E2 (N70): a background run failed or was lost, to the admins, at most once a day (`pr_<date>`). Never Slack.
  proactive_problem: { source: 'proactive', text: 'A background run didn\'t finish', who: 'Inhouse', fields: {} },
  // M5-W (N56): `watchlist_suggest` wrote a suggested check, to the admins. Never the check's name or script.
  watch_suggested: { source: 'watchlist', text: 'Your agent suggested a check for the watchlist', who: 'Your Inhouse agent', fields: {} },
}

// The bell's fixed notices (p4-w4 section 2, revisions 3.2): a literal table, one row per template. A row names its
// fields (counts and fixed codes, see ../activity/fields.ts) and fills `{field}` slots at read time; `{person}` is the
// notice's `person_id` rendered from the members table. `body: { max }` marks the templates that may carry plain text
// (P5 and P6 content, in code points); every other template refuses a body. P5 W4 added its eleven rows here as lines
// only (`notify_message`, `notify_report` at 3,122 since S-37; the nine system kinds at 300): p5-w4.md section 3. Stage 2 A5
// (L4) added the four attributed agent rows (`notify_chat_*` naming `{person}`, `notify_routine_*`), also at 3,122.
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
  // The store check's first find of the day (the template id is from before the rename), then a later check's new finds
  // only (Today build 2, dedupe rule 7): `items` counts the ids not yet stored for the date.
  morning_check_found: {
    source: 'morning-check', text: 'The store check found {items:thing}', who: 'Your Inhouse agent', fields: { items: 'number' },
  },
  check_found_later: {
    source: 'morning-check', text: 'A later check found {items} new', who: 'Your Inhouse agent', fields: { items: 'number' },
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
  // the title is the row's, model text only ever in `body`). `notify_message` and `notify_report` are kept for legacy
  // rows without `person_id`; new agent notices use `notify_chat_*` (with `{person}`) or `notify_routine_*` (`m_system`).
  notify_message: { source: 'notify', text: 'Message from your Inhouse agent', who: 'Your Inhouse agent', fields: {}, body: { max: 3122 } },
  notify_report: { source: 'notify', text: 'Report from your Inhouse agent', who: 'Your Inhouse agent', fields: {}, body: { max: 3122 } },
  notify_chat_message: { source: 'notify', text: 'Message from your Inhouse agent', who: "Sent by your Inhouse agent in {person}'s chat", fields: {}, body: { max: 3122 } },
  notify_chat_report: { source: 'notify', text: 'Report from your Inhouse agent', who: "Sent by your Inhouse agent in {person}'s chat", fields: {}, body: { max: 3122 } },
  notify_routine_message: { source: 'notify', text: 'Message from your Inhouse agent', who: 'Sent by your Inhouse agent during a routine', fields: {}, body: { max: 3122 } },
  notify_routine_report: { source: 'notify', text: 'Report from your Inhouse agent', who: 'Sent by your Inhouse agent during a routine', fields: {}, body: { max: 3122 } },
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
}

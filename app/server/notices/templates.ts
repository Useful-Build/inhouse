// The bell's fixed notices: a literal table, one row per template. A row names its
// fields (counts and fixed codes, see ../activity/fields.ts) and fills `{field}` slots at read time; `{person}` is the
// notice's `person_id` rendered from the members table. `body: { max }` marks the templates that may carry plain text
// (agent-written content, in code points); every other template refuses a body. The notify and system rows are lines
// only (`notify_message`, `notify_report` at 3,122; the system kinds at 300). The four attributed agent rows
// (`notify_chat_*` naming `{person}`, `notify_routine_*`) are also at 3,122.
import type { FieldSpec } from '../activity/fields.ts'
import { SUPPORT_EMAIL, SUPPORT_NAME } from '../../shared/support-contact.ts'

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
   * of this template may also come without one (the system notices).
   */
  body?: { max: number; optional?: true }
}

export const NOTICE_TEMPLATES: Readonly<Record<string, NoticeTemplate>> = {
  routine_failed: {
    source: 'routine-slot', text: 'A routine failed', who: 'Your Inhouse agent', fields: { code: 'code' },
  },
  // A team routine's run that finished with a report, to the routine's maker only. `{routine}` is the routine's
  // id, shown as its current name (render.ts). The store check sends its own notices, so it sends none of these.
  routine_ready: {
    source: 'routine-slot', text: '{routine} is ready', who: 'Your Inhouse agent', fields: { routine: 'routine' },
  },
  // In place of `routine_ready` for a run that did nothing and couldn't read a connected tool, to the routine's maker only.
  routine_incomplete: {
    source: 'routine-slot', text: "{routine} couldn't read everything it needed", who: 'Your Inhouse agent', fields: { routine: 'routine' },
  },
  // A team routine's run that never finished, to the routine's maker only: its time passed, it stopped with no end, it
  // couldn't start, or the brand's spending limit was reached (routines/rows.ts `notRunNotice`).
  routine_missed: { source: 'routine-slot', text: '{routine} missed its time', who: 'Your Inhouse agent', fields: { routine: 'routine' } },
  routine_lost: { source: 'routine-slot', text: '{routine} stopped before it finished', who: 'Your Inhouse agent', fields: { routine: 'routine' } },
  routine_refused: { source: 'routine-slot', text: "{routine} couldn't start", who: 'Your Inhouse agent', fields: { routine: 'routine' } },
  routine_over_limit: { source: 'routine-slot', text: "{routine} didn't run: the spending limit was reached", who: 'Your Inhouse agent', fields: { routine: 'routine' } },
  // The store check's first find of the day (the template id is from before the rename), then a later check's new finds
  // only (Today build 2, dedupe rule 7): `items` counts the ids not yet stored for the date.
  morning_check_found: {
    source: 'morning-check', text: 'The store check found {items:thing}', who: 'Your Inhouse agent', fields: { items: 'number' },
  },
  check_found_later: {
    source: 'morning-check', text: 'A later check found {items} new', who: 'Your Inhouse agent', fields: { items: 'number' },
  },
  // Shopify sent a privacy (compliance) request for this store. To the brand's admins; no field names the customer.
  privacy_data_request: {
    source: 'shopify-privacy', text: `Shopify sent a customer data request. ${SUPPORT_NAME} (${SUPPORT_EMAIL}) will answer it within 30 days`, who: 'Inhouse', fields: {},
  },
  privacy_customer_redact: {
    source: 'shopify-privacy', text: `Shopify asked to erase a customer's data. ${SUPPORT_NAME} (${SUPPORT_EMAIL}) will handle it within 30 days`, who: 'Inhouse', fields: {},
  },
  privacy_shop_redact: {
    source: 'shopify-privacy', text: `Shopify asked to erase this store's data. ${SUPPORT_NAME} (${SUPPORT_EMAIL}) will follow up with you`, who: 'Inhouse', fields: {},
  },
  // The agent's notification_send (title and text in `body`) and the server's own notices (sendSystemNotice;
  // the title is the row's, model text only ever in `body`). `notify_message` and `notify_report` are kept for legacy
  // rows without `person_id`; new agent notices use `notify_chat_*` (with `{person}`) or `notify_routine_*` (`m_system`).
  notify_message: { source: 'notify', text: 'Message from your Inhouse agent', who: 'Your Inhouse agent', fields: {}, body: { max: 3122 } },
  notify_report: { source: 'notify', text: 'Report from your Inhouse agent', who: 'Your Inhouse agent', fields: {}, body: { max: 3122 } },
  notify_chat_message: { source: 'notify', text: 'Message from your Inhouse agent', who: "Sent by your Inhouse agent in {person}'s task", fields: {}, body: { max: 3122 } },
  notify_chat_report: { source: 'notify', text: 'Report from your Inhouse agent', who: "Sent by your Inhouse agent in {person}'s task", fields: {}, body: { max: 3122 } },
  notify_routine_message: { source: 'notify', text: 'Message from your Inhouse agent', who: 'Sent by your Inhouse agent during a routine', fields: {}, body: { max: 3122 } },
  notify_routine_report: { source: 'notify', text: 'Report from your Inhouse agent', who: 'Sent by your Inhouse agent during a routine', fields: {}, body: { max: 3122 } },
  approval_waiting: { source: 'approvals', text: 'Approval waiting', who: 'Inhouse', fields: {}, body: { max: 300, optional: true } },
  approval_lapsed: { source: 'approvals', text: 'Approval sent back', who: 'Inhouse', fields: {}, body: { max: 300, optional: true } },
  approval_sent: { source: 'approvals', text: 'Approved action sent', who: 'Inhouse', fields: {}, body: { max: 300, optional: true } },
  // The rest of a bulk change was stopped (outbox/batch/stop-rest.ts, its one sender): the body counts what went out. Not a kind
  // of its own: a server rolled back to before it can't show a bell that holds one.
  approval_failed: { source: 'approvals', text: 'An approved change was stopped', who: 'Inhouse', fields: {}, body: { max: 300, optional: true } },
  needs_check: { source: 'approvals', text: 'A change needs a check', who: 'Inhouse', fields: {}, body: { max: 300, optional: true } },
  approval_expired: { source: 'approvals', text: 'An approval expired', who: 'Inhouse', fields: {}, body: { max: 300, optional: true } },
  restore_reconciled: { source: 'approvals', text: 'Sends checked after a restore', who: 'Inhouse', fields: {}, body: { max: 300, optional: true } },
  // Team facts waiting for an admin (mcp/tools/memory/notices.ts): one a day to the admins, and the decision to who proposed it.
  memory_waiting: { source: 'memory', text: 'Team memory is waiting for approval', who: 'Inhouse', fields: {} },
  memory_decided: { source: 'memory', text: 'An admin decided on your team memory', who: 'Inhouse', fields: {}, body: { max: 2400 } },
  question_waiting: { source: 'questions', text: 'A question is waiting', who: 'Inhouse', fields: {}, body: { max: 300, optional: true } },
  question_closed: { source: 'questions', text: 'A question was closed', who: 'Inhouse', fields: {}, body: { max: 300, optional: true } },
  // Monthly spend reached the brand's alert level (usage/spend-alert.ts); the level is in the body.
  spend_alert: { source: 'usage', text: 'Monthly spending reached your alert level', who: 'Inhouse', fields: {}, body: { max: 300, optional: true } },
  // A long job's one notice, to its owner, bell only. `job_stopped` says why in a fixed server line
  // (jobs/notice.ts), and for the budget what to raise.
  job_finished: { source: 'jobs', text: 'A long job finished', who: 'Your Inhouse agent', fields: {} },
  job_stopped: { source: 'jobs', text: 'A long job stopped', who: 'Your Inhouse agent', fields: {}, body: { max: 300 } },
  // Confirmed tools a sync finds newly hidden as `changed`. Only a rule before decision 0033's amendment stored that (an
  // update, or a new sign-in or key); a confirm now lasts the connection's life, and the hub's sync read lists such a
  // connection again on its own (hub recover.ts), so the wording says it clears by itself. A notice stored under that
  // rule renders in these words too. One notice per connection per sync
  // (db/tool-connections.ts), to the admins or a personal connection's owner, each change told once. `{connection}` is the connection's id, shown as its current name (render.ts); nothing from the server's
  // text, so the tools aren't named here: the link opens the connection's page, which lists them.
  connection_one_tool_changed: {
    source: 'connections', text: "{connection} has a tool waiting for a check. Your Inhouse agent won't use it until Inhouse reads the tools again", who: 'Inhouse', fields: { connection: 'code' },
  },
  connection_tools_changed: {
    source: 'connections', text: "{connection} has {tools} tools waiting for a check. Your Inhouse agent won't use them until Inhouse reads the tools again", who: 'Inhouse',
    fields: { connection: 'code', tools: 'number' },
  },
  // The login of a tool connected by address ended (the server stopped taking it): once per login, to who can bring it back.
  connection_signin_ended: {
    source: 'connections', text: "{connection} needs someone to sign in again. Your Inhouse agent can't use it until then", who: 'Inhouse', fields: { connection: 'code' },
  },
  connection_key_ended: {
    source: 'connections', text: "{connection} needs a new key. Your Inhouse agent can't use it until then", who: 'Inhouse', fields: { connection: 'code' },
  },
  // One notice per tool, before the notice per connection: never sent now. Kept so a notice stored before still renders.
  connection_tool_changed: {
    source: 'connections', text: "A connected tool changed. Your Inhouse agent won't use it until an admin reviews it", who: 'Inhouse', fields: {},
  },
  // Retired with the hand-off between the Inhouse team and an Admin (one door): never sent now. Kept, with their
  // wording made true, so a notice stored before still renders; the clean-up migration deletes them.
  connection_admin_step: { source: 'connections', text: 'A tool is ready for an admin to sign in and finish connecting it', who: 'Inhouse', fields: {} },
  connection_login_given: { source: 'connections', text: 'An admin gave a tool its login. An admin reviews its tools next', who: 'Inhouse', fields: {} },
}

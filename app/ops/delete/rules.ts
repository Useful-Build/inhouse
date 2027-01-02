// What a person deletion does to each registered store, by store name. The registry's `personKeys` say where a member
// id sits, not what to do with the row, so every store needs a rule here: the job throws by name on an entry with no
// rule, or a rule its retention class doesn't allow, so a store a later phase registers can't be skipped silently.
// C1 and F1 add their stores' rules.
import type { RetentionClass } from '../tables/types.ts'

// `kept` names each of the entry's person keys the rule leaves in place: a reference to the member id, pseudonymous once
// their member row is. Every person key is either acted on or kept (rules.test.ts).
export type DeletionRule =
  /** `account`: the member row is pseudonymised in place by P2's `memberStore.pseudonymise` (the id stays, Q3). */
  | { action: 'pseudonymise'; kept?: readonly string[] }
  /** D1: the rows whose `column` equals the member id are deleted (the rows the person owns). */
  | { action: 'delete_rows'; column: string; kept?: readonly string[] }
  /** R2: every object under the entry's `<memberId>` pattern is deleted. */
  | { action: 'delete_objects' }
  /** Nothing changes; `why` says so for the reviewer. */
  | { action: 'keep'; why: string; kept?: readonly string[]; clearedByPseudonymise?: readonly string[] }
  /** A derived index (FTS5): not a store of its own. Its triggers follow its source's deletes, and a restore rebuilds it. */
  | { action: 'derived'; why: string }
  /**
   * A deletion only C1's own runner can do: the chat cascade (objects before rows, children before parents), the bell's
   * ordered delete, the BrandAgent's storage through `BrandAgentRpc.personData`. `deletes` names the person keys whose
   * rows go. Each runs through its part in person.ts; a custom rule no part serves refuses to plan by name, so no run
   * can remove one store's rows and leave another's.
   */
  | { action: 'custom'; deletes: readonly string[]; kept?: readonly string[]; why: string }

export const deletionRules: Readonly<Record<string, DeletionRule>> = {
  // Another member's `invited_by` keeps the id, pseudonymous once this row is.
  members: { action: 'pseudonymise', kept: ['invited_by'] },
  // Personal settings only (owner = the member). A brand setting they changed (`updated_by`) or that names them as an
  // approver (`value_json`) keeps the id, which is pseudonymous once their row is.
  settings: { action: 'delete_rows', column: 'owner', kept: ['updated_by', 'value_json'] },
  support_grants: { action: 'keep', why: 'the brand access history: created_by and ended_by keep the pseudonymous id', kept: ['created_by', 'ended_by'] },
  audit_log: { action: 'keep', why: 'decision Q3: never shortened or edited', kept: ['actor_id', 'target_id', 'args_json:$.memberId', 'args_json:$.replaces', 'args_json:$.value', 'args_json:$.approvedBy', 'args_json:$.proposedBy'] },
  'photos/': { action: 'delete_objects' },
  'brand-logo/': { action: 'keep', why: 'the brand\'s own logo, with nothing of a person\'s' },
  'backups/': { action: 'keep', why: 'kept 30 days by the R2 lifecycle rule (Q3)' },
  'restore/': { action: 'keep', why: 'kept 30 days by the R2 lifecycle rule (Q3)' },
  'deletion-log/': { action: 'keep', why: 'the deletion log is never shortened' },

  // The chat cascade over the person's own chats, soft-deleted ones included. A chat's messages, tool calls
  // and files are its owner's: a user message's author and a tool call's member are the turn's owner
  // (server/do/brand-agent/projection.ts), and a chat file's creator is the chat's. For each chat: its files/ and
  // sessions/ objects first (a re-run still finds the chat and its prefixes), then in one D1 batch, children before
  // parents (D1 enforces foreign keys per statement): library_marks (source chat) for its files, chat_files,
  // tool_calls, chat_messages (the search index follows by trigger), then the chat row.
  chats: { action: 'custom', deletes: ['owner_id'], why: 'the chat cascade over the person\'s own chats, soft-deleted ones included' },
  chat_messages: { action: 'custom', deletes: ['author_id'], why: 'with its chat, in the chat cascade' },
  tool_calls: { action: 'custom', deletes: ['member_id'], why: 'with its chat, in the chat cascade' },
  chat_files: { action: 'custom', deletes: ['created_by'], why: 'with its chat, in the chat cascade' },
  'files/': { action: 'custom', deletes: [], why: 'the objects under files/<chatId>/ of the person\'s chats, before their rows (keys name chats, not people)' },
  'sessions/': { action: 'custom', deletes: [], why: 'the transcripts under sessions/<chatId>/ of the person\'s chats, before their rows (keys name chats, not people)' },
  // The object's SQLite through BrandAgentRpc.personData({ personId, mode }) (PERSON_DATA_TABLES in
  // server/do/brand-agent/ports.ts): the person's runs, turns, chat state, run tokens and their runs' events (a
  // `turn.queued` event's `by` is the run's owner). It refuses `busy` while a turn of theirs is live.
  BrandAgent: {
    action: 'custom',
    // `jobs.owner_id`, the person's long jobs (busy while one runs or its notice is unwritten); `prompt_copy.member_id`,
    // the prompt's copy of whether the hub lists a write tool for them.
    deletes: ['runs.owner_id', 'turns.owner_id', 'chat_state.owner_id', 'run_tokens.member_id', 'events.json:$.by', 'jobs.owner_id', 'prompt_copy.member_id'],
    kept: ['authority.id', 'flags.value', 'live_recent.owner_id'],
    why: 'personData deletes the person\'s rows; authority.id keeps a removed member\'s id so their sends stay refused (an accepted keep, line A), flags.value (paused_by) keeps the pseudonymous id, live_recent.owner_id is held for the sockets\' 30-second first-open notice and pruned by the next notice',
  },
  Runner: { action: 'keep', why: 'holds nothing of a person\'s (p3-design section 11)' },
  // The ledger is the brand's bill.
  usage_months: { action: 'keep', why: 'no person data: the brand\'s monthly bill' },
  usage_jobs: { action: 'keep', why: 'no person keys: the brand\'s job budget and cost' },
  usage_turns: { action: 'keep', why: 'the brand\'s bill: member_id is pseudonymous once the member row is', kept: ['member_id'] },
  usage_extends: { action: 'keep', why: 'no person data: a call\'s hold and cost, keyed by its turn' },
  audit_copy_state: { action: 'keep', why: 'no person data: the audit copy\'s cursor' },
  'audit-copy/': { action: 'keep', why: 'decision Q3: the audit log\'s daily copy is never shortened (people by member id only)' },
  // The person's own facts go (a brand fact's owner_id is NULL; who saved, proposed or changed one is pseudonymous); the index follows by trigger.
  memories: { action: 'delete_rows', column: 'owner_id', kept: ['created_by', 'pending_by', 'changed_by'] },
  memories_fts: { action: 'derived', why: 'rebuilt from memories; its triggers follow the deletes' },
  chat_messages_fts: { action: 'derived', why: 'rebuilt from chat_messages; its triggers follow the deletes' },
  questions_fts: { action: 'derived', why: 'rebuilt from questions; its triggers follow the deletes and the replaced answers' },
  // Remove the requester’s text; skills stay after memberStore.pseudonymise clears the member links.
  team_requests: { action: 'delete_rows', column: 'requested_by' },
  // memberStore.pseudonymise deletes the person's private ("Just me") skills in the same batch.
  brand_skills: { action: 'keep', why: 'the brand keeps a team skill; member pseudonymisation deletes the person\'s private skills and clears a team skill\'s maker and editor links', clearedByPseudonymise: ['created_by', 'updated_by'] },
  // Routines run on after their creator is removed (Wasim, 2026-11-19).
  routines: { action: 'keep', why: 'a routine runs on after its creator is removed (Wasim, 2026-11-19): creator_id and instruction_by are pseudonymous; instruction is an accepted keep', kept: ['creator_id', 'instruction_by'] },
  routine_slots: { action: 'keep', why: 'routine history and Today\'s foreign key: the ids are pseudonymous; prompt_text and result_text are accepted keeps', kept: ['creator_id', 'requested_by'] },
  routine_alerts: { action: 'keep', why: 'no person data: two invariant codes and a count' },
  today_items: { action: 'keep', why: 'store data with no person key; item_json is an accepted keep' },
  today_aside: { action: 'keep', why: 'the team\'s Today state: by is pseudonymous; why is an accepted keep', kept: ['by'] },
  check_rules: { action: 'keep', why: 'a rule the store check goes on following, as a routine runs on: made_by and removed_by are pseudonymous; words is an accepted keep', kept: ['made_by', 'removed_by'] },
  today_fixes: { action: 'keep', why: 'the team\'s Today state: started_by is pseudonymous; the task itself goes with the person\'s chats', kept: ['started_by'] },
  // Today build 2, PR 3 (0901): sums and counts of the store, no person data.
  today_figure_days: { action: 'keep', why: 'store figures by day: sums and counts, no person data' },
  today_summaries: { action: 'keep', why: 'store figures as Today shows them: sums and counts, no person data' },
  // 0941: suppliers, delivery times and costs are the brand's facts; who said each one is a pseudonymous id.
  product_supply: { action: 'keep', why: 'the brand\'s own facts about buying its products: set_by is pseudonymous', kept: ['set_by'] },
  supplier_supply: { action: 'keep', why: 'the brand\'s own facts about buying its products: set_by is pseudonymous', kept: ['set_by'] },
  stock_sales_days: { action: 'keep', why: 'units ordered by variant and day: no person data' },
  stock_levels: { action: 'keep', why: 'stock by variant: no person data' },
  stock_out_days: { action: 'keep', why: 'the days a variant was sold out: no person data' },
  stock_day_levels: { action: 'keep', why: 'stock by variant and day: no person data' },
  // 0944: the brand's own orders; who approved and closed one are pseudonymous ids.
  purchase_orders: { action: 'keep', why: 'the brand\'s own purchase orders: created_by and closed_by are pseudonymous', kept: ['created_by', 'closed_by'] },
  purchase_order_lines: { action: 'keep', why: 'products, quantities and unit costs: no person data' },
  // 0912: the picked questions, fixed texts and short store figures, no person data.
  today_picks: { action: 'keep', why: 'the day\'s picked questions: fixed texts and store figures, no person data' },
  // Ids render as "A former member" once the member row is pseudonymised.
  activity_lines: { action: 'keep', why: 'ids only, rendered as A former member once the member row is pseudonymised; no UPDATE needed', kept: ['actor_id', 'subject_id'] },
  notices: {
    action: 'custom',
    deletes: ['audience_member_id'],
    kept: ['person_id'],
    why: 'a notice addressed only to the person (audience = member) goes, after its reads (notice_reads references notices); a team or admin notice keeps person_id and body (an accepted keep)',
  },
  notice_reads: { action: 'delete_rows', column: 'member_id' },
  // The brand's own files.
  library_uploads: { action: 'keep', why: 'the brand\'s own files: created_by is pseudonymous', kept: ['created_by'] },
  library_marks: { action: 'keep', why: 'the brand\'s trash: deleted_by is pseudonymous; a chat output\'s mark goes with the chat cascade', kept: ['deleted_by'] },
  'library/': { action: 'keep', why: 'the brand\'s own files, with their library_uploads rows (keys name files, not people)' },
  'small/': { action: 'keep', why: 'copies of Library pictures: deleteKeys takes each one with its original, the person\'s chats included (keys name files, not people)' },
  // Keep brand connections and notice configuration. Member references resolve through the pseudonymised member row.
  connector_accounts: { action: 'keep', why: 'the brand owns the connection; attribution stays pseudonymous', kept: ['connected_by', 'disconnected_by'] },
  notify_channels: { action: 'keep', why: 'the brand owns the channel list and its history; attribution stays pseudonymous', kept: ['added_by', 'removed_by'] },
  notify_channel_list: { action: 'keep', why: 'the brand channel list revision contains no member data' },
  notify_sends: { action: 'keep', why: 'keep caps and deduplication intact through retention; member references stay pseudonymous', kept: ['actor_id', 'target'] },
  slack_settings: { action: 'keep', why: 'the brand\'s setting: updated_by stays pseudonymous', kept: ['updated_by'] },
  slack_channels: { action: 'keep', why: 'the brand\'s channel list; attribution stays pseudonymous', kept: ['added_by'] },
  slack_links: { action: 'delete_rows', column: 'member_id' },
  slack_link_starts: { action: 'delete_rows', column: 'member_id' },
  slack_threads: { action: 'custom', deletes: [], why: 'no member id: goes with its task, in the chat cascade' },
  slack_posts: { action: 'custom', deletes: [], why: 'no member id: goes with its task, in the chat cascade' },
  slack_inbox: { action: 'keep', why: 'no member id: a message\'s words go once it is dealt with, and retention removes the row after 7 days' },
  SignIn: { action: 'keep', why: 'the brand owns the sealed credential and its connections; connectedBy and preparedBy resolve through the pseudonymised member row and pending items expire', kept: ['connectedBy', 'pending.memberId', 'preparedBy'] },
  // The write-scoped Shopify app's one sealed token record; it names no member.
  ShopifyWriteSignIn: { action: 'keep', why: 'the brand owns the sealed write credential; no member id' },
  // The egress record names a host, a runner and a container generation, never a member, a run or a turn (one
  // container serves several sessions at once), so no row is a person's; it goes by age in 30 days.
  egress_fetches: { action: 'keep', why: 'no member id: the egress knows the container, not the run; retention removes rows after 30 days. A host can carry data in a subdomain from a refused exfil attempt: kept 30 days, ops-only and not exported. A host over 253 characters is not recorded, only logged' },
  // Keyed 16-byte digests of tokens read across the brand, never a member id; goes by age in 7 days.
  egress_taint: { action: 'keep', why: 'no member id: keyed digests of tokens read across the brand, kept 7 days and capped at 200,000 rows; retention removes expired rows' },
  // The same digests for a text file past 5,000 tokens, by a keyed hash of the file, never a member id.
  egress_taint_files: { action: 'keep', why: 'no member id: keyed digests of the tokens of big text files the agent read, kept 7 days and capped at 1,000,000 digests; retention removes expired rows' },
  // Stage 1 M2-A. The person's own grants go (they were revoked when the person was removed); a grant someone else holds
  // keeps who granted or revoked it, pseudonymous once their row is. The ceiling keeps who last changed it.
  permission_ceiling: { action: 'keep', why: 'the brand\'s ceiling: updated_by stays pseudonymous', kept: ['updated_by'] },
  permission_grants: { action: 'delete_rows', column: 'holder_member', kept: ['granted_by', 'revoked_by'] },
  // Dictation: one row per transcription (who, when, audio seconds; never audio or text). The person's rows go with them.
  'dictation-model/': { action: 'keep', why: 'dictation\'s speech model is an app file: the same for every brand, with nothing of anyone\'s' },
  dictation_uses: { action: 'delete_rows', column: 'member_id' },
  permission_uses: { action: 'keep', why: 'no member id: a grant\'s day counter by action and grant id; retention removes it' },
  // A batch item's units given back from its grant use, by action id and position only.
  permission_item_releases: { action: 'keep', why: 'no member id: a batch item\'s units given back, by action id and position; retention removes it' },
  // Stage 1 M2-B. The actions the person asked for go (their chats' words are in them); an action someone else asked for
  // keeps who approved or resolved it, pseudonymous once their row is. The gate names no one.
  outbox_gate: { action: 'keep', why: 'one row of pause state: no member id' },
  // A connected tool's answer to a switch write (`result_json`) goes with the row its asker made.
  // A change the person asked for on someone else's card is their own words, so it goes too (outbox.ts).
  outbox_actions: { action: 'custom', deletes: ['asked_by', 'change_note_by'], kept: ['approver', 'approved_by', 'resolved_by'], why: 'actions the person asked for go; on someone else\'s action, the change note they wrote is cleared' },
  // A batch's items name no asker; they go with their batch (0770's trigger deletes them with its row). An
  // item of someone else's batch keeps who resolved it, pseudonymous once their row is.
  outbox_items: { action: 'keep', why: 'no asker: a batch\'s items go with their batch\'s row (a trigger); resolved_by stays pseudonymous', kept: ['resolved_by'] },
  // Stage 1 M2-Q. The questions asked of the person go; one asked of every admin keeps who answered it, pseudonymous once
  // their row is, and its answer when it is one of the options. Their own-words answer on such a question is replaced
  // by a fixed placeholder (questions.ts).
  questions: { action: 'custom', deletes: ['asked_of'], kept: ['answered_by'], why: 'questions asked of the person go; on a question asked of every admin the person\'s own-words answer is replaced by a placeholder, and an option answer stays' },
  // The eval deployment's write log and faults (empty elsewhere); a write request carries no member id.
  eval_write_log: { action: 'keep', why: 'no member id: the eval deployment\'s logged write requests, cleared per case-repeat' },
  eval_write_fault: { action: 'keep', why: 'no member id: the eval deployment\'s planned write answers, cleared per case-repeat' },
  // The copy of the brand's tools connected by address and their tools' names and hashes; who prepared,
  // changed or removed one is only in the audit log. The own-token digests go by age in 7 days. `owner` is the one member
  // id (a personal connection's owner as the hub names it): kept, pseudonymous once the member row is, and left out of
  // the Admin export.
  tool_connections: { action: 'keep', why: 'the brand owns the connection; owner (a personal connection\'s owner) is the hub\'s member id, pseudonymous once the member row is', kept: ['owner'] },
  tool_connection_tools: { action: 'keep', why: 'no member id: a connected tool\'s tool names, hashes and review state' },
  connection_tokens: { action: 'keep', why: 'no member id: keyed digests of tokens a connection returned itself, kept 7 days; retention removes expired rows' },
  chat_tool_links: { action: 'keep', why: 'no member id and no address: keyed digests of links a connection returned in a chat, kept 7 days; retention removes expired rows' },
  // The eval deployment's fake Slack workspace (empty elsewhere); invented channels and messages.
  eval_slack_channel: { action: 'keep', why: 'no member id: the eval deployment\'s fake Slack channels, cleared per case-repeat' },
  eval_fixture_log: { action: 'keep', why: 'no member id: what the eval deployment\'s fixture tool servers received, cleared per case-repeat' },
  eval_fixture_switch: { action: 'keep', why: 'no member id: the eval harness\'s fixture switches, cleared per case-repeat' },
  eval_slack_message: { action: 'keep', why: 'no member id: the eval deployment\'s planted fake Slack messages, cleared per case-repeat' },
  customer_data_reads: { action: 'keep', why: 'the access log of customer details: who read keeps the id, pseudonymous once their row is; the task it names goes with the person', kept: ['member_id'] },
  privacy_requests: { action: 'keep', why: 'no member id: a Shopify customer by Shopify id only, cleared when the request is closed (route 94); the topic and dates stay as the record that it was answered' },
}

/** The actions each retention class allows. */
export const ALLOWED: Readonly<Record<RetentionClass, readonly DeletionRule['action'][]>> = {
  audit: ['keep'],
  backup: ['keep'],
  account: ['pseudonymise', 'keep'],
  config: ['delete_rows', 'keep', 'derived'],
  retention_period: ['delete_rows', 'delete_objects', 'keep', 'derived', 'custom'],
  person: ['delete_rows', 'delete_objects'],
}

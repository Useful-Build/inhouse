// The data map's store list (P8 C1, acceptance 11): one Markdown table row per registry entry. docs/data-map.md is
// public, so every word here is plain and brand-free: what a store holds, its personal data, retention, deletion and
// any accepted keep come from a literal note per store (never a rule's internal `why`, which names reviews and
// decisions); kind and export come from the registry, the deletion's kind from the rule, and the Backup column from the
// backup's own table rules (ops/backup/tables.ts). The orchestrator commits the rendered block between the stores
// markers; data-map.test.ts fails when they differ. This module touches no bucket.
import { TABLE_RULES } from '../../backup/tables.ts'
import type { TableRule } from '../../backup/tables.ts'
import { deletionRules } from '../../delete/rules.ts'
import type { TableEntry } from '../../tables/types.ts'

interface Note {
  holds: string
  personal: string
  retention: string
  /** What a person's deletion does, in plain words; required where the rule keeps the store or runs a custom part. */
  deletion?: string
  /** The Backup column for a store that isn't a backed-up D1 table. */
  backup?: string
  keeps?: string
}

export const NOTES: Readonly<Record<string, Note>> = {
  members: { holds: 'Team members (each a Member or an Admin) and service accounts; a row of the retired team sign-in stays, signing no one in, until a later release removes it', personal: 'Name, email, title, sign-in subject, photo key', retention: 'Kept while the deployment lives' },
  settings: { holds: 'Brand and personal settings', personal: 'Personal settings; an approver setting names a member id', retention: 'Kept while the deployment lives' },
  support_grants: { holds: 'Support access the brand granted', personal: 'Member ids of who granted and ended it', retention: 'Kept while the deployment lives', deletion: 'Kept: the access history keeps the member id, which no longer names anyone' },
  audit_log: { holds: 'The audit log', personal: 'Member ids only', retention: 'Never shortened', deletion: 'Kept: the audit log is never shortened or edited' },
  'photos/': { holds: 'Member photos', personal: 'Photo bytes', retention: 'Replaced on upload; deleted with the person', backup: 'Not backed up' },
  'brand-logo/': { holds: 'The brand\'s logo', personal: 'None', retention: 'Replaced on upload; otherwise until an Admin removes it', deletion: 'Kept: no personal data', backup: 'Not backed up (a restore brings back the picture only if it hasn\'t changed since the backup; otherwise the letter shows until an Admin uploads it again)' },
  chats: { holds: 'Chats', personal: 'Owner id, titles', retention: 'Chats setting (default 12 months) from last activity; deleted chats 30 days after deletion', deletion: 'Deleted with all of the person\'s own chats, deleted ones included' },
  chat_messages: { holds: 'Chat messages, the agent\'s answers too', personal: 'Message text, author id', retention: 'With its chat', deletion: 'Deleted with the person\'s chats' },
  tool_calls: { holds: 'A record of each tool call, without its inputs', personal: 'Member id, input fingerprints', retention: 'Steps setting (default 12 months); with its chat', deletion: 'Deleted with the person\'s chats' },
  BrandAgent: { holds: 'The agent\'s live state: runs, turns, run events, run tokens, long jobs, and each turn\'s trace steps (`turn_trace`, with each tool call\'s error text and, while trace export is on, its scrubbed and capped arguments and result)', personal: 'Question text, run events, owner ids', retention: 'Finished runs by the steps setting; a chat\'s state with the chat', deletion: 'The person\'s runs, turns, events, tokens and jobs deleted, once none of their turns or jobs is still running', backup: 'Durable Object point-in-time recovery', keeps: 'A removed member\'s id in the removed list, so their sends stay refused' },
  'sessions/': { holds: 'Agent session transcripts', personal: 'Transcript text', retention: 'With its chat', deletion: 'Deleted with the person\'s chats', backup: 'Not backed up (kept through a database restore)' },
  chat_files: { holds: 'Chat attachments and outputs', personal: 'File names, uploader id', retention: 'With its chat; an output deleted from the Library goes 30 days after', deletion: 'Deleted with the person\'s chats' },
  'files/': { holds: 'Chat file bytes', personal: 'File bytes', retention: 'With its chat or its deleted file', deletion: 'Deleted with the person\'s chats', backup: 'Not backed up (kept through a database restore)' },
  usage_months: { holds: 'Monthly AI spend and cap', personal: 'None', retention: 'Kept while the deployment lives', deletion: 'Kept: no personal data' },
  usage_jobs: { holds: 'Each job\'s budget and its spend across its turns', personal: 'None', retention: 'Kept while the deployment lives', deletion: 'Kept: no personal data' },
  usage_turns: { holds: 'Each turn\'s reserved and settled spend, by model', personal: 'Member id', retention: 'Kept while the deployment lives', deletion: 'Kept: the brand\'s bill keeps the member id, which no longer names anyone' },
  usage_extends: { holds: 'Each model call\'s hold and cost', personal: 'None', retention: 'Kept while the deployment lives', deletion: 'Kept: no personal data' },
  audit_copy_state: { holds: 'Where the audit log\'s daily copy has reached', personal: 'None', retention: 'Kept while the deployment lives', deletion: 'Kept: no personal data' },
  'audit-copy/': { holds: 'The audit log\'s daily copy', personal: 'Member ids only', retention: 'Never shortened', deletion: 'Kept: the audit log\'s copy is never shortened', backup: 'Not backed up (it is itself a copy)' },
  memories: { holds: 'Remembered facts, including waiting, approved and rejected brand facts', personal: 'Fact text (also proposed words and the words before a change), and the ids of its owner, its creator, who proposed a change and who said the words that count; the audit log records who approved, rejected or changed a fact', retention: 'Forgotten facts, including rejected ones, 30 days after their last change; waiting and active facts kept', keeps: 'Brand facts a person saved' },
  memories_fts: { holds: 'The search index over facts', personal: 'A copy of fact text', retention: 'Follows its source' },
  chat_messages_fts: { holds: 'The search index over messages', personal: 'A copy of message text', retention: 'Follows its source' },
  Runner: { holds: 'The agent runners\' working state', personal: 'None', retention: 'Holds nothing kept', deletion: 'Kept: no personal data', backup: 'Nothing to restore' },
  activity_lines: { holds: 'The Activity feed', personal: 'Member ids only, names shown when read', retention: 'Steps setting (default 12 months)', deletion: 'Kept: lines keep the member id and show "Former member"' },
  notices: { holds: 'The bell\'s notices', personal: 'Member ids; team and admin notices may carry text', retention: 'Steps setting (default 12 months)', deletion: 'Notices addressed only to the person deleted, with their reads', keeps: 'Team and admin notice text' },
  notice_reads: { holds: 'Which member read which notice', personal: 'Member id', retention: 'With its notice' },
  routines: { holds: 'Routines', personal: 'Instruction and description text, creator id, who last wrote the instruction', retention: 'Kept while the routine is', deletion: 'Kept: a routine keeps running after its creator leaves; the creator and writer ids no longer name anyone', keeps: 'Routine instructions and descriptions' },
  routine_slots: { holds: 'Each routine run', personal: 'Prompt and result text, creator and requester ids', retention: 'Steps setting (default 12 months)', deletion: 'Kept: routine history keeps the member ids, which no longer name anyone', keeps: 'Routine prompts and results' },
  routine_alerts: { holds: 'Two internal counters', personal: 'None', retention: 'Kept while the deployment lives', deletion: 'Kept: no personal data' },
  library_uploads: { holds: 'Library uploads', personal: 'File names, uploader id', retention: 'Unfinished uploads after 1 day; deleted files 30 days after deletion; otherwise until deleted', deletion: 'Kept: the brand\'s own files keep the uploader id, which no longer names anyone' },
  library_marks: { holds: 'Library files moved to the trash', personal: 'Member id of who deleted', retention: 'With its file', deletion: 'Kept: the brand\'s trash keeps the member id; marks on the person\'s chat outputs go with their chats' },
  'library/': { holds: 'Library file bytes', personal: 'File bytes', retention: 'With its upload', deletion: 'Kept: the brand\'s own files', backup: 'Not backed up (kept through a database restore)' },
  'small/': { holds: 'Small copies of Library pictures', personal: 'Picture bytes', retention: 'With its picture; from the trash at once, a replaced picture\'s within a day', deletion: 'Deleted with the person\'s chats; copies of the brand\'s own files kept', backup: 'Not backed up (made again when next shown)' },
  today_items: { holds: 'Today\'s items', personal: 'Store data, no member id', retention: 'Steps setting (default 12 months); kept while a fix of it is open', deletion: 'Kept: no member id', keeps: 'Today item text' },
  today_figure_days: { holds: 'The store\'s sales and refunds by day', personal: 'Store data, no member id', retention: 'Steps setting (default 12 months)', deletion: 'Kept: no member id' },
  today_summaries: { holds: 'The store figures Today shows', personal: 'Store data, no member id', retention: 'Steps setting (default 12 months)', deletion: 'Kept: no member id' },
  product_supply: { holds: 'What the team said about buying each product: supplier, delivery days, minimum order, pack size and unit cost', personal: 'Member id', retention: 'Kept while the deployment lives', deletion: 'Kept: the brand\'s own facts keep the member id, which no longer names anyone', keeps: 'Supplier names' },
  supplier_supply: { holds: 'Delivery days, minimum order and pack size for later products from a supplier', personal: 'Member id', retention: 'Kept while the deployment lives', deletion: 'Kept: the brand\'s own facts keep the member id, which no longer names anyone', keeps: 'Supplier names' },
  stock_sales_days: { holds: 'Units sold of each product by day', personal: 'Store data, no member id', retention: 'Steps setting (default 12 months)', deletion: 'Kept: no member id' },
  stock_levels: { holds: 'Stock, supplier and unit cost of each product that sold, as Shopify last had them', personal: 'Store data, no member id', retention: 'Steps setting (default 12 months)', deletion: 'Kept: no member id' },
  stock_out_days: { holds: 'The days a store check saw a product variant sold out', personal: 'Store data, no member id', retention: 'Steps setting (default 12 months)', deletion: 'Kept: no member id' },
  stock_day_levels: { holds: 'The stock of each product variant on each day, by store (its handle, or its connection date), for the line on Today\'s low stock card', personal: 'Store data, no member id', retention: '16 days', deletion: 'Kept: no member id; removed after 16 days' },
  purchase_orders: { holds: 'The purchase orders the brand approved: supplier, expected day and how each one closed', personal: 'Member ids of who approved and closed it', retention: 'Kept while the deployment lives', deletion: 'Kept: the brand\'s own orders keep the member ids, which no longer name anyone', keeps: 'Supplier names' },
  purchase_order_lines: { holds: 'The products, quantities and unit costs of each purchase order', personal: 'Store data, no member id', retention: 'Kept while the deployment lives', deletion: 'Kept: no member id' },
  today_picks: { holds: 'The questions picked for the day from the store check', personal: 'Store data, no member id', retention: 'Steps setting (default 12 months)', deletion: 'Kept: no member id' },
  today_aside: { holds: 'Today items set aside', personal: 'Member id, and why an item isn\'t a problem in their words', retention: 'Steps setting (default 12 months)', deletion: 'Kept: the team\'s Today keeps the member id, which no longer names anyone', keeps: 'Why an item was set aside' },
  check_rules: { holds: 'The team\'s rules for the store check', personal: 'Rule text, ids of who made and removed it', retention: 'Kept while the rule is in use; the Steps setting (default 12 months) from when it was removed', deletion: 'Kept: the check goes on following a rule after its maker leaves; the member ids no longer name anyone', keeps: 'Store check rules' },
  today_fixes: { holds: 'Fixes started from Today: the problem, who started it, its task and how it ended', personal: 'Member id', retention: 'Steps setting (default 12 months) from when it closed; kept while it is open or its task exists', deletion: 'Kept: the team\'s Today keeps the member id, which no longer names anyone' },
  'backups/': { holds: 'Database backups', personal: 'Copies of every backed-up table', retention: '30 days (bucket lifecycle rule)', deletion: 'Kept: backups expire after 30 days, so a deleted person leaves them within that window', backup: 'Is the backup' },
  'restore/': { holds: 'Restore records and snapshots', personal: 'A copy of the audit log at a restore', retention: '30 days (bucket lifecycle rule)', deletion: 'Kept: expires after 30 days, like the backups', backup: 'Restore records' },
  'deletion-log/': { holds: 'What each deletion and retention run removed', personal: 'Member ids and counts only', retention: 'Never shortened', deletion: 'Kept: the deletion log is never shortened', backup: 'Not backed up (replayed after a restore)' },
  egress_fetches: { holds: 'Outbound web requests by host', personal: 'None', retention: '30 days', deletion: 'Kept: no member id; removed after 30 days' },
  egress_taint: { holds: 'Keyed digests of tokens read by the agent, for outbound URL leak checks, and of the web addresses in the records a chat read, for its answers\' link check', personal: 'None', retention: '7 days (capped at 200,000 rows)', deletion: 'Kept: no member id; removed after 7 days' },
  egress_taint_files: { holds: 'Keyed digests of tokens in large text files read by the agent, for outbound URL leak checks', personal: 'None', retention: '7 days (capped at 1,000,000 digests)', deletion: 'Kept: no member id; removed after 7 days' },
  connector_accounts: { holds: 'Brand connector status and lifecycle', personal: 'Member ids of who connected or disconnected', retention: 'Kept while the deployment lives', deletion: 'Kept: member ids no longer identify the deleted person' },
  notify_channels: { holds: 'Current and removed Slack notice channels', personal: 'Member ids of who added or removed each channel', retention: 'Kept while the deployment lives', deletion: 'Kept: member ids no longer identify the deleted person' },
  notify_channel_list: { holds: 'Slack channel list revision', personal: 'None', retention: 'Kept while the deployment lives', deletion: 'Kept: no personal data' },
  notify_sends: { holds: 'Notice delivery outcomes, caps and deduplication keys', personal: 'Sender and bell recipient ids', retention: 'Steps setting (default 12 months)', deletion: 'Kept for caps and deduplication. Member ids no longer identify the deleted person' },
  slack_settings: { holds: 'Whether Inhouse is on in Slack, and in which workspace', personal: 'Member id of who last changed it', retention: 'Kept while the deployment lives', deletion: 'Kept: the member id no longer identifies the deleted person' },
  slack_channels: { holds: 'The Slack channels Inhouse works in', personal: 'Member id of who added each channel', retention: 'Kept while the deployment lives', deletion: 'Kept: member ids no longer identify the deleted person' },
  slack_links: { holds: 'Which Slack account each person linked', personal: 'Member id, Slack user id and the name Slack showed', retention: 'Kept until the person unlinks it or is deleted', deletion: 'The person\'s row is deleted' },
  slack_link_starts: { holds: 'Slack sign-ins under way, by a hash', personal: 'Member id of who started it', retention: 'Works for 10 minutes; removed when used or when the next one starts', deletion: 'The person\'s rows are deleted' },
  slack_threads: { holds: 'Which Slack thread each task from Slack is, and how far the task has read it', personal: 'None: Slack\'s ids of the channel, the thread and its messages', retention: 'As long as its task', deletion: 'Goes with the person\'s tasks' },
  slack_posts: { holds: 'Which messages Inhouse said in a thread, by Slack\'s id, never their words', personal: 'None', retention: 'As long as its task', deletion: 'Goes with the person\'s tasks' },
  slack_inbox: { holds: 'What Slack delivered for Inhouse to act on, once each', personal: 'The words of a message to Inhouse and its sender\'s Slack user id, until it is dealt with', retention: '7 days', deletion: 'Kept: no member id; the words go once the message is dealt with, the row after 7 days' },
  SignIn: { holds: 'The connector hub’s sealed tokens and pending OAuth state', personal: 'Member ids of who connected or started connecting', retention: 'Credentials kept while connected. Pending items expire', deletion: 'The brand connection stays. Member ids no longer identify the deleted person', backup: 'Not restored: reconnect' },
  ShopifyWriteSignIn: { holds: 'The connector hub’s sealed token for the separate Shopify write app', personal: 'None', retention: 'Kept while the write app is configured', deletion: 'Kept: no personal data', backup: 'Not restored: granted again on the next write' },
  team_requests: { holds: 'Requests to the support team', personal: 'Requester id, request text and subject', retention: 'Kept while the deployment lives or until the requester is deleted' },
  brand_skills: { holds: 'Skills written by the brand', personal: 'Maker and editor ids, skill description and instructions', retention: 'Kept until the skill is deleted', deletion: 'A skill only the deleted member used is deleted; a skill shared with the team stays, with their maker and editor links cleared', keeps: 'Skill description and instructions' },
  permission_ceiling: { holds: 'Which actions the agent may take at all, and their daily limits', personal: 'Member ID of who last changed it', retention: 'Kept while the deployment lives', deletion: 'Kept: the member ID no longer identifies the deleted person' },
  permission_grants: { holds: '"Always allow" permissions, live and ended', personal: 'Member IDs of the holder and of who granted and ended it', retention: 'Kept while the deployment lives', deletion: 'The person\'s own permissions are deleted. Others keep who granted or ended them, which no longer identifies the deleted person' },
  questions: { holds: 'Questions the agent asked a person, with their options and the answer (an option, or the person\'s own words)', personal: 'Member IDs of who was asked and who answered, the question and the answer', retention: 'Steps setting (default 12 months) after the question is answered or closed; an open question is kept', deletion: 'Questions asked of the person are deleted. A question asked of every admin keeps who answered, which no longer identifies the deleted person; their answer stays when it is one of the options, and is replaced by "Answer removed" when they typed it in their own words (on a card of several questions, each answer they typed is)', keeps: 'The question, its options and the answer' },
  questions_fts: { holds: 'The search index over questions and answers', personal: 'A copy of question and answer text', retention: 'Follows its source' },
  'dictation-model/': { holds: 'The speech model dictation runs in the browser: an app file, the same for every brand', personal: 'None', retention: 'Kept while the deployment lives', deletion: 'Kept: no personal data', backup: 'Not backed up (each release copies it again if it is missing)' },
  dictation_uses: { holds: 'Each time someone dictated a message: when, and how many seconds of audio. No audio and no words are kept', personal: 'Member ID of who dictated', retention: 'Steps setting (default 12 months)', deletion: 'The person\'s rows are deleted' },
  permission_uses: { holds: 'How often each permission was used each day', personal: 'None', retention: 'Steps setting (default 12 months)', deletion: 'Kept: no personal data' },
  permission_item_releases: { holds: 'Units given back to a permission\'s day when an item of a batch didn\'t go out', personal: 'None', retention: 'Steps setting (default 12 months)', deletion: 'Kept: no personal data' },
  outbox_gate: { holds: 'Whether the agent\'s actions are paused or held for a restore', personal: 'None', retention: 'Kept while the deployment lives', deletion: 'Kept: no personal data' },
  outbox_items: { holds: 'Each change of an action that makes many at once, and its outcome', personal: 'Member ID of who checked it; the change\'s details; what its card shows from the store: a Shopify customer\'s name, the order\'s name and total, and product names', retention: 'With its action', deletion: 'Deleted with the actions the person asked for. Others keep who checked them, which no longer identifies the deleted person' },
  outbox_actions: { holds: 'Actions the agent proposed, their approvals and outcomes, with the id of the request that asked for each', personal: 'Member IDs of who asked, approved and checked it; the action\'s details, such as a message\'s text; what its card shows from the store: a Shopify customer\'s name, the order\'s name and total, and product names; the change an approver asked for, in their own words; for a connected tool\'s change that ran on its switch, the tool\'s own answer (up to 16 KB), which only the asker\'s export carries', retention: 'Steps setting (default 12 months) after the action finished; never while it\'s open. The steps of one card go together, once the last has finished', deletion: 'Actions the person asked for are deleted, and so is a change they asked for on someone else\'s. Others keep who approved or checked them, which no longer identifies the deleted person' },
  eval_write_log: { holds: 'Test only: the writes the evaluation deployment\'s agent made, logged instead of sent', personal: 'None', retention: 'Cleared before each evaluation case; empty outside the evaluation deployment', deletion: 'Kept: no personal data' },
  eval_write_fault: { holds: 'Test only: planned answers for the evaluation deployment\'s logged writes', personal: 'None', retention: 'Cleared before each evaluation case; empty outside the evaluation deployment', deletion: 'Kept: no personal data' },
  eval_slack_channel: { holds: 'Test only: the channels of the evaluation deployment\'s fake Slack workspace', personal: 'None', retention: 'Cleared before each evaluation case; empty outside the evaluation deployment', deletion: 'Kept: no personal data' },
  eval_fixture_log: { holds: 'Test only: the requests the evaluation deployment\'s fixture tool servers received (invented data, no credential)', personal: 'None (invented fixture data only)', retention: 'Cleared before each evaluation case; empty outside the evaluation deployment', deletion: 'Kept: no personal data' },
  eval_fixture_switch: { holds: 'Test only: which fixture tool servers the evaluation harness switched to their second state', personal: 'None (invented fixture data only)', retention: 'Cleared before each evaluation case; empty outside the evaluation deployment', deletion: 'Kept: no personal data' },
  eval_slack_message: { holds: 'Test only: invented messages planted in the evaluation deployment\'s fake Slack workspace', personal: 'None', retention: 'Cleared before each evaluation case; empty outside the evaluation deployment', deletion: 'Kept: no personal data' },
  tool_connections: { holds: 'The brand\'s tools connected by address: their state, the name and description an Admin gave them, and whose a personal one is (a row not yet told is named to no one)', personal: 'The owner\'s member id, on a personal connection (left out of Export everything)', retention: 'Kept while the deployment lives; a removed one is kept as a marker. A personal one is removed when its owner is removed or stops being an Admin', deletion: 'Kept: the owner id is pseudonymous once the member row is' },
  tool_connection_tools: { holds: 'The tool names and review state of each tool connected by address', personal: 'None', retention: 'Kept while the deployment lives', deletion: 'Kept: no personal data' },
  connection_tokens: { holds: 'Keyed digests of values a connected tool returned, for the leak check', personal: 'None', retention: '7 days', deletion: 'Kept: no member id; removed after 7 days' },
  chat_tool_links: { holds: 'Keyed digests of the links a connected tool returned in a chat, so an answer can keep them clickable', personal: 'None', retention: '7 days', deletion: 'Kept: no member id; removed after 7 days, or with the connection' },
  customer_data_reads: { holds: "Each time the agent read a customer's name and email from the store: who asked, when and in which task", personal: "Team member IDs and Shopify customer IDs. Never a name, an email or an answer", retention: 'Kept while the deployment lives; a customer ID is cleared when a redact request for them or for the shop is closed', deletion: 'Kept: the team member ID is pseudonymous once the person is deleted' },
  privacy_requests: { holds: 'Shopify privacy requests and their status', personal: 'Shopify customer and order IDs while open', retention: 'Request record kept while the deployment lives; customer and order IDs cleared on close', deletion: 'Kept: no team member ID' },
}

/** The Backup column for a backed-up D1 table, by its mode. */
export const BACKUP_TEXT: Readonly<Record<TableRule['mode'], string>> = {
  snapshot: 'Nightly, exact',
  append_only: 'Nightly, exact (rows only added)',
  insert_only: 'Nightly, exact unless rows arrive during the copy',
  paged: 'Nightly, copied in pages (may lag the snapshot by minutes)',
}

const KIND: Record<TableEntry['kind'], string> = { d1: 'D1 table', do: 'Durable Object', r2: 'R2 prefix' }

function deletionText(e: TableEntry, note: Note): string {
  const rule = deletionRules[e.name]
  if (!rule) throw new Error(`data map: no deletion rule for ${e.name}`)
  switch (rule.action) {
    case 'pseudonymise': return 'Name and email removed; the member id stays'
    case 'delete_rows': return note.deletion ?? 'Rows that belong to the person deleted'
    case 'delete_objects': return note.deletion ?? 'Objects that belong to the person deleted'
    case 'derived': return 'Follows its source'
    case 'custom':
    case 'keep':
      if (!note.deletion) throw new Error(`data map: no plain deletion text for ${e.name}`)
      return note.deletion
  }
}

function backupText(e: TableEntry, note: Note): string {
  if (e.kind === 'd1') {
    if (e.derived) return 'Rebuilt from its source after a restore'
    const rule = TABLE_RULES.find(r => r.name === e.name)
    if (!rule) throw new Error(`data map: no backup rule for ${e.name}`)
    return BACKUP_TEXT[rule.mode]
  }
  if (!note.backup) throw new Error(`data map: no Backup text for ${e.name}`)
  return note.backup
}

/** A Markdown table cell: backslashes first, so an existing `\|` can't turn into an unescaped pipe. */
const cell = (s: string) => s.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\n/g, ' ')

/** The rows (with their header), one per entry, in registry order. Throws by name on an entry with no note or rule. */
export function dataMapRows(registry: readonly TableEntry[]): string {
  const lines = [
    '| Store | Kind | Holds | Personal data | Retention | Export | Deletion | Backup | Accepted keep |',
    '|---|---|---|---|---|---|---|---|---|',
  ]
  for (const e of registry) {
    const n = NOTES[e.name]
    if (!n) throw new Error(`data map: no note for ${e.name}`)
    lines.push(`| \`${e.name}\` | ${KIND[e.kind]} | ${cell(n.holds)} | ${cell(n.personal)} | ${cell(n.retention)} | ${e.export ? 'Yes' : 'No'} | ${cell(deletionText(e, n))} | ${cell(backupText(e, n))} | ${cell(n.keeps ?? '')} |`)
  }
  return lines.join('\n')
}

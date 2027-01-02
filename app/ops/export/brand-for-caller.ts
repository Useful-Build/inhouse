// "Export everything" for the person asking (route 95, P8a D): the brand's shared data, and nothing of another person's
// that the access matrix wouldn't show this caller (master plan, standing decision 10, option 1).
// C1 also has `person` (one member's own export) and `brand` (the ops CLI's
// whole-brand export).
//
// Every `export: true` store in the registry declares here how this scope reads it (brand-for-caller.test.ts fails on a store
// with no policy, or a policy for a store that isn't exported), and `planExport` refuses a store it finds none for:
// - `whole`: every row or object; brand data the matrix shows every caller of route 95.
// - `rows`: D1 rows matching `where`, each optionally cut by `project` (which reads and
//   drops any `columns` the policy adds to the row).
// - `own_objects`: R2 objects under the caller's own `<memberId>` pattern.
// - `own_chat_files`: R2 objects of the caller's own chats (`files/<chatId>/`).
//
// Chats: a person's own only (routes 22 and 24 are personal: they give a person their own chats). Other members'
// photos stay out too, though route 15 serves them one at a time.
import { memberRecord } from '../../server/db/members.ts'
import type { MemberRow } from '../../server/db/members.ts'
import type { SqlValue } from '../../server/db/sql.ts'
import { mayReadRoutineTrace } from '../../server/routines/store.ts'

/** Who asked: a person (an Admin). Route 95's matrix row lets no one else through. */
export interface ExportCaller {
  kind: 'person'
  memberId: string
}

export interface RowFilter {
  where: string
  params: SqlValue[]
}

type Project = (row: Record<string, unknown>, caller: ExportCaller) => Record<string, unknown>

export type CallerPolicy =
  | { kind: 'whole'; why: string }
  | ({ kind: 'rows'; why: string; where: (caller: ExportCaller) => RowFilter } & (
    | { columns?: undefined; project?: Project }
    /** Extra SELECT columns (SQL, no parameters) computed per row: only with a `project`, which reads and drops them. */
    | { columns: string; project: Project }
  ))
  | { kind: 'own_objects'; why: string }
  | { kind: 'own_chat_files'; why: string }

/** The caller's own chats, as a subquery on one parameter (their member id). */
export const OWN_CHATS = 'SELECT id FROM chats WHERE owner_id = ?'
const ownChatRows = (column: string) => (c: ExportCaller): RowFilter =>
  ({ where: `${column} IN (${OWN_CHATS})`, params: [c.memberId] })
const everyRow = (): RowFilter => ({ where: '1', params: [] })
/** The row without the named columns (one door: another person's chat, run and turn ids stay out of an Admin's export). */
const without = (row: Record<string, unknown>, cols: readonly string[]): Record<string, unknown> =>
  Object.fromEntries(Object.entries(row).filter(([k]) => !cols.includes(k)))
/**
 * An action without a connected tool's answer text: a switch write's `result_json` holds the tool's own answer (`result`,
 * outbox/dispatch.ts) beside its safe ref, and only its asker's own chat ever got it (route 120's card shows the ref
 * alone). Another person's, or a routine's, action goes out with the rest of `result_json` only.
 */
const answerless = (row: Record<string, unknown>): Record<string, unknown> => {
  if (typeof row.result_json !== 'string') return row
  const { result: _answer, ...rest } = JSON.parse(row.result_json) as Record<string, unknown>
  return { ...row, result_json: JSON.stringify(rest) }
}
/**
 * An action without the change its approver asked for, unless the card shows it to this caller (outbox/card.ts): they asked
 * for the action, or answer it (an admins card, as the caller is an Admin). Anyone else's note is their words to their agent.
 */
const noteFor = (row: Record<string, unknown>, c: ExportCaller): Record<string, unknown> =>
  (row.asked_by === c.memberId || row.approver === c.memberId || row.approver_kind === 'admins' ? row : without(row, ['change_note', 'change_note_by']))
/**
 * Whether the caller may have a routine run's ids, by its routine's creator: route 33's rule (`mayReadRoutineTrace`), a
 * person's routine's run its creator only, a system routine's an Admin (route 95's only person); nobody when the run's routine can't be found (null).
 */
const mayReadRun = (creator: unknown, c: ExportCaller): boolean => {
  if (creator !== null && typeof creator !== 'string') throw new Error(`export: a routine run's creator is ${typeof creator}`)
  return creator !== null && mayReadRoutineTrace(creator, { memberId: c.memberId, admin: true })
}
/**
 * A `trace_creator` column: the creator of the routine whose run (or turn) id is the SQL `id`, as route 33 looks it up
 * (`routineRunOf`: a slot in the routine principal's chat); NULL when none.
 */
const runCreator = (id: string) =>
  `(SELECT s.creator_id FROM routine_slots s JOIN chats c ON c.id = s.chat_id WHERE c.owner_id = 'm_system' AND (s.run_id = ${id} OR s.turn_id = ${id}) LIMIT 1) AS trace_creator`

/**
 * The connections route 70 lists to the caller: the brand's and their own. A row whose owner the copy hasn't been told
 * (`owner_known = 0`) may be anyone's, so it stays out, as the prompt leaves it out.
 */
const CALLERS_CONNECTIONS = 'owner_known = 1 AND (owner IS NULL OR owner = ?)'

/** One policy per `export: true` registry entry, by name. */
export const BRAND_FOR_CALLER: Readonly<Record<string, CallerPolicy>> = {
  // Route 3 (`memberRecord`): person rows only, with the Members page's fields. No sign-in subject, no service row and
  // no retired `inhouse` row.
  members: {
    kind: 'rows',
    why: 'route 3: person rows, memberRecord fields only',
    where: () => ({ where: "kind = 'person'", params: [] }),
    project: row => ({ ...memberRecord(row as unknown as MemberRow) }),
  },
  // Routes 9 and 11 (brand and technical settings, everyone); route 7 (personal) is the person's own only.
  settings: {
    kind: 'rows',
    why: "routes 9 and 11: the brand's settings; route 7: the caller's own personal settings",
    where: c => ({ where: "owner = 'brand' OR owner = ?", params: [c.memberId] }),
  },
  support_grants: { kind: 'whole', why: 'route 16: Admins read every grant' },
  // Routes 19 and 20: brand data, every line. One door: a Slack or bell send's line names the run that sent it; that run id
  // goes out only on the caller's own lines (it can lead to another person's chat).
  audit_log: {
    kind: 'rows',
    why: "routes 19 and 20: brand data, every line; a send's run id only on the caller's own lines",
    where: everyRow,
    project: (row, c) => {
      if (row.action !== 'notify.send' || row.actor_id === c.memberId) return row
      const { runId: _run, ...args } = JSON.parse(row.args_json as string) as Record<string, unknown>
      return { ...row, args_json: JSON.stringify(args) }
    },
  },
  'photos/': { kind: 'own_objects', why: "the caller's own photo only" },
  'brand-logo/': { kind: 'whole', why: 'route 198: the brand\'s logo, which everyone sees' },
  chats: {
    kind: 'rows',
    why: "routes 22 and 24 (personal): the caller's own chats",
    where: c => ({ where: 'owner_id = ?', params: [c.memberId] }),
  },
  chat_messages: { kind: 'rows', why: "the caller's own chats' messages", where: ownChatRows('chat_id') },
  tool_calls: { kind: 'rows', why: "the caller's own chats' tool calls", where: ownChatRows('chat_id') },
  chat_files: { kind: 'rows', why: "the caller's own chats' files", where: ownChatRows('chat_id') },
  'files/': { kind: 'own_chat_files', why: "the caller's own chats' file bytes" },
  usage_months: { kind: 'whole', why: 'route 42: the brand\'s spend' },
  // Route 42: the brand's spend by member. One door: another person's turn keeps who, which model and what it cost, never
  // its chat, run, turn or job ids, or when it ran.
  usage_turns: {
    kind: 'rows',
    why: "route 42: the brand's spend by member; another person's turns without their chat, run, turn or job ids or times",
    where: everyRow,
    project: (row, c) => (row.member_id === c.memberId ? row
      : without(row, ['turn_id', 'run_id', 'chat_id', 'job_id', 'routine_id', 'created_at_ms', 'settled_at_ms', 'stamp'])),
  },
  // Route 43 shows active brand facts and the caller's own active facts; route 77 shows waiting brand facts to Admins.
  // A forgotten fact no route shows; another person's facts never.
  // A brand fact keeps the chat it came from only for the person who saved it (one door).
  memories: {
    kind: 'rows',
    why: "routes 43 and 77: brand facts (active or waiting) and the caller's own active facts; a source chat only the caller's",
    where: c => ({ where: "(scope = 'brand' AND status IN ('active', 'waiting')) OR (scope = 'person' AND owner_id = ? AND status = 'active')", params: [c.memberId] }),
    project: (row, c) => (row.created_by === c.memberId ? row : without(row, ['source_chat_id'])),
  },
  // Route 59: brand data. A line's trace is a routine run's, and goes only where route 59 shows it (one door).
  activity_lines: {
    kind: 'rows',
    why: "route 59: brand data; a routine run's trace only for whoever route 33 lets read it",
    where: everyRow,
    columns: runCreator('activity_lines.trace'),
    project: ({ trace_creator: creator, ...row }, c) => (row.trace === null || mayReadRun(creator, c) ? row : { ...row, trace: null }),
  },
  // Route 52: brand data. The chat a routine was made in is its creator's only (one door).
  routines: {
    kind: 'rows',
    why: "route 52: brand data; the chat it was made in only the caller's",
    where: everyRow,
    project: (row, c) => (row.creator_id === c.memberId ? row : without(row, ['source_chat_id'])),
  },
  // Route 86: brand data. A run's chat, run and turn ids go only to whoever route 33 lets read the run (one door), and so
  // do its summary, its report, how long it took and whether it was quiet: they say what the run did, and routes 52 and
  // 86 show them only beside the chat id. Its end goes with them: the end less the start is how long it took.
  routine_slots: {
    kind: 'rows',
    why: "route 86: brand data; a run's chat, run and turn ids, summary, report, end, duration and quiet mark only for whoever route 33 lets read it",
    where: everyRow,
    project: (row, c) => (mayReadRun(row.creator_id, c) ? row
      : without(row, ['chat_id', 'run_id', 'turn_id', 'summary_text', 'report_text', 'ended_at_ms', 'duration_ms', 'quiet'])),
  },
  library_uploads: { kind: 'whole', why: 'route 62: brand data' },
  library_marks: { kind: 'whole', why: 'route 62: brand data' },
  'library/': { kind: 'whole', why: 'route 64: brand data' },
  // Route 57: brand data. An item's run (its trace) goes only where route 57 shows it (one door).
  today_items: {
    kind: 'rows',
    why: "route 57: brand data; an item's run only for whoever route 33 lets read it",
    where: everyRow,
    columns: runCreator('today_items.run_id'),
    project: ({ trace_creator: creator, ...row }, c) => {
      if (mayReadRun(creator, c)) return row
      const { routineRun: _run, ...item } = JSON.parse(row.item_json as string) as Record<string, unknown>
      return { ...without(row, ['run_id']), item_json: JSON.stringify(item) }
    },
  },
  today_aside: { kind: 'whole', why: 'route 57: brand data' },
  check_rules: { kind: 'whole', why: 'route 191: brand data' },
  today_fixes: {
    kind: 'rows',
    why: 'route 57: who is fixing what; the task only for whoever started it (one door)',
    where: everyRow,
    project: (row, c) => (row.started_by === c.memberId ? row : without(row, ['chat_id'])),
  },
  today_figure_days: { kind: 'whole', why: 'route 57\'s summary: brand data' },
  today_summaries: { kind: 'whole', why: 'route 57: brand data' },
  today_picks: { kind: 'whole', why: 'route 57\'s picks: brand data' },
  product_supply: { kind: 'whole', why: 'supply_get: brand data' },
  supplier_supply: { kind: 'whole', why: 'supply_get: brand data' },
  stock_sales_days: { kind: 'whole', why: 'supply_get: brand data' },
  stock_levels: { kind: 'whole', why: 'supply_get: brand data' },
  stock_out_days: { kind: 'whole', why: 'supply_get: brand data' },
  stock_day_levels: { kind: 'whole', why: 'route 57\'s low stock card: brand data' },
  purchase_orders: { kind: 'whole', why: 'supply_get: brand data' },
  purchase_order_lines: { kind: 'whole', why: 'supply_get: brand data' },
  // Route 80: everyone reads requests.
  team_requests: { kind: 'rows', why: 'route 80: every request', where: everyRow },
  // Routes 70 and 73: shared connection and channel metadata. Allowlist fields independently of the stored schema.
  connector_accounts: {
    kind: 'rows',
    why: 'route 70: connection metadata without attribution or internal request ids',
    where: () => ({ where: '1', params: [] }),
    project: ({ account_id, connector, last_state, last_state_at_ms, connected_at_ms, disconnected_at_ms }) =>
      ({ account_id, connector, last_state, last_state_at_ms, connected_at_ms, disconnected_at_ms }),
  },
  notify_channels: {
    kind: 'rows',
    why: 'route 73: listed channels without attribution or internal request ids',
    where: () => ({ where: 'removed_at_ms IS NULL', params: [] }),
    project: ({ channel_id, name, alerts, summary }) => ({ channel_id, name, alerts, summary }),
  },
  slack_channels: {
    kind: 'rows',
    why: 'route 182: the channels Inhouse works in, without attribution',
    where: everyRow,
    project: ({ channel_id, name }) => ({ channel_id, name }),
  },
  notify_channel_list: {
    kind: 'rows',
    why: 'route 73: shared channel list revision',
    where: () => ({ where: '1', params: [] }),
    project: ({ rev, updated_at_ms }) => ({ rev, updated_at_ms }),
  },
  // Stage 2 A1 (routes 79 and 84): an Admin sees every skill.
  brand_skills: { kind: 'rows', why: 'routes 79 and 84: an Admin sees every skill', where: everyRow },
  // Stage 1 M2-A. The ceiling holds no person's data beyond who changed it. Route 110 shows an Admin every grant (route 95's
  // only person is an Admin).
  permission_ceiling: { kind: 'whole', why: 'brand configuration: which writes exist and their daily ceiling' },
  permission_grants: {
    kind: 'rows',
    why: 'route 110: an Admin sees every grant',
    where: everyRow,
  },
  // Stage 1 M2-B. Route 120 shows an Admin every card's facts but never another person's chat:
  // another person's action goes without its chat, run, turn and tool call ids, and so does a routine's (its chat is the
  // routine principal's run chat, which no person opens).
  outbox_actions: {
    kind: 'rows',
    why: "route 120: an Admin sees every card's facts, a chat's ids only for their own chat's, a change note only on a card they asked for or answer",
    where: everyRow,
    project: (row, c) => (row.asked_by === c.memberId && row.origin !== 'routine' ? row
      : answerless(without(noteFor(row, c), ['chat_id', 'run_id', 'turn_id', 'tool_use_id', 'job_id', 'request_id']))),
  },
  // Stage 1 M3-B. Route 125 shows a batch's items (position, line, outcome) to whoever sees its card: an Admin every
  // batch's. An item never carries its chat or call ids out (a collected item's call may be
  // another person's chat; the batch row says whose).
  outbox_items: {
    kind: 'rows',
    why: "route 125: a batch's items to whoever sees its card, without chat or call ids",
    where: everyRow,
    project: row => {
      const { chat_id: _chat, tool_use_id: _tool, ...rest } = row
      return rest
    },
  },
  // Stage 1 M2-Q. Route 140 shows a person the questions asked of them (and an Admin those asked of every admin); a
  // question asked of another member is that member's chat. One door: the chat, turn and
  // call ids go out only on a question asked in the caller's own chat (asked as its owner); a routine's or every
  // admin's sits in a chat that isn't theirs.
  questions: {
    kind: 'rows',
    why: "route 140: the questions asked of the caller, or of every admin; chat ids only for the caller's own chat",
    where: c => ({ where: "asked_of = ? OR asked_of = 'admins'", params: [c.memberId] }),
    project: (row, c) => (row.asked_as === 'owner' && row.asked_of === c.memberId ? row
      : without(row, ['chat_id', 'turn_id', 'tool_use_id'])),
  },
  // Route 70 lists the brand's connections to every caller and a personal one to its owner only, and route
  // 162 shows an Admin each one it lists: the copy's facts and text, without the internal request id. The tools' names and
  // hashes follow their connection (route 168). Neither table holds an address or a secret.
  tool_connections: {
    kind: 'rows',
    why: "routes 70 and 162: the brand's connections and the caller's own, without internal request ids",
    where: c => ({ where: CALLERS_CONNECTIONS, params: [c.memberId] }),
    project: ({ account_id, slug, name, about, transport, path, connector, state, trusted, admin_may_sign_in, paused, generation, policy_rev, removed, removed_at_ms }) =>
      ({ account_id, slug, name, about, transport, path, connector, state, trusted, admin_may_sign_in, paused, generation, policy_rev, removed, removed_at_ms }),
  },
  tool_connection_tools: {
    kind: 'rows',
    why: "route 168: tool names, hashes and review state of the brand's connections and the caller's own",
    where: c => ({ where: `account_id IN (SELECT account_id FROM tool_connections WHERE ${CALLERS_CONNECTIONS})`, params: [c.memberId] }),
  },
}

/** P5 stores excluded from every export by the registry. */
export const P5_EXPORT_EXCLUSIONS = {
  notify_sends: 'internal caps and delivery deduplication, with personal recipient ids',
  SignIn: 'sealed connector credentials and pending OAuth state',
} as const

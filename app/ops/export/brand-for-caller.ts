// "Export everything" for the person asking (route 95, P8a D): the brand's shared data, and nothing of another person's
// that the access matrix wouldn't show this caller (master plan, standing decision 10, option 1).
// C1 also has `person` (one member's own export) and `brand` (the ops CLI's
// whole-brand export).
//
// Every `export: true` store in the registry declares here how this scope reads it (brand-for-caller.test.ts fails on a store
// with no policy, or a policy for a store that isn't exported), and `planExport` refuses a store it finds none for:
// - `whole`: every row or object; brand data the matrix shows every caller of route 95.
// - `rows`: D1 rows matching `where` (null: none for this caller), each optionally cut by `project`.
// - `own_objects`: R2 objects under the caller's own `<memberId>` pattern; a person only (the Inhouse team has none).
// - `own_chat_files`: R2 objects of the caller's own chats (`files/<chatId>/`); a person only.
//
// Chats: a person's own only (`ownerObject`: routes 22 and 24 give a person their own chats). The Inhouse team gets no
// chats here: the matrix lets them open a chat one request at a time under a grant, each one audited, but a bulk copy of
// every member's chats is more than that, so this export is stricter than the matrix there (and for other members'
// photos, which route 15 serves one at a time).
import { memberRecord } from '../../server/db/members.ts'
import type { MemberRow } from '../../server/db/members.ts'
import type { SqlValue } from '../../server/db/sql.ts'

/** Who asked: a person (an Admin) or the Inhouse team under a grant. Route 95's matrix row lets no one else through. */
export interface ExportCaller {
  kind: 'person' | 'inhouse'
  memberId: string
}

export interface RowFilter {
  where: string
  params: SqlValue[]
}

export type CallerPolicy =
  | { kind: 'whole'; why: string }
  | {
    kind: 'rows'
    why: string
    where: (caller: ExportCaller) => RowFilter | null
    project?: (row: Record<string, unknown>, caller: ExportCaller) => Record<string, unknown>
  }
  | { kind: 'own_objects'; why: string }
  | { kind: 'own_chat_files'; why: string }

const person = (c: ExportCaller): boolean => c.kind === 'person'
/** The caller's own chats, as a subquery on one parameter (their member id). */
export const OWN_CHATS = 'SELECT id FROM chats WHERE owner_id = ?'
const ownChatRows = (column: string) => (c: ExportCaller): RowFilter | null =>
  person(c) ? { where: `${column} IN (${OWN_CHATS})`, params: [c.memberId] } : null

/** One policy per `export: true` registry entry, by name. */
export const BRAND_FOR_CALLER: Readonly<Record<string, CallerPolicy>> = {
  // Route 3 (`memberRecord`): person rows only, with the Members page's fields. No sign-in subject, no Inhouse team or
  // service row.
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
    where: c => (person(c) ? { where: "owner = 'brand' OR owner = ?", params: [c.memberId] } : { where: "owner = 'brand'", params: [] }),
  },
  support_grants: { kind: 'whole', why: 'route 16: Admins and the Inhouse team read every grant' },
  audit_log: { kind: 'whole', why: 'routes 19 and 20: brand data, read whole' },
  'photos/': { kind: 'own_objects', why: "the caller's own photo only" },
  chats: {
    kind: 'rows',
    why: "routes 22 and 24 (ownerObject): the caller's own chats; none for the Inhouse team",
    where: c => (person(c) ? { where: 'owner_id = ?', params: [c.memberId] } : null),
  },
  chat_messages: { kind: 'rows', why: "the caller's own chats' messages", where: ownChatRows('chat_id') },
  tool_calls: { kind: 'rows', why: "the caller's own chats' tool calls", where: ownChatRows('chat_id') },
  chat_files: { kind: 'rows', why: "the caller's own chats' files", where: ownChatRows('chat_id') },
  'files/': { kind: 'own_chat_files', why: "the caller's own chats' file bytes" },
  usage_months: { kind: 'whole', why: 'route 42: the brand\'s spend' },
  usage_turns: { kind: 'whole', why: "route 42: the brand's spend by member" },
  // Route 43 shows active brand facts and the caller's own active facts; route 77 shows waiting brand facts to Admins
  // and the Inhouse team. A forgotten fact no route shows; another person's facts never.
  memories: {
    kind: 'rows',
    why: "routes 43 and 77: brand facts (active or waiting) and the caller's own active facts",
    where: c => (person(c)
      ? { where: "(scope = 'brand' AND status IN ('active', 'waiting')) OR (scope = 'person' AND owner_id = ? AND status = 'active')", params: [c.memberId] }
      : { where: "scope = 'brand' AND status IN ('active', 'waiting')", params: [] }),
  },
  activity_lines: { kind: 'whole', why: 'route 59: brand data' },
  routines: { kind: 'whole', why: 'route 52: brand data' },
  routine_slots: { kind: 'whole', why: 'route 86: brand data' },
  library_uploads: { kind: 'whole', why: 'route 62: brand data' },
  library_marks: { kind: 'whole', why: 'route 62: brand data' },
  'library/': { kind: 'whole', why: 'route 64: brand data' },
  today_items: { kind: 'whole', why: 'route 57: brand data' },
  today_aside: { kind: 'whole', why: 'route 57: brand data' },
  'deletion-log/': { kind: 'whole', why: 'member ids, keys and counts only, like the audit log' },
  // Route 80: everyone reads requests; the Inhouse team gets no requester id.
  team_requests: {
    kind: 'rows',
    why: 'route 80: every request; the Inhouse team without the requester id',
    where: () => ({ where: '1', params: [] }),
    project: (row, c) => {
      if (person(c)) return row
      const { requested_by: _by, ...rest } = row
      return rest
    },
  },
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
    project: ({ channel_id, name, alerts }) => ({ channel_id, name, alerts }),
  },
  notify_channel_list: {
    kind: 'rows',
    why: 'route 73: shared channel list revision',
    where: () => ({ where: '1', params: [] }),
    project: ({ rev, updated_at_ms }) => ({ rev, updated_at_ms }),
  },
  brand_skills: { kind: 'whole', why: 'route 84: brand data' },
  // Stage 1 M2-A. The ceiling holds no person's data beyond who changed it. Route 110 shows an Admin every grant and the
  // Inhouse team none, so the grants go to a person (route 95's only person is an Admin) and not to the Inhouse team.
  permission_ceiling: { kind: 'whole', why: 'brand configuration: which writes exist and their daily ceiling' },
  permission_grants: {
    kind: 'rows',
    why: 'route 110: an Admin sees every grant; the Inhouse team sees none',
    where: c => (person(c) ? { where: '1', params: [] } : null),
  },
  // Stage 1 M2-B. Route 120 shows an Admin every card's facts but never another person's chat, and the Inhouse team none:
  // another person's action goes without its chat, run, turn and tool call ids.
  outbox_actions: {
    kind: 'rows',
    why: "route 120: an Admin sees every card's facts, a chat's ids only for their own; the Inhouse team sees none",
    where: c => (person(c) ? { where: '1', params: [] } : null),
    project: (row, c) => {
      if (row.asked_by === c.memberId) return row
      const { chat_id: _chat, run_id: _run, turn_id: _turn, tool_use_id: _tool, job_id: _job, ...rest } = row
      return rest
    },
  },
  // Stage 1 M3-B. Route 125 shows a batch's items (position, line, outcome) to whoever sees its card: an Admin every
  // batch's, the Inhouse team none. An item never carries its chat or call ids out (a collected item's call may be
  // another person's chat; the batch row says whose).
  outbox_items: {
    kind: 'rows',
    why: "route 125: a batch's items to whoever sees its card, without chat or call ids; the Inhouse team sees none",
    where: c => (person(c) ? { where: '1', params: [] } : null),
    project: row => {
      const { chat_id: _chat, tool_use_id: _tool, ...rest } = row
      return rest
    },
  },
  // Stage 1 M2-Q. Route 140 shows a person the questions asked of them (and an Admin those asked of every admin); a
  // question asked of another member is that member's chat. The Inhouse team gets none.
  questions: {
    kind: 'rows',
    why: 'route 140: the questions asked of the caller, or of every admin',
    where: c => (person(c) ? { where: "asked_of = ? OR asked_of = 'admins'", params: [c.memberId] } : null),
  },
  // Stage 1 M4-R2. Route 70 shows every caller the brand's tools connected by address, and route 162 an Admin and the
  // Inhouse team each one: the copy's facts and text, without the internal request id. The tools' names and hashes are
  // the same connections' (route 168, Admins and the Inhouse team). Neither table holds an address or a secret.
  tool_connections: {
    kind: 'rows',
    why: 'routes 70 and 162: connection facts and the typed name and about line, without internal request ids',
    where: () => ({ where: '1', params: [] }),
    project: ({ account_id, slug, name, about, transport, path, connector, state, trusted, admin_may_sign_in, paused, generation, policy_rev, removed, removed_at_ms }) =>
      ({ account_id, slug, name, about, transport, path, connector, state, trusted, admin_may_sign_in, paused, generation, policy_rev, removed, removed_at_ms }),
  },
  tool_connection_tools: { kind: 'whole', why: 'route 168: a connected tool\'s tool names, hashes and review state' },
  // Stage 1 M5-R (N71). Route 57 shows every caller the findings (their accepted check, entity and fields) and the
  // brief: both go whole, without the write guard. Route 183 shows the watchlist's scripts to Admins: the watchlist goes
  // to a person (route 95's only person is an Admin), scripts as text, and not to the Inhouse team.
  findings: {
    kind: 'rows',
    why: 'route 57: a finding\'s check, entity and fields, without the internal write guard',
    where: () => ({ where: '1', params: [] }),
    project: ({ stamp: _stamp, ...rest }) => rest,
  },
  proactive_briefs: { kind: 'whole', why: 'route 57: the morning brief\'s counts and accepted check names' },
  watch_checks: {
    kind: 'rows',
    why: 'route 183: an Admin sees every check and its script, the suggesting chat only for their own; the Inhouse team gets none here',
    where: c => (person(c) ? { where: '1', params: [] } : null),
    project: ({ stamp: _stamp, ...rest }, c) => {
      if (rest.suggested_by === c.memberId) return rest
      const { suggested_chat: _chat, ...others } = rest
      return others
    },
  },
}

/** P5 stores excluded from every export by the registry. */
export const P5_EXPORT_EXCLUSIONS = {
  notify_sends: 'internal caps and delivery deduplication, with personal recipient ids',
  SignIn: 'sealed connector credentials and pending OAuth state',
} as const

// N14's admission: every write proposal is bound to a real call by the main agent in a live turn. The
// runner's audit hook posts each tool call to the egress's `/audit/` and blocks the call until the Worker has stored
// it (egress/audit.ts); M1-E added who made the call (`agentId`, null for the main agent) and the SHA-256 of its raw
// input (`inputSha256`). The calls that can propose a write (the `actions` server's tools, and `approval_request` and,
// since M2-N, `notification_send` on the `inhouse` server) are kept here, in BrandAgent's SQLite, as `tool_invocations`.
//
// `admitAction(turnId, tool, inputSha256)` is one synchronous step: the turn is live and not fenced, the brand isn't
// paused, the turn's person isn't removed, and an unused invocation of this turn matches the tool name and the hash and
// has no `agent_id`. It marks that invocation used and answers its `tool_use_id`, which the outbox keys the action on.
// So a helper's call, a hand-made request and a replay with other arguments all fail; the JSON-RPC id and any id in a
// request body are never trusted. The same call made again (the same tool and input, with every matching invocation
// already used) is answered with the last one's `tool_use_id`: the outbox then returns that call's action as it is,
// and nothing new is asked or sent.
//
// `code_run` on the `apps` server is kept too, so a script BrandAgent admitted may propose writes.
// One admitted call has one stored set (`script_runs`): what the hub answered (`data`) and the proposals, written once
// (the first write wins) and read back by any replay of the same call, which never runs the script again. A row is kept
// only for an admitted (used) code_run invocation of its turn, and goes with the invocations after INVOCATION_KEEP_MS
// (`pruneInvocations`): it may hold data a script read, so it follows exactly what tool_invocations does.
import type { AuditEntry } from '../../../shared/protocol/index.ts'
import { CODE_RUN_TOOL, proposesWrite } from '../../../shared/protocol/writes.ts'

// The predicate and the tool names live in shared/, so the runner holds exactly these calls until their record is stored.
export { ACTIONS_TOOL_PREFIX, APPROVAL_REQUEST_TOOL, CODE_RUN_TOOL, NOTIFICATION_SEND_TOOL, proposesWrite } from '../../../shared/protocol/writes.ts'

/** How the server's words for a write that went out and whose tool answered with an error begin (egress/actions.ts); map-events.ts reads it. */
export const WENT_OUT_FAILED = "It went out, but it didn't succeed"

/** Invocations are kept a day: no turn lives that long (a job's turns are each shorter than its 8-hour cap). */
export const INVOCATION_KEEP_MS = 24 * 60 * 60_000

export function createInvocationTables(sql: SqlStorage): void {
  // No person key: a turn, a call and a hash. Rows go after `INVOCATION_KEEP_MS` (the asks sweep, asks.ts).
  sql.exec(`CREATE TABLE IF NOT EXISTS tool_invocations (turn_id TEXT NOT NULL, tool_use_id TEXT NOT NULL, tool_name TEXT NOT NULL,
    agent_id TEXT, input_sha256 TEXT NOT NULL, used INTEGER NOT NULL DEFAULT 0, at_ms INTEGER NOT NULL, PRIMARY KEY (turn_id, tool_use_id))`)
  sql.exec('CREATE INDEX IF NOT EXISTS tool_invocations_match ON tool_invocations(turn_id, tool_name, input_sha256)')
  // One admitted code_run call's stored set. No person key; pruned with the invocations.
  sql.exec(`CREATE TABLE IF NOT EXISTS script_runs (turn_id TEXT NOT NULL, tool_use_id TEXT NOT NULL, data_json TEXT NOT NULL,
    proposals_json TEXT NOT NULL, at_ms INTEGER NOT NULL, PRIMARY KEY (turn_id, tool_use_id))`)
}

/** One admitted script's stored set, as written once. `proposals` as the hub answered them. */
export type StoredScriptRun = { data: unknown; proposals: { tool: string; args: unknown }[] }

/** The stored set of an admitted code_run call, or null when none was written. */
export function readScriptRun(sql: SqlStorage, turnId: string, toolUseId: string): StoredScriptRun | null {
  const row = sql.exec<{ data_json: string; proposals_json: string }>('SELECT data_json, proposals_json FROM script_runs WHERE turn_id = ? AND tool_use_id = ?', turnId, toolUseId).toArray()[0]
  return row ? { data: JSON.parse(row.data_json) as unknown, proposals: JSON.parse(row.proposals_json) as StoredScriptRun['proposals'] } : null
}

/**
 * Keeps an admitted code_run call's set once and answers the set that stands (this one, or an earlier write's: the first
 * write wins). Null when the call isn't an admitted (used) code_run invocation of the turn by the main agent: nothing is
 * kept for a call admission never let propose.
 */
export function keepScriptRun(sql: SqlStorage, turnId: string, toolUseId: string, run: StoredScriptRun, nowMs: number): StoredScriptRun | null {
  sql.exec(
    `INSERT INTO script_runs (turn_id, tool_use_id, data_json, proposals_json, at_ms)
     SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM tool_invocations WHERE turn_id = ? AND tool_use_id = ? AND tool_name = ? AND agent_id IS NULL AND used = 1)
     ON CONFLICT (turn_id, tool_use_id) DO NOTHING`,
    turnId, toolUseId, JSON.stringify(run.data ?? null), JSON.stringify(run.proposals), nowMs, turnId, toolUseId, CODE_RUN_TOOL,
  )
  return readScriptRun(sql, turnId, toolUseId)
}

/**
 * Keeps an audited call that can propose a write (the audit route, after its `tool_calls` row). Only an entry that says
 * who made it and carries the raw input's hash (a runner at protocol v4) is kept: one without them proves nothing about
 * who made the call, so no write is ever admitted on it. A denied call never ran. The same call posted twice is kept once.
 */
export function recordInvocation(sql: SqlStorage, turnId: string, entry: AuditEntry, nowMs: number): boolean {
  if (!proposesWrite(entry.toolName) || entry.decision === 'deny') return false
  if (entry.toolUseId === undefined || entry.inputSha256 === undefined || entry.agentId === undefined) return false
  sql.exec(
    `INSERT INTO tool_invocations (turn_id, tool_use_id, tool_name, agent_id, input_sha256, at_ms) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (turn_id, tool_use_id) DO NOTHING`,
    turnId, entry.toolUseId, entry.toolName, entry.agentId, entry.inputSha256, nowMs,
  )
  return true
}

/** The asking turn as admission reads it (core.ts `TurnRow`'s columns). */
export interface AdmitTurn {
  turn_id: string; run_id: string; chat_id: string; owner_id: string; state: string; fenced: number; person_stop: number; job_id: string | null
}

export type AdmitRefusal = 'turn_not_live' | 'paused' | 'member_removed' | 'no_match'
export type Admitted = { toolUseId: string; turnId: string; runId: string; chatId: string; ownerId: string; jobId: string | null; replay: boolean }

/**
 * N14's `admitAction`, one synchronous step on the object's SQLite. `turn`, `paused` and `removed` are read by the
 * caller in the same step (core.ts).
 */
export function admitAction(
  sql: SqlStorage,
  facts: { turn: AdmitTurn | null; paused: boolean; removed: (memberId: string) => boolean },
  tool: string,
  inputSha256: string,
): Admitted | { refused: AdmitRefusal } {
  const t = facts.turn
  // A turn the person stopped stays live until its runner lets go: a write that comes in meanwhile is no longer wanted.
  if (!t || t.fenced === 1 || t.person_stop === 1 || !(t.state === 'live' || t.state === 'starting')) return { refused: 'turn_not_live' }
  if (facts.paused) return { refused: 'paused' }
  if (facts.removed(t.owner_id)) return { refused: 'member_removed' }
  if (!proposesWrite(tool)) return { refused: 'no_match' }
  const admitted = (toolUseId: string, replay: boolean): Admitted =>
    ({ toolUseId, turnId: t.turn_id, runId: t.run_id, chatId: t.chat_id, ownerId: t.owner_id, jobId: t.job_id, replay })
  const fresh = sql.exec<{ tool_use_id: string }>(
    `UPDATE tool_invocations SET used = 1 WHERE rowid = (
       SELECT rowid FROM tool_invocations WHERE turn_id = ? AND tool_name = ? AND input_sha256 = ? AND agent_id IS NULL AND used = 0
       ORDER BY at_ms, tool_use_id LIMIT 1)
     RETURNING tool_use_id`,
    t.turn_id, tool, inputSha256,
  ).toArray()[0]
  if (fresh) return admitted(fresh.tool_use_id, false)
  const again = sql.exec<{ tool_use_id: string }>(
    `SELECT tool_use_id FROM tool_invocations WHERE turn_id = ? AND tool_name = ? AND input_sha256 = ? AND agent_id IS NULL AND used = 1
     ORDER BY at_ms DESC, tool_use_id DESC LIMIT 1`,
    t.turn_id, tool, inputSha256,
  ).toArray()[0]
  return again ? admitted(again.tool_use_id, true) : { refused: 'no_match' }
}

/**
 * A code_run call the egress ran as a plain read because the brand can't propose (no write operation on, no trusted
 * connection with a write tool): the matching unused invocation by the main agent is marked plain (`used = 2`) in one
 * step, so it can never be admitted later (admission takes only `used = 0`, a replay only `used = 1`) and
 * `turnCalledWrite` counts it as the read it was. True when one was marked.
 */
export function markScriptPlain(sql: SqlStorage, turnId: string, inputSha256: string): boolean {
  return sql.exec(
    `UPDATE tool_invocations SET used = 2 WHERE rowid = (
       SELECT rowid FROM tool_invocations WHERE turn_id = ? AND tool_name = ? AND input_sha256 = ? AND agent_id IS NULL AND used = 0
       ORDER BY at_ms, tool_use_id LIMIT 1)
     RETURNING tool_use_id`,
    turnId, CODE_RUN_TOOL, inputSha256,
  ).toArray().length > 0
}

/** Whether this turn admitted any write proposal (so its end needs the asks' turn-end step). */
export const turnProposed = (sql: SqlStorage, turnId: string): boolean =>
  sql.exec('SELECT 1 FROM tool_invocations WHERE turn_id = ? AND used = 1 LIMIT 1', turnId).toArray().length > 0

/**
 * Whether this turn made any call that can propose a write, admitted or not (a re-run of it could write twice). A
 * code_run counts unless its kept set holds no proposal: its proposals are only ever made from that set, and a set is
 * kept once, so a script that only read can't propose later. Nor does one marked plain (`markScriptPlain`): it ran as a
 * read and can never be admitted. One with no kept set and no mark counts: it may still be running at the hub and keep a
 * set with proposals after a re-run started.
 */
export const turnCalledWrite = (sql: SqlStorage, turnId: string): boolean =>
  sql.exec(
    `SELECT 1 FROM tool_invocations i WHERE i.turn_id = ? AND (i.tool_name <> ? OR (i.used <> 2 AND NOT EXISTS (
       SELECT 1 FROM script_runs s WHERE s.turn_id = i.turn_id AND s.tool_use_id = i.tool_use_id AND s.proposals_json = '[]'))) LIMIT 1`,
    turnId, CODE_RUN_TOOL,
  ).toArray().length > 0

/** Drops invocations older than `INVOCATION_KEEP_MS`, and the scripts' stored sets with them. */
export const pruneInvocations = (sql: SqlStorage, nowMs: number): void => {
  sql.exec('DELETE FROM tool_invocations WHERE at_ms < ?', nowMs - INVOCATION_KEEP_MS)
  sql.exec('DELETE FROM script_runs WHERE at_ms < ?', nowMs - INVOCATION_KEEP_MS)
}

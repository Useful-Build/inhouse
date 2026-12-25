// The fixes of Today's problems (`today_fixes`): the open ones with what their tasks say now, the claim that starts one,
// and the close a set-aside makes. A kind has at most one open fix; the table's unique index decides it, never a read.
import { PROBLEM_KINDS } from '../../shared/contract/today.ts'
import type { FixVerdict, ProblemKey, TodayFix, TodayFixed } from '../../shared/contract/today.ts'
import type { SendTurnInput } from '../../shared/contract/runs.ts'
import type { BrandAgentRpc } from '../do/brand-agent/ports.ts'
import { randomId } from '../db/ids.ts'
import type { At } from '../db/members.ts'
import { all, first, stmt } from '../db/sql.ts'
import type { Stmt } from '../db/sql.ts'
import { fixText } from '../prompt/fix.ts'
import type { PinnedRule } from './rules.ts'
import type { Restock } from './stopped.ts'

/** The BrandAgent's word on which tasks have the agent at work now: turns live in the object, not in D1. */
export type FixTasks = Pick<BrandAgentRpc, 'busyChats'>

/**
 * Why a fix closed: its card was set aside, someone else started a stopped one again, or its counted result (which
 * moves on if its task makes more changes after it closed).
 */
export type FixOutcome = 'set_aside' | 'replaced' | FixVerdict

export interface OpenFix {
  id: string
  kind: string
  item_id: string
  chat_id: string
  started_by: string
  /** When it was started, or last started again by the same person. */
  started_at_ms: number
  /** When its agent answered: its first end since the start was a good one (`settleFix`), and it has proposed no change since. Else null. */
  answered_at_ms: number | null
  /** 1: answered, and a check that began after the answer found the problem again. Its card has its button from then on. */
  again: number
  /** 1: its task was deleted, or the person who started it isn't on the team any more. */
  gone: number
  /**
   * Who a card or a question of its task waits for (an unclear send too: a person says whether it went out), or null when
   * none does. The starter wherever they can answer any of them.
   */
  waits_for: 'starter' | 'admin' | null
  /** 1: an action of its task is on its way out, or done and not yet told to the agent. */
  moving: number
}

// The three facts D1 has about a fix `f`. The read and the write that restarts one both use them, so they can't differ.
const GONE = `NOT EXISTS (SELECT 1 FROM chats c JOIN members m ON m.id = f.started_by WHERE c.id = f.chat_id AND c.deleted_at_ms IS NULL AND m.status = 'active')`
/** Takes the time twice: past its expiry a card or a question can't be answered, swept yet or not. */
const ASKING = `(EXISTS (SELECT 1 FROM outbox_actions a WHERE a.chat_id = f.chat_id AND ((a.state = 'waiting' AND a.expires_at_ms > ?) OR a.state = 'needs_check'))
  OR EXISTS (SELECT 1 FROM questions q WHERE q.chat_id = f.chat_id AND q.state = 'open' AND q.expires_at_ms > ?))`
/**
 * Whether the starter themself can answer one of those: a question asked of them, their own card, and as an Admin an
 * admins' card and any unclear send. Takes the time twice, as `ASKING`.
 */
const ASKING_STARTER = `(EXISTS (SELECT 1 FROM outbox_actions a JOIN members m ON m.id = f.started_by WHERE a.chat_id = f.chat_id
    AND ((a.state = 'waiting' AND a.expires_at_ms > ?) OR a.state = 'needs_check')
    AND CASE WHEN a.approver_kind = 'admins' OR (a.state = 'needs_check' AND m.role = 'admin') THEN m.role = 'admin' ELSE a.approver = f.started_by END)
  OR EXISTS (SELECT 1 FROM questions q WHERE q.chat_id = f.chat_id AND q.asked_of = f.started_by AND q.state = 'open' AND q.expires_at_ms > ?))`
const MOVING = `EXISTS (SELECT 1 FROM outbox_actions a WHERE a.chat_id = f.chat_id
  AND (a.state IN ('approved', 'sending') OR (a.final_at_ms IS NOT NULL AND (a.report IS NULL OR a.report = 'later'))))`

const NOTHING_PROPOSED = 'NOT EXISTS (SELECT 1 FROM outbox_actions a WHERE a.chat_id = f.chat_id)'
/** `foundSince` the answer, of any day's card: the fix holds its kind no more, whatever is asked in its task, until it proposes a change. */
const AGAIN = `(f.answered_at_ms IS NOT NULL AND ${NOTHING_PROPOSED} AND EXISTS (SELECT 1 FROM today_items i WHERE i.key = f.kind AND i.found_claimed_at_ms > f.answered_at_ms))`

export const openFixes = (db: D1Database, nowMs: number): Promise<OpenFix[]> => all<OpenFix>(db, stmt(
  `SELECT f.id, f.kind, f.item_id, f.chat_id, f.started_by, f.started_at_ms, CASE WHEN ${NOTHING_PROPOSED} THEN f.answered_at_ms END AS answered_at_ms, ${AGAIN} AS again, ${GONE} AS gone, CASE WHEN ${ASKING_STARTER} THEN 'starter' WHEN ${ASKING} THEN 'admin' END AS waits_for, ${MOVING} AS moving
   FROM today_fixes f WHERE f.closed_at_ms IS NULL ORDER BY f.started_at_ms, f.id`, nowMs, nowMs, nowMs, nowMs,
))

/**
 * A fix started less than this ago counts as at work: its task's turn goes out just after the claim, and until it does
 * nothing else tells it from a stopped one, which a second person could take over.
 */
export const STARTING_MS = 15_000

/**
 * What a fix is doing now. Something a person has to answer comes first: the agent may work on beside it. An answer stands
 * even once its task is gone, and at once: its turn is over, so the fix isn't starting any more. Once its problem was found
 * again it's only an answer, whatever the person goes on to ask there.
 */
export function fixState(f: Pick<OpenFix, 'gone' | 'waits_for' | 'moving' | 'started_at_ms' | 'answered_at_ms' | 'again'>, busy: boolean, nowMs: number): TodayFix['state'] {
  if (f.again === 1) return 'answered'
  if (f.gone === 0) {
    if (f.waits_for !== null) return 'waiting'
    if (busy || f.moving === 1) return 'working'
  }
  if (f.answered_at_ms !== null) return 'answered'
  return f.gone === 0 && nowMs - f.started_at_ms < STARTING_MS ? 'working' : 'stopped'
}

/**
 * The one rule for "found again": a check that was claimed after `sinceMs` (a fix's close, or its agent's answer) found
 * the kind. The claim is before the check's first read, so everything it saw is from after. By its end instead, a check
 * that read the store before the fix and was saved after would bring a fixed problem back.
 */
export const foundSince = (item: { found_claimed_at_ms: number | null }, sinceMs: number): boolean => item.found_claimed_at_ms !== null && item.found_claimed_at_ms > sinceMs

/** The tasks of these fixes that have the agent at work. Throws at once with a fix and nobody to ask: a store built without `tasks`. */
export function busyOf(fixes: readonly OpenFix[], tasks: FixTasks | undefined): Promise<string[]> {
  if (fixes.length === 0) return Promise.resolve([])
  if (tasks === undefined) throw new Error('today: an open fix, and no BrandAgent to say what its task is doing')
  return tasks.busyChats(fixes.map(f => f.chat_id))
}

const instant = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })

/** An open fix with what it's doing now (`fixState`). */
export interface FixNow extends OpenFix { state: TodayFix['state'] }

/** A fix as this viewer sees it: the task's id only on their own. */
export const viewFix = (f: FixNow, viewerId: string | null, result?: TodayFix['result'] | null): TodayFix => {
  const { state } = f
  return {
    state,
    ...(state === 'waiting' && f.waits_for !== null ? { waitingFor: f.waits_for } : {}),
    by: f.started_by,
    startedAt: instant(f.started_at_ms),
    taskId: f.started_by === viewerId && f.gone === 0 ? f.chat_id : null,
    ...(result ? { result: { verdict: result.verdict, line: result.line } } : {}),
  }
}

/** How long Today shows a closed fix's result: past the next morning's check for one that closed in the evening. */
export const FIXED_SHOWN_MS = 86_400_000

/**
 * The fixes closed by their counted result in the last day, as this viewer sees them. A kind this build has no words for
 * is left out. `cardOf`: the card listed for a kind now, unless a fix is open on it; a closed fix covers it until its
 * problem is found again, whichever day's card the fix was started from.
 */
export async function closedFixes(db: D1Database, viewerId: string | null, nowMs: number, cardOf: (kind: string) => { id: string; found_claimed_at_ms: number | null } | undefined): Promise<TodayFixed[]> {
  const rows = await all<{ kind: string; chat_id: string; started_by: string; closed_at_ms: number; outcome: FixVerdict; line: string; gone: number }>(db, stmt(
    `SELECT f.kind, f.chat_id, f.started_by, f.closed_at_ms, f.outcome, f.line, ${GONE} AS gone
     FROM today_fixes f WHERE f.closed_at_ms > ? AND f.line IS NOT NULL ORDER BY f.closed_at_ms DESC, f.id`, nowMs - FIXED_SHOWN_MS))
  return rows.filter(f => Object.hasOwn(PROBLEM_KINDS, f.kind)).map(f => {
    const card = cardOf(f.kind)
    return {
      kind: f.kind, name: PROBLEM_KINDS[f.kind as ProblemKey].name, cardId: card === undefined || foundSince(card, f.closed_at_ms) ? null : card.id,
      result: { verdict: f.outcome, line: f.line }, by: f.started_by, closedAt: instant(f.closed_at_ms), taskId: f.started_by === viewerId && f.gone === 0 ? f.chat_id : null,
    }
  })
}

/** The kind a stored item names, or null when this build has no rule for it (or there's no such item). */
export async function kindOfItem(db: D1Database, itemId: string): Promise<ProblemKey | null> {
  const row = await first<{ key: string }>(db, stmt('SELECT key FROM today_items WHERE id = ?', itemId))
  return row !== null && Object.hasOwn(PROBLEM_KINDS, row.key) ? row.key as ProblemKey : null
}

/** A stopped fix as it was read, where D1 still says so: not started again since, and nothing asking or on its way (or it only answered, and its problem was found again). */
export const stillStopped = (f: Pick<OpenFix, 'id' | 'started_at_ms'>, nowMs: number) => ({
  sql: `f.id = ? AND f.closed_at_ms IS NULL AND f.started_at_ms = ? AND (${GONE} OR ${AGAIN} OR NOT (${ASKING} OR ${MOVING}))`,
  params: [f.id, f.started_at_ms, nowMs, nowMs],
})

/** The starter's own stopped fix, started again in its task: one of two clicks moves the time, it's at work from then, and how the last start ended is forgotten. */
export function restartStmt(f: OpenFix, nowMs: number): Stmt {
  const stopped = stillStopped(f, nowMs)
  return stmt(`UPDATE today_fixes AS f SET started_at_ms = ?, answered_at_ms = NULL, stopped_at_ms = NULL WHERE ${stopped.sql}`, nowMs, ...stopped.params)
}

/**
 * The claim, for one batch: closes the stopped or answered fix it replaces, takes the kind and makes the person's task. The insert
 * does nothing while the kind is held (by someone else's claim, or by a fix that was stopped and no longer is), and the
 * task is made only where the claim took.
 */
export function claimStmts(f: { kind: ProblemKey; itemId: string; replaces: OpenFix | undefined }, at: At, also: WithClaim): Stmt[] {
  const id = randomId('fx_')
  const chatId = randomId('c_')
  const stopped = f.replaces === undefined ? undefined : stillStopped(f.replaces, at.nowMs)
  return [
    ...(stopped === undefined ? [] : [stmt(`UPDATE today_fixes AS f SET closed_at_ms = ?, outcome = ? WHERE ${stopped.sql}`, at.nowMs, 'replaced' satisfies FixOutcome, ...stopped.params)]),
    stmt(
      `INSERT INTO today_fixes (id, kind, item_id, chat_id, started_by, started_at_ms, records_json)
       VALUES (?, ?, ?, ?, ?, ?, (SELECT json_group_array(json_extract(r.value, '$.n')) FROM today_items i, json_each(i.item_json, '$.sources') r WHERE i.id = ?)) ON CONFLICT DO NOTHING`,
      id, f.kind, f.itemId, chatId, at.actorId, at.nowMs, f.itemId),
    stmt(
      `INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms, opened_at_ms, req_id)
       SELECT ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM today_fixes WHERE id = ?)`,
      chatId, at.actorId, `Fix: ${PROBLEM_KINDS[f.kind].name}`, at.nowMs, at.nowMs, at.nowMs, at.requestId, id),
    ...also({ id, kind: f.kind, chatId, atMs: at.nowMs }),
  ]
}

/** A start of a fix: which one, its task, and when. The time tells one start from the next. */
export interface FixStart { id: string; kind: ProblemKey; chatId: string; atMs: number }
export const turnKeyOf = (f: Pick<FixStart, 'id' | 'atMs'>) => `${f.id}.${f.atMs}`
/** What a caller writes in the claim's own batch. Each statement has to hold only where the claim took (`startStands`). */
export type WithClaim = (f: FixStart) => Stmt[]
/** Whether this start is still the one its fix is on: not replaced, set aside, or started again since. */
export const startStands = (f: Pick<FixStart, 'id' | 'atMs'>, startedBy: string) =>
  ({ sql: 'SELECT 1 FROM today_fixes WHERE id = ? AND started_at_ms = ? AND started_by = ? AND closed_at_ms IS NULL', params: [f.id, f.atMs, startedBy] })

/** The first message of a fix, wherever it was started from. */
export const fixTurn = (f: { kind: ProblemKey; turnKey: string; stopped: boolean; rules: readonly PinnedRule[]; restocks: readonly Restock[] }, model: string): SendTurnInput => ({ clientTurnKey: f.turnKey, text: fixText(f.kind, f), model, priority: 'next', attachments: [] })

/** A set-aside closes the open fix of the item's kind, only where that set-aside was written (its stamp). */
export const closeForAside = (itemId: string, stamp: string, nowMs: number): Stmt => stmt(
  `UPDATE today_fixes SET closed_at_ms = ?, outcome = ? WHERE closed_at_ms IS NULL AND kind = (SELECT key FROM today_items WHERE id = ?)
     AND EXISTS (SELECT 1 FROM today_aside WHERE item_id = ? AND req_id = ?)`,
  nowMs, 'set_aside' satisfies FixOutcome, itemId, itemId, stamp)

/** The tasks of the fixes `closeForAside` closed just before in this batch. */
export const closedByAside = (itemId: string, stamp: string, nowMs: number) => ({
  sql: `SELECT chat_id FROM today_fixes WHERE outcome = ? AND closed_at_ms = ? AND kind = (SELECT key FROM today_items WHERE id = ?)
     AND EXISTS (SELECT 1 FROM today_aside WHERE item_id = ? AND req_id = ?)`,
  params: ['set_aside' satisfies FixOutcome, nowMs, itemId, itemId, stamp],
})

/** Which of these tasks were started to fix a problem (`isFixTask`), in one read. */
export async function fixChatsOf(db: D1Database, chatIds: readonly string[]): Promise<Set<string>> {
  if (chatIds.length === 0) return new Set()
  const rows = await all<{ chat_id: string }>(db, stmt('SELECT chat_id FROM today_fixes WHERE chat_id IN (SELECT value FROM json_each(?))', JSON.stringify([...new Set(chatIds)])))
  return new Set(rows.map(r => r.chat_id))
}

/**
 * The cards whose set-aside closed a fix in the last day or so, one per kind, newest first: the stored item, and when the
 * fix closed. The fix may have been all that kept its card on Today, so the card can't be found any other way. The
 * set-aside and the close share their time, and an Undo moves only the record's.
 */
export const asideCards = async (db: D1Database, nowMs: number): Promise<{ id: string; kind: string; closed_at_ms: number }[]> => {
  const rows = await all<{ id: string; kind: string; closed_at_ms: number }>(db, stmt(
    `SELECT i.id, f.kind, f.closed_at_ms FROM today_fixes f JOIN today_items i ON i.key = f.kind JOIN today_aside a ON a.item_id = i.id AND a.at_ms >= f.closed_at_ms
     WHERE f.outcome = ? AND f.closed_at_ms > ? ORDER BY f.closed_at_ms DESC, a.at_ms DESC, i.id`, 'set_aside' satisfies FixOutcome, nowMs - ASIDE_READ_MS))
  return rows.filter((r, n) => rows.findIndex(x => x.kind === r.kind) === n)
}
/** Longer than any local day, a clock change included: the caller keeps the ones of its own day. */
const ASIDE_READ_MS = 26 * 3_600_000

/** Whether a task was started to fix a problem, its fix open or closed: every write in it waits for a card. */
export const isFixTask = async (db: D1Database, chatId: string): Promise<boolean> =>
  (await first<{ one: number }>(db, stmt('SELECT 1 AS one FROM today_fixes WHERE chat_id = ?', chatId))) !== null

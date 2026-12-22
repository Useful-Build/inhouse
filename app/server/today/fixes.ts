// The fixes of Today's problems (`today_fixes`): the open ones with what their tasks say now, the claim that starts one,
// and the close a set-aside makes. A kind has at most one open fix; the table's unique index decides it, never a read.
import { PROBLEM_KINDS } from '../../shared/contract/today.ts'
import type { ProblemKey, TodayFix } from '../../shared/contract/today.ts'
import type { BrandAgentRpc } from '../do/brand-agent/ports.ts'
import { randomId } from '../db/ids.ts'
import type { At } from '../db/members.ts'
import { all, first, stmt } from '../db/sql.ts'
import type { Stmt } from '../db/sql.ts'

/** The BrandAgent's word on which tasks have the agent at work now: turns live in the object, not in D1. */
export type FixTasks = Pick<BrandAgentRpc, 'busyChats'>

/** Why a fix closed: its card was set aside, or a stopped one was started again (by anyone). */
export type FixOutcome = 'set_aside' | 'replaced'

export interface OpenFix {
  id: string
  kind: string
  item_id: string
  chat_id: string
  started_by: string
  started_at_ms: number
  /** 1: its task was deleted, or the person who started it isn't on the team any more. */
  gone: number
  /** 1: a card or a question of its task waits for a person (an unclear send too: a person says whether it went out). */
  asking: number
  /** 1: an action of its task is on its way out, or done and not yet told to the agent. */
  moving: number
}

export const openFixes = (db: D1Database): Promise<OpenFix[]> => all<OpenFix>(db, stmt(
  `SELECT f.id, f.kind, f.item_id, f.chat_id, f.started_by, f.started_at_ms,
     NOT EXISTS (SELECT 1 FROM chats c JOIN members m ON m.id = f.started_by WHERE c.id = f.chat_id AND c.deleted_at_ms IS NULL AND m.status = 'active') AS gone,
     (EXISTS (SELECT 1 FROM outbox_actions a WHERE a.chat_id = f.chat_id AND a.state IN ('waiting', 'needs_check'))
       OR EXISTS (SELECT 1 FROM questions q WHERE q.chat_id = f.chat_id AND q.state = 'open')) AS asking,
     EXISTS (SELECT 1 FROM outbox_actions a WHERE a.chat_id = f.chat_id
       AND (a.state IN ('approved', 'sending') OR (a.final_at_ms IS NOT NULL AND (a.report IS NULL OR a.report = 'later')))) AS moving
   FROM today_fixes f WHERE f.closed_at_ms IS NULL ORDER BY f.started_at_ms, f.id`,
))

/**
 * A fix younger than this counts as at work: its task's first turn goes out just after the claim, and until it does
 * nothing else tells it from a stopped one, which a second person could take over.
 */
export const STARTING_MS = 15_000

/** What a fix is doing now. Something a person has to answer comes first: the agent may work on beside it. */
export function fixState(f: Pick<OpenFix, 'gone' | 'asking' | 'moving' | 'started_at_ms'>, busy: boolean, nowMs: number): TodayFix['state'] {
  if (f.gone === 1) return 'stopped'
  if (f.asking === 1) return 'waiting'
  return busy || f.moving === 1 || nowMs - f.started_at_ms < STARTING_MS ? 'working' : 'stopped'
}

/** The fixes as this viewer sees them, by fix id: the task's id only on their own. */
export async function viewFixes(fixes: readonly OpenFix[], tasks: FixTasks | undefined, viewerId: string | null, nowMs: number): Promise<Map<string, TodayFix>> {
  if (fixes.length === 0) return new Map()
  if (tasks === undefined) throw new Error('today: an open fix, and no BrandAgent to say what its task is doing')
  const busy = new Set(await tasks.busyChats(fixes.map(f => f.chat_id)))
  return new Map(fixes.map(f => [f.id, {
    state: fixState(f, busy.has(f.chat_id), nowMs),
    by: f.started_by,
    startedAt: { iso: new Date(f.started_at_ms).toISOString(), ms: f.started_at_ms },
    taskId: f.started_by === viewerId && f.gone === 0 ? f.chat_id : null,
  }]))
}

/** The kind a stored item names, or null when this build has no rule for it (or there's no such item). */
export async function kindOfItem(db: D1Database, itemId: string): Promise<ProblemKey | null> {
  const row = await first<{ key: string }>(db, stmt('SELECT key FROM today_items WHERE id = ?', itemId))
  return row !== null && Object.hasOwn(PROBLEM_KINDS, row.key) ? row.key as ProblemKey : null
}

/**
 * The claim, for one batch: closes the stopped fix it replaces, takes the kind and makes the person's task. The insert
 * does nothing when someone else holds the kind by then, and the task is made only where the claim took.
 */
export function claimStmts(f: { kind: ProblemKey; itemId: string; replaces: OpenFix | undefined }, at: At): Stmt[] {
  const id = randomId('fx_')
  const chatId = randomId('c_')
  return [
    ...(f.replaces === undefined ? [] : [stmt(
      'UPDATE today_fixes SET closed_at_ms = ?, outcome = ? WHERE id = ? AND closed_at_ms IS NULL', at.nowMs, 'replaced' satisfies FixOutcome, f.replaces.id)]),
    stmt(
      'INSERT INTO today_fixes (id, kind, item_id, chat_id, started_by, started_at_ms) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING',
      id, f.kind, f.itemId, chatId, at.actorId, at.nowMs),
    stmt(
      `INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms, opened_at_ms, req_id)
       SELECT ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM today_fixes WHERE id = ?)`,
      chatId, at.actorId, `Fix: ${PROBLEM_KINDS[f.kind].name}`, at.nowMs, at.nowMs, at.nowMs, at.requestId, id),
  ]
}

/** A set-aside closes the open fix of the item's kind, only where that set-aside was written (its stamp). */
export const closeForAside = (itemId: string, stamp: string, nowMs: number): Stmt => stmt(
  `UPDATE today_fixes SET closed_at_ms = ?, outcome = ? WHERE closed_at_ms IS NULL AND kind = (SELECT key FROM today_items WHERE id = ?)
     AND EXISTS (SELECT 1 FROM today_aside WHERE item_id = ? AND req_id = ?)`,
  nowMs, 'set_aside' satisfies FixOutcome, itemId, itemId, stamp)

/** Whether a task was started to fix a problem, its fix open or closed: every write in it waits for a card. */
export const isFixTask = async (db: D1Database, chatId: string): Promise<boolean> =>
  (await first<{ one: number }>(db, stmt('SELECT 1 AS one FROM today_fixes WHERE chat_id = ?', chatId))) !== null

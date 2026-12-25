// The store check's per-tool read budget on the egress's `hub` route. The check reads every tool the brand connected in
// one turn, so one slow or chatty connection could spend the turn's time and leave the others unread. Each connection
// by address gets at most `CHECK_TOOL_CALLS_MAX` allowed calls, within `CHECK_TOOL_WINDOW_MS` of its first, per check
// turn; a call past either is refused before the hub is asked, in words that tell the model to move on and name that
// tool's areas as gaps. The brand's own tools (Shopify, code_run) aren't budgeted: the store is the check's main read and
// pages by design.
//
// Counted from `tool_calls` (the turn's own allowed calls, written by the runner's hook before each call reaches here:
// a system member's turn never sends its audit entries in the background, do/brand-agent/core-start.ts `auditLate`),
// so every egress isolate sees the same count. A connection's hub tools are named `<slug>_<tool>`, so its calls are the
// rows under that prefix; a store tool whose name happens to start with the same word counts against it too, which can
// only end that connection's reads early, never let one run longer. Other turns (a person's chat, a team routine) pay one
// comparison and no read.
import { SYSTEM_MEMBER_ID } from '../db/ids.ts'
import type { RunGrant } from '../do/brand-agent/tokens.ts'
import { MORNING_CHECK_ROUTINE } from '../today/store.ts'

/** The most allowed calls one connection gets in one store check turn. */
export const CHECK_TOOL_CALLS_MAX = 30
/** How long after its first allowed call a connection may still be read in one store check turn. */
export const CHECK_TOOL_WINDOW_MS = 4 * 60_000

export type BudgetVerdict = { ok: true } | { ok: false; why: 'calls' | 'time' }
/** Whether this call to connection `accountId` (`mcp:<slug>`) is within the run's budget, at `nowMs`. */
export type ReadBudget = (grant: RunGrant, accountId: string, nowMs: number) => Promise<BudgetVerdict>

const SLUG = /^mcp:([a-z][a-z0-9]{1,23})$/

/** The budget over the brand's D1: only a store check's turn (a routine run owned by the system member) is counted. */
export function storeCheckBudget(db: D1Database): ReadBudget {
  return async (grant, accountId, nowMs) => {
    if (grant.memberId !== SYSTEM_MEMBER_ID) return { ok: true }
    const slug = SLUG.exec(accountId)?.[1]
    if (slug === undefined) throw new Error('read budget: not a connection account id')
    // `_` is a LIKE wildcard: the prefix's own underscores are escaped.
    const prefix = `mcp\\_\\_apps\\_\\_${slug}\\_%`
    const row = await db.prepare(
      `SELECT (SELECT COUNT(*) FROM tool_calls WHERE turn_id = ?1 AND hook = 'PreToolUse' AND decision = 'allow' AND tool LIKE ?2 ESCAPE '\\') AS calls,
              (SELECT MIN(at_ms) FROM tool_calls WHERE turn_id = ?1 AND hook = 'PreToolUse' AND decision = 'allow' AND tool LIKE ?2 ESCAPE '\\') AS first_ms
        FROM routine_slots WHERE turn_id = ?1 AND routine_id = ?3`,
    ).bind(grant.turnId, prefix, MORNING_CHECK_ROUTINE).first<{ calls: number; first_ms: number | null }>()
    if (row === null) return { ok: true }
    // The hook wrote this call's own row before the call reached here, so it is counted.
    if (row.calls > CHECK_TOOL_CALLS_MAX) return { ok: false, why: 'calls' }
    if (row.first_ms !== null && nowMs - row.first_ms > CHECK_TOOL_WINDOW_MS) return { ok: false, why: 'time' }
    return { ok: true }
  }
}

/** What the model reads for a refused call: our fixed words, naming the connection as the hub's other texts do. */
export function budgetText(why: 'calls' | 'time', app: string): string {
  const spent = why === 'calls' ? `${CHECK_TOOL_CALLS_MAX} reads` : `${CHECK_TOOL_WINDOW_MS / 60_000} minutes of reading`
  return `read_budget: this check has read ${app} as much as one check may (${spent}), so this call didn't run and nothing outside Inhouse was changed. Don't read ${app} again in this check: carry on with the other tools, and name ${app}'s areas you couldn't read in full as gaps.`
}

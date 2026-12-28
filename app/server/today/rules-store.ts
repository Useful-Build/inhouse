// The `checkRules` store slot: the team's rules for the store check (routes 191 to 193), and the open ones a new slot
// pins (check.ts). Every method takes data and returns data (the store contract in server/routes.ts).
import type { AddCheckRule, AddedCheckRule, CheckRule } from '../../shared/contract/check-rules.ts'
import { KIND_KEYS } from '../../shared/contract/today-kinds.ts'
import type { ProblemKey } from '../../shared/contract/today-kinds.ts'
import { CHECK_RULES_MAX } from '../../shared/contract/today-reasons.ts'
import { recordActivity } from '../activity/store.ts'
import { auditInsert } from '../db/audit.ts'
import type { AuditHook } from '../db/audit.ts'
import { randomId, writeStamp } from '../db/ids.ts'
import type { At } from '../db/members.ts'
import { all, first, storage, stmt } from '../db/sql.ts'
import type { Stmt } from '../db/sql.ts'
import type { PinnedRule } from './rules.ts'

interface RuleRow { id: string; kind: string; words: string; skus_json: string | null; made_by: string; made_at_ms: number }

const isKind = (k: string): k is ProblemKey => (KIND_KEYS as readonly string[]).includes(k)
/** The open rules, newest first. One of a kind a newer build added is left out: this build can't say or use it. */
const openRows = async (db: D1Database): Promise<(RuleRow & { kind: ProblemKey; skus: string[] })[]> =>
  (await all<RuleRow>(db, stmt('SELECT id, kind, words, skus_json, made_by, made_at_ms FROM check_rules WHERE removed_at_ms IS NULL ORDER BY made_at_ms DESC, rowid DESC')))
    .flatMap(r => (isKind(r.kind) ? [{ ...r, kind: r.kind, skus: r.skus_json === null ? [] : JSON.parse(r.skus_json) as string[] }] : []))

const served = (r: Awaited<ReturnType<typeof openRows>>[number]): CheckRule =>
  ({ id: r.id, kind: r.kind, words: r.words, skus: r.skus, by: r.made_by, at: { iso: new Date(r.made_at_ms).toISOString(), ms: r.made_at_ms } })

/** The open rules as a slot pins them, oldest first, so a rule keeps its number while the ones before it stay. */
export const openRules = async (db: D1Database): Promise<PinnedRule[]> =>
  (await openRows(db)).reverse().map(({ id, kind, words, skus }) => ({ id, kind, words, skus }))

interface Writer { db: D1Database; hook: AuditHook }
/** The change with its audit and Activity lines, each written only when the change touched the row. */
const changeBatch = ({ db, hook }: Writer, change: Stmt, id: string, kind: ProblemKey, did: 'added' | 'removed', stamp: string, at: At): D1PreparedStatement[] => {
  const prep = (s: Stmt): D1PreparedStatement => db.prepare(s.sql).bind(...s.params)
  return [
    prep(change),
    prep(hook(auditInsert(
      { atMs: at.nowMs, actorId: at.actorId, args: did === 'added' ? { action: 'today.rule_added', ruleId: id, kind } : { action: 'today.rule_removed', ruleId: id, kind }, target: null, requestId: at.requestId },
      { table: 'check_rules', where: 'id = ?', params: [id], stamp },
    ))),
    recordActivity(
      db, { template: `check_rule_${did}`, fields: {}, actorId: at.actorId, atMs: at.nowMs }, { source: 'check-rule', key: `${id}|${did}` },
      { sql: 'EXISTS (SELECT 1 FROM check_rules WHERE id = ? AND req_id = ?)', params: [id, stamp] },
    ),
  ]
}

/** How long before a dismissal its rule may have been saved: one press makes both, a slow connection apart. */
const SAME_PRESS_MS = 10 * 60_000
const WROTE_ASIDE = 'EXISTS (SELECT 1 FROM today_aside WHERE item_id = ? AND req_id = ?)'

/**
 * Ties a rule to the dismissal it was saved with, in that dismissal's own batch: both rows carry the one write's stamp, so
 * an Undo finds the rule from the card alone, in any browser and after a reload. A later write to either row unties them.
 * Only a rule this person just made, tied to no other card, can be tied: an Undo never takes one that was already there.
 */
export const tieToAside = (ruleId: string, itemId: string, stamp: string, at: At): Stmt => stmt(
  `UPDATE check_rules SET req_id = ? WHERE id = ? AND removed_at_ms IS NULL AND made_by = ? AND made_at_ms >= ? AND ${WROTE_ASIDE}
    AND NOT EXISTS (SELECT 1 FROM today_aside a WHERE a.req_id = check_rules.req_id)`,
  stamp, ruleId, at.actorId, at.nowMs - SAME_PRESS_MS, itemId, stamp,
)

/** For an Undo's batch: removes the rule tied to the card's record at `rev`, only if that Undo (`stamp`) goes through. */
export async function untieWithAside(w: Writer, itemId: string, rev: number, stamp: string, at: At): Promise<D1PreparedStatement[]> {
  const rule = await first<{ id: string; kind: string }>(w.db, stmt(
    'SELECT r.id, r.kind FROM today_aside a JOIN check_rules r ON r.req_id = a.req_id WHERE a.item_id = ? AND a.rev = ? AND r.removed_at_ms IS NULL', itemId, rev,
  ))
  // A kind only a newer build knows is no rule of this one's checks, and its audit line can't be written here.
  if (rule === null || !isKind(rule.kind)) return []
  return changeBatch(w, stmt(
    `UPDATE check_rules SET removed_by = ?, removed_at_ms = ?, req_id = ? WHERE id = ? AND removed_at_ms IS NULL AND ${WROTE_ASIDE}`,
    at.actorId, at.nowMs, stamp, rule.id, itemId, stamp,
  ), rule.id, rule.kind, 'removed', stamp, at)
}

export function checkRuleStore({ db, hook = s => s }: { db: D1Database; hook?: AuditHook }) {
  const write = (...change: [Stmt, string, ProblemKey, 'added' | 'removed', string, At]): Promise<D1Result[]> => storage('D1', () => db.batch(changeBatch({ db, hook }, ...change)))

  return {
    /** Route 191. */
    list: async (): Promise<CheckRule[]> => (await openRows(db)).map(served),

    /** Route 192: the rule, new or the same one already open. `full`: `CHECK_RULES_MAX` are open. */
    async add(rule: AddCheckRule, at: At): Promise<{ ok: AddedCheckRule } | { refused: 'full' }> {
      const id = randomId('cr_')
      const stamp = writeStamp(at.requestId)
      const skus = [...rule.skus].sort()
      const [made] = await write(stmt(
        `INSERT INTO check_rules (id, kind, words, skus_json, made_by, made_at_ms, req_id) SELECT ?, ?, ?, ?, ?, ?, ?
          WHERE (SELECT COUNT(*) FROM check_rules WHERE removed_at_ms IS NULL) < ? ON CONFLICT DO NOTHING`,
        id, rule.kind, rule.words, skus.length === 0 ? null : JSON.stringify(skus), at.actorId, at.nowMs, stamp, CHECK_RULES_MAX,
      ), id, rule.kind, 'added', stamp, at)
      const open = (await openRows(db)).find(r => r.kind === rule.kind && r.words === rule.words && JSON.stringify(r.skus) === JSON.stringify(skus))
      return open === undefined ? { refused: 'full' } : { ok: { rule: served(open), added: made.meta.changes > 0 } }
    },

    /** Route 193: the rule stops at the next check. One already removed stays so. */
    async remove(id: string, at: At): Promise<{ ok: true } | { refused: 'not_found' }> {
      const row = await first<{ kind: string }>(db, stmt('SELECT kind FROM check_rules WHERE id = ?', id))
      if (row === null || !isKind(row.kind)) return { refused: 'not_found' }
      const stamp = writeStamp(at.requestId)
      await write(stmt('UPDATE check_rules SET removed_by = ?, removed_at_ms = ?, req_id = ? WHERE id = ? AND removed_at_ms IS NULL', at.actorId, at.nowMs, stamp, id), id, row.kind, 'removed', stamp, at)
      return { ok: true }
    },
  }
}
export type CheckRuleStore = ReturnType<typeof checkRuleStore>

// Reading the audit log (routes 19 and 20): keyset pages newest first, each line with its actor's
// current name ("Former member" once pseudonymised) and the current names of the members its arguments name. The text
// of a line (`what`, `detail`) is app/shared/audit-text.ts's, composed by the handler from what this returns.
import { parseStoredAuditArgs } from '../../shared/contract/audit.ts'
import type { StoredAuditArgs } from '../../shared/contract/audit.ts'
import { MemberIdSchema } from '../../shared/contract/members.ts'
import { FORMER_MEMBER } from './members.ts'
import { all, stmt } from './sql.ts'

/** One stored line, its arguments parsed back. */
export interface StoredLine {
  id: number
  atMs: number
  actorId: string
  who: string
  args: StoredAuditArgs
}

interface LineRow {
  id: number
  at_ms: number
  actor_id: string
  action: string
  args_json: string
  actor_name: string | null
}

/**
 * The member ids a line's arguments name (a member, an earlier identity, an approver's value), so the page names each
 * one wherever its line falls: every member id shared/audit-text.ts `auditText` reads (audit-read.test.ts keeps the two
 * together). A bell notice's recipient and a restore's approver too (they read as "Former member" on the
 * JSON page when no other line on it named them, while the CSV's longer page named them).
 */
export function memberIdsIn(args: StoredAuditArgs): string[] {
  const ids: string[] = []
  const member = (v: unknown) => { if (typeof v === 'string' && MemberIdSchema.safeParse(v).success) ids.push(v) }
  if ('memberId' in args) ids.push(args.memberId)
  if ('replaces' in args && args.replaces) ids.push(args.replaces)
  if (args.action === 'setting.changed') member(args.value)
  if (args.action === 'notify.send' && args.kind === 'bell') member(args.target)
  if (args.action === 'restore.confirmed') member(args.approvedBy)
  return ids
}

export function auditReader({ db }: { db: D1Database }) {
  return {
    /**
     * Lines with `id < beforeId` (all when null), newest first, at most `limit`; `names` holds the current name of every
     * member the lines' arguments name, `routines` the current name of every routine they name, and `unreviewed` the asked
     * actions whose stored card doesn't say Inhouse reviewed the tool (outbox/card.ts `StoredCard`). An action whose row is
     * gone is in neither state: nothing says which it was. `lastId` is the page's last id when more lines follow, else null.
     */
    async page(page: { limit: number; beforeId: number | null }): Promise<{ lines: StoredLine[]; names: Record<string, string>; routines: Record<string, string>; unreviewed: Set<string>; lastId: number | null }> {
      const rows = await all<LineRow>(db, stmt(
        `SELECT a.id, a.at_ms, a.actor_id, a.action, a.args_json, m.name AS actor_name
         FROM audit_log a JOIN members m ON m.id = a.actor_id
         WHERE a.id < ? ORDER BY a.id DESC LIMIT ?`,
        page.beforeId ?? Number.MAX_SAFE_INTEGER, page.limit + 1,
      ))
      const more = rows.length > page.limit
      // Parsed by shape only (a key may have left the registry since). A line no shape reads (a kind since removed,
      // or arguments that don't fit) is logged by id and kind, never its arguments, and kept as unreadable:
      // one such line must not take the page, the pages past it or the CSV down.
      const lines = rows.slice(0, page.limit).map(r => {
        const { args, unreadable } = parseStoredAuditArgs(r.action, r.args_json)
        if (unreadable) console.error({ event: 'audit_line_unreadable', id: r.id, action: args.action === 'unreadable' ? args.storedAction : r.action })
        return { id: r.id, atMs: r.at_ms, actorId: r.actor_id, who: r.actor_name ?? FORMER_MEMBER, args }
      })
      const ids = [...new Set(lines.flatMap(l => memberIdsIn(l.args)))]
      const names: Record<string, string> = {}
      // D1 binds at most 100 parameters per statement: look the names up in chunks.
      for (let i = 0; i < ids.length; i += 90) {
        const chunk = ids.slice(i, i + 90)
        const found = await all<{ id: string; name: string | null }>(db, stmt(`SELECT id, name FROM members WHERE id IN (${chunk.map(() => '?').join(', ')})`, ...chunk))
        for (const m of found) names[m.id] = m.name ?? FORMER_MEMBER
      }
      // The routines the lines name, by their current name (one whose row is gone has none, and its line says so).
      const routineIds = [...new Set(lines.flatMap(l => ('routineId' in l.args && typeof l.args.routineId === 'string' ? [l.args.routineId] : [])))]
      const routines: Record<string, string> = {}
      for (let i = 0; i < routineIds.length; i += 90) {
        const chunk = routineIds.slice(i, i + 90)
        const found = await all<{ id: string; name: string }>(db, stmt(`SELECT id, name FROM routines WHERE id IN (${chunk.map(() => '?').join(', ')})`, ...chunk))
        for (const r of found) routines[r.id] = r.name
      }
      const asked = [...new Set(lines.flatMap(l => (l.args.action === 'action.requested' && l.args.guardrail === 'unreviewed' ? [l.args.actionId] : [])))]
      const unreviewed = new Set<string>()
      for (let i = 0; i < asked.length; i += 90) {
        const chunk = asked.slice(i, i + 90)
        const found = await all<{ id: string }>(db, stmt(`SELECT id FROM outbox_actions WHERE id IN (${chunk.map(() => '?').join(', ')}) AND json_extract(card_json, '$.reviewed') IS NULL`, ...chunk))
        for (const a of found) unreviewed.add(a.id)
      }
      return { lines, names, routines, unreviewed, lastId: more ? lines[lines.length - 1].id : null }
    },
  }
}

export type AuditReader = ReturnType<typeof auditReader>

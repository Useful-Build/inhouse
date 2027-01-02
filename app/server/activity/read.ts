// Reading Activity (route 59): keyset pages newest first over `activity_lines`, with the names of the members the
// lines name (only members who still have one: a pseudonymised member has none, so they render as a former member), and
// the kinds of the Today cards the lines name by id (a card row gone renders as "an item").
import { all, stmt } from '../db/sql.ts'
import type { LineRow } from './render.ts'
import { ACTIVITY_TEMPLATES, isActivityTemplate } from './templates.ts'
import { CREATOR_PERSONAL } from '../routines/run-access.ts'

/**
 * A line as read, with the run its trace is (`trace_run`), looked up by the trace as route 33 does (`routineRunOf`: a
 * slot naming that run or turn in the routine principal's chat), else null. By the trace, not the line's key: a lost
 * run's line is keyed `<slot_key>|lost`. As JSON: its routine, chat, creator and what `mayReadRunChat` reads, so the line
 * opens the run's report for a viewer who may read it.
 */
export type ReadLine = LineRow & { trace_run: string | null; source_key: string; routine_name: string | null; refused_reason: string | null }

export interface ActivityPageResult {
  rows: ReadLine[]
  /** Current names by member id; a member without a name (pseudonymised) or without a row is absent. */
  names: Map<string, string>
  /** Card key (kind) by Today item id; an item whose row is gone is absent. */
  items: Map<string, string>
  /** The page's last key when more lines follow, else null. */
  last: { atMs: number; n: number } | null
}

export function activityReader({ db }: { db: D1Database }) {
  return {
    /** Lines older than `before` (all when null), newest first, at most `limit`. */
    async page(page: { limit: number; before: { atMs: number; n: number } | null }): Promise<ActivityPageResult> {
      const b = page.before ?? { atMs: Number.MAX_SAFE_INTEGER, n: Number.MAX_SAFE_INTEGER }
      const found = await all<ReadLine>(db, stmt(
        // A routine's key begins with its id; a Run now's comes after `now|`, the first store check's after `first|`. The name is read for a deleted routine too:
        // the line tells of what happened to it.
        `SELECT a.n, a.id, a.at_ms, a.kind, a.template, a.fields_json, a.actor_id, a.subject_id, a.trace, a.source_key,
           CASE WHEN a.source IN ('routine', 'routine-slot') THEN (SELECT r.name FROM routines r WHERE r.id =
             CASE WHEN a.source_key LIKE 'now|%' THEN substr(a.source_key, 5, instr(substr(a.source_key, 5), '|') - 1)
             WHEN a.source_key LIKE 'first|%' THEN substr(a.source_key, 7, instr(substr(a.source_key, 7), '|') - 1)
             ELSE substr(a.source_key, 1, instr(a.source_key, '|') - 1) END) END AS routine_name,
           CASE WHEN a.template = 'routine_refused' THEN (SELECT s.reason FROM routine_slots s
             WHERE s.slot_key = substr(a.source_key, 1, length(a.source_key) - length('|refused'))) END AS refused_reason,
           (SELECT json_object('routine_id', s.routine_id, 'chat_id', s.chat_id, 'turn_id', s.turn_id, 'creator_id', s.creator_id,
                'creator_personal', ${CREATOR_PERSONAL}) FROM routine_slots s JOIN chats c ON c.id = s.chat_id
             WHERE c.owner_id = 'm_system' AND (s.run_id = a.trace OR s.turn_id = a.trace) LIMIT 1) AS trace_run
         FROM activity_lines a
         WHERE a.at_ms < ? OR (a.at_ms = ? AND a.n < ?) ORDER BY a.at_ms DESC, a.n DESC LIMIT ?`,
        b.atMs, b.atMs, b.n, page.limit + 1,
      ))
      const more = found.length > page.limit
      const rows = found.slice(0, page.limit)
      const ids = [...new Set(rows.flatMap(r => [r.actor_id, r.subject_id]).filter((x): x is string => x !== null))]
      const names = new Map<string, string>()
      // D1 binds at most 100 parameters per statement: look the names up in chunks.
      for (let i = 0; i < ids.length; i += 90) {
        const chunk = ids.slice(i, i + 90)
        const got = await all<{ id: string; name: string }>(db, stmt(
          `SELECT id, name FROM members WHERE id IN (${chunk.map(() => '?').join(',')}) AND name IS NOT NULL AND pseudonymised_at_ms IS NULL`, ...chunk,
        ))
        for (const m of got) names.set(m.id, m.name)
      }
      const itemIds = new Set<string>()
      for (const r of rows) {
        if (!isActivityTemplate(r.template)) continue
        const keys = Object.entries(ACTIVITY_TEMPLATES[r.template].fields).filter(([, type]) => type === 'item').map(([k]) => k)
        if (keys.length === 0) continue
        const fields = JSON.parse(r.fields_json) as Record<string, unknown>
        for (const k of keys) {
          const id = fields[k]
          if (typeof id === 'string') itemIds.add(id)
        }
      }
      const items = new Map<string, string>()
      const itemList = [...itemIds]
      for (let i = 0; i < itemList.length; i += 90) {
        const chunk = itemList.slice(i, i + 90)
        const got = await all<{ id: string; key: string }>(db, stmt(
          `SELECT id, key FROM today_items WHERE id IN (${chunk.map(() => '?').join(',')})`,
          ...chunk,
        ))
        for (const item of got) items.set(item.id, item.key)
      }
      const lastRow = rows[rows.length - 1]
      return { rows, names, items, last: more && lastRow ? { atMs: lastRow.at_ms, n: lastRow.n } : null }
    },
  }
}
export type ActivityReader = ReturnType<typeof activityReader>

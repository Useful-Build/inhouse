// EXPLAIN QUERY PLAN guard on hot-path D1 queries over growing tables.
// Ensures adding or altering migrations never silently degrades an indexed sweep, purge, or lookup into a full-table SCAN.
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'

interface PlanRow {
  id: number
  parent: number
  notused: number
  detail: string
}

async function explain(sql: string, params: unknown[] = []): Promise<string[]> {
  const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`).bind(...params).all<PlanRow>()
  return results.map(r => r.detail)
}

/** True when SQLite scans a base table without an index or primary key lookup. */
function isFullTableScan(detail: string, table: string): boolean {
  const re = new RegExp(`^SCAN\\s+${table}(?:\\s+AS\\s+\\w+)?(?:\\s|$)`, 'i')
  return re.test(detail) && !/\bUSING\s+(?:COVERING\s+)?INDEX\b/i.test(detail)
}

const INDEXED_HOT_QUERIES: readonly { name: string; table: string; sql: string; params: unknown[] }[] = [
  {
    name: 'outbox due sweep uses outbox_due index',
    table: 'outbox_actions',
    sql: "SELECT id FROM outbox_actions WHERE state = 'approved' AND send_at_ms <= ? LIMIT 20",
    params: [1],
  },
  {
    name: 'outbox unreported sweep uses outbox_actions_unreported partial index',
    table: 'outbox_actions',
    sql: "SELECT id FROM outbox_actions WHERE report = 'pending' AND state NOT IN ('waiting', 'approved', 'sending', 'collecting') ORDER BY updated_at_ms, id LIMIT 20",
    params: [],
  },
  {
    name: 'outbox lookup by turn_id uses outbox_actions_turn index',
    table: 'outbox_actions',
    sql: 'SELECT id FROM outbox_actions WHERE turn_id = ?',
    params: ['t_1'],
  },
  {
    name: 'outbox lookup by stamp uses outbox_actions_stamp index',
    table: 'outbox_actions',
    sql: 'SELECT id FROM outbox_actions WHERE stamp = ?',
    params: ['st_1'],
  },
  {
    name: 'open routine slots lookup uses routine_slots_open partial index',
    table: 'routine_slots',
    sql: "SELECT slot_key FROM routine_slots WHERE state IN ('claimed', 'started') AND claimed_at_ms <= ?",
    params: [1],
  },
  {
    name: 'routine slots history by routine_id uses routine_slots_routine index',
    table: 'routine_slots',
    sql: 'SELECT slot_key FROM routine_slots WHERE routine_id = ? ORDER BY local_date DESC, claimed_at_ms DESC LIMIT 20',
    params: ['r_1'],
  },
  {
    name: 'due routines sweep uses routines_due partial index',
    table: 'routines',
    sql: 'SELECT id FROM routines WHERE enabled = 1 AND deleted_at_ms IS NULL AND checked_until_ms <= ?',
    params: [1],
  },
  {
    name: 'recent notices lookup uses notices_recent index',
    table: 'notices',
    sql: "SELECT id FROM notices WHERE audience = 'person' AND audience_member_id = ? ORDER BY at_ms DESC LIMIT 20",
    params: ['m_1'],
  },
  {
    name: 'slack open inbox sweep uses slack_inbox_open partial index',
    table: 'slack_inbox',
    sql: 'SELECT key FROM slack_inbox WHERE done_at_ms IS NULL ORDER BY received_at_ms ASC LIMIT 20',
    params: [],
  },
  {
    name: 'egress taint expiry uses egress_taint_seen index',
    table: 'egress_taint',
    sql: 'SELECT rowid FROM egress_taint WHERE seen_at_ms < ? LIMIT 100',
    params: [1],
  },
  {
    name: 'usage turns by job uses usage_turns_job partial index',
    table: 'usage_turns',
    sql: 'SELECT turn_id FROM usage_turns WHERE job_id = ?',
    params: ['j_1'],
  },
  {
    name: 'chat files current lookup uses chat_files_current index',
    table: 'chat_files',
    sql: "SELECT id FROM chat_files WHERE chat_id = ? AND path = ? AND state = 'saved' AND replaced_at_ms IS NULL",
    params: ['c_1', 'a.csv'],
  },
  {
    name: 'library marks trash purge lookup by key uses primary key',
    table: 'library_marks',
    sql: 'SELECT file_id FROM library_marks WHERE file_id = ?',
    params: ['k_1'],
  },
]

describe('D1 hot-path EXPLAIN QUERY PLAN guard', () => {
  it('detects a full-table SCAN on an unindexed predicate (probe)', async () => {
    const plan = await explain('SELECT id FROM audit_log WHERE req_id = ?', ['req_1'])
    expect(plan.some(d => isFullTableScan(d, 'audit_log'))).toBe(true)
  })

  for (const q of INDEXED_HOT_QUERIES) {
    it(q.name, async () => {
      const plan = await explain(q.sql, q.params)
      expect(plan.length).toBeGreaterThan(0)
      const scans = plan.filter(d => isFullTableScan(d, q.table))
      expect(scans, `unexpected full-table SCAN for ${q.name}: ${plan.join(' | ')}`).toEqual([])
    })
  }
})

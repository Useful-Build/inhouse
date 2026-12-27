// Column-level privacy allowlist guard for denylist-projected tables in ops/export/brand-for-caller.ts.
// Any table whose caller export strips columns with `without(...)` (or object rest) would silently leak a newly added
// column to other teammates unless that column is explicitly reviewed. This test reads `PRAGMA table_info` from the
// migrated D1 schema, verifies every column is classified as public or redacted for another caller, and runs the real
// projection function on a full synthetic row to confirm only the public allowlist survives.
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { BRAND_FOR_CALLER } from './brand-for-caller.ts'

export function checkColumnCoverage(
  actualColumns: readonly string[],
  classified: { public: readonly string[]; redacted: readonly string[] },
): { unclassified: string[]; missing: string[]; overlap: string[] } {
  const actual = new Set(actualColumns)
  const pub = new Set(classified.public)
  const red = new Set(classified.redacted)
  const overlap = [...pub].filter(c => red.has(c)).sort()
  const all = new Set([...pub, ...red])
  const unclassified = [...actual].filter(c => !all.has(c)).sort()
  const missing = [...all].filter(c => !actual.has(c)).sort()
  return { unclassified, missing, overlap }
}

interface TableColumnSpec {
  public: readonly string[]
  redacted: readonly string[]
  otherRowOverrides?: Record<string, unknown>
}

const PINNED_CALLER_COLUMNS: Readonly<Record<string, TableColumnSpec>> = {
  usage_turns: {
    public: ['final', 'member_id', 'model', 'model_micro_json', 'month', 'reserved_micro', 'runner_cost_micro', 'settled_micro', 'source'],
    redacted: ['chat_id', 'created_at_ms', 'job_id', 'run_id', 'settled_at_ms', 'stamp', 'turn_id'],
    otherRowOverrides: { member_id: 'm_alice' },
  },
  memories: {
    public: ['changed_by', 'created_at_ms', 'created_by', 'earlier_text', 'id', 'last_used_at_ms', 'n', 'owner_id', 'pending_at_ms', 'pending_by', 'pending_text', 'req_id', 'rev', 'scope', 'status', 'text', 'updated_at_ms', 'used_count'],
    redacted: ['source_chat_id'],
    otherRowOverrides: { created_by: 'm_alice' },
  },
  routines: {
    public: ['catch_up_within_min', 'checked_until_ms', 'created_at_ms', 'creator_id', 'days_mask', 'deleted_at_ms', 'enabled', 'hour', 'id', 'instruction', 'instruction_by', 'kind', 'last_slot_key', 'minute', 'missed', 'month_day', 'more_days_mask', 'more_times', 'name', 'need', 'origin', 'prompt_ref', 'req_id', 'rev', 'updated_at_ms'],
    redacted: ['source_chat_id'],
    otherRowOverrides: { creator_id: 'm_alice' },
  },
  routine_slots: {
    public: ['claimed_at_ms', 'client_key', 'creator_id', 'deadline_ms', 'due_at_ms', 'failed_step', 'failure', 'kind', 'left_out_json', 'local_date', 'local_time', 'next_attempt_ms', 'outcome', 'prompt_text', 'read_areas_json', 'reason', 'requested_by', 'result_text', 'routine_id', 'routine_rev', 'skipped_tools_json', 'slot_key', 'started_at_ms', 'state', 'submit_failures', 'submit_json', 'tz'],
    redacted: ['chat_id', 'duration_ms', 'ended_at_ms', 'quiet', 'report_text', 'run_id', 'summary_text', 'turn_id'],
    otherRowOverrides: { creator_id: 'm_alice' },
  },
  today_items: {
    public: ['claimed_at_ms', 'created_at_ms', 'first_slot_key', 'found_claimed_at_ms', 'id', 'item_json', 'key', 'local_date', 'slot_key'],
    redacted: ['run_id'],
    otherRowOverrides: { trace_creator: 'm_alice', item_json: JSON.stringify({ title: 'x', routineRun: 'r_1' }) },
  },
  today_fixes: {
    public: ['answered_at_ms', 'closed_at_ms', 'fixed_at_ms', 'id', 'item_id', 'kind', 'line', 'outcome', 'records_json', 'started_at_ms', 'started_by', 'stopped_at_ms'],
    redacted: ['chat_id'],
    otherRowOverrides: { started_by: 'm_alice' },
  },
  outbox_actions: {
    public: ['account_gen', 'account_id', 'approved_at_ms', 'approved_by', 'approved_epoch', 'approved_rev', 'approved_upto', 'approver', 'approver_kind', 'args_json', 'asked_by', 'attempt', 'card_json', 'claimed_at_ms', 'coalesce_key', 'created_at_ms', 'detail_json', 'error_code', 'expires_at_ms', 'final_at_ms', 'grant_id', 'group_id', 'group_step', 'guardrail', 'id', 'instruction_sha', 'items_n', 'kind', 'lapsed_reason', 'mark_rev', 'operation', 'origin', 'payload_hash', 'policy_rev', 'records', 'report', 'resolved_at_ms', 'resolved_by', 'result_json', 'rev', 'routine_id', 'scope_json', 'scope_key', 'send_at_ms', 'stamp', 'state', 'units', 'updated_at_ms', 'verdict', 'via'],
    redacted: ['change_note', 'change_note_by', 'chat_id', 'job_id', 'run_id', 'tool_use_id', 'turn_id'],
    otherRowOverrides: { asked_by: 'm_alice', approver: 'm_alice', approver_kind: 'owner', origin: 'chat', result_json: JSON.stringify({ ref: 'ok', result: 'secret' }) },
  },
  outbox_items: {
    public: ['action_id', 'args_json', 'attempt', 'claimed_at_ms', 'created_at_ms', 'detail_json', 'error_code', 'final_at_ms', 'item_id', 'line', 'moved_from', 'n', 'not_before_ms', 'payload_hash', 'records', 'resolved_at_ms', 'resolved_by', 'result_json', 'stamp', 'state', 'throttles', 'units', 'updated_at_ms'],
    redacted: ['chat_id', 'tool_use_id'],
  },
  questions: {
    public: ['answer', 'answered_at_ms', 'answered_by', 'answers_json', 'asked_as', 'asked_of', 'connect_json', 'created_at_ms', 'delete_json', 'delivered_at_ms', 'ended_at_ms', 'expires_at_ms', 'id', 'options_json', 'question', 'req_id', 'state', 'steps_json'],
    redacted: ['chat_id', 'tool_use_id', 'turn_id'],
    otherRowOverrides: { asked_as: 'admins', asked_of: 'admins' },
  },
}

async function columnsOf(table: string): Promise<string[]> {
  const { results } = await env.DB.prepare(`PRAGMA table_info(${table})`).all<{ name: string }>()
  return results.map(r => r.name).sort()
}

describe('caller export column privacy allowlist', () => {
  it('fails when a migration adds an unclassified column (probe)', () => {
    const out = checkColumnCoverage(['id', 'state', 'duration_ms'], {
      public: ['id', 'state'],
      redacted: [],
    })
    expect(out).toEqual({ unclassified: ['duration_ms'], missing: [], overlap: [] })
  })

  for (const [table, spec] of Object.entries(PINNED_CALLER_COLUMNS)) {
    it(`${table}: every migrated column is classified and non-owner export returns only the public allowlist`, async () => {
      const actual = await columnsOf(table)
      expect(checkColumnCoverage(actual, spec)).toEqual({ unclassified: [], missing: [], overlap: [] })

      const policy = BRAND_FOR_CALLER[table]
      expect(policy?.kind).toBe('rows')
      if (policy?.kind !== 'rows' || !policy.project) throw new Error(`${table} must declare a rows projection`)

      const row: Record<string, unknown> = Object.fromEntries(actual.map(c => [c, 'v']))
      Object.assign(row, spec.otherRowOverrides)
      const projected = policy.project(row, { kind: 'person', memberId: 'm_bob' })
      expect(Object.keys(projected).sort()).toEqual([...spec.public].sort())
    })
  }
})

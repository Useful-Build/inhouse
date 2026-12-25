// 0942_check_rules on top of every earlier migration, on a database of its own. Ways it can fail:
//  1. it does more than create the one table and its index and add the two columns, or an old row reads as if a rule or
//     a reason touched it;
//  2. one rule is open twice, or a removed one stops the same rule being made again;
//  3. a rule is removed by nobody, or has words the check can't read as one short line's worth.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const db = e.RESTORE_DB
const mine = e.TEST_MIGRATIONS.filter(m => m.name.startsWith('0942_'))
type Schema = { type: string; name: string; sql: string }[]
const schema = async (): Promise<Schema> => (await db.prepare(
  "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations' ORDER BY type, name",
).all<{ type: string; name: string; sql: string }>()).results
let before: Schema
let after: Schema

let n = 0
const rule = (over: Record<string, unknown> = {}) => {
  const r = { id: `cr_${++n}`, kind: 'late-orders', words: 'preorders', skus_json: null, removed_by: null, removed_at_ms: null, ...over }
  return db.prepare("INSERT INTO check_rules (id, kind, words, skus_json, made_by, made_at_ms, removed_by, removed_at_ms) VALUES (?, ?, ?, ?, 'm_0942', 1, ?, ?)")
    .bind(r.id, r.kind, r.words, r.skus_json, r.removed_by, r.removed_at_ms).run()
}

beforeAll(async () => {
  await applyD1Migrations(db, e.TEST_MIGRATIONS.filter(m => m.name < '0942_'))
  await db.prepare("INSERT INTO members (id, kind, role, status, name, created_at_ms) VALUES ('m_0942', 'person', 'member', 'active', 'Invented Person', 0)").run()
  await db.prepare(`INSERT INTO routine_slots (slot_key, routine_id, kind, local_date, tz, due_at_ms, deadline_ms, state, chat_id, client_key, prompt_text, submit_json, routine_rev, creator_id, claimed_at_ms)
    VALUES ('s_0942', 'routine-morning-check', 'manual', '2026-06-01', 'UTC', 1, 1, 'ended', 'rc_0942', 'k_0942', 'p', '{}', 1, 'm_0942', 1)`).run()
  await db.prepare("INSERT INTO today_aside (item_id, reason, by, at_ms, rev, req_id) VALUES ('p_0942', 'dismissed', 'm_0942', 1, 1, 'r')").run()
  before = await schema()
  await applyD1Migrations(db, mine)
  after = await schema()
})

describe('0942_check_rules', () => {
  it('creates the one table and its index, adds the two columns and changes nothing else (failure 1)', async () => {
    expect(mine.map(m => m.name)).toEqual(['0942_check_rules.sql'])
    expect(after.filter(a => !before.some(b => b.name === a.name)).map(a => [a.type, a.name])).toEqual([['index', 'check_rules_open'], ['table', 'check_rules']])
    const changed = after.filter(a => before.some(b => b.name === a.name && b.sql !== a.sql))
    expect(changed.map(a => [a.name, a.sql.replace(before.find(b => b.name === a.name)!.sql.slice(0, -1), '')])).toEqual([['routine_slots', ', left_out_json TEXT)'], ['today_aside', ', why TEXT)']])
    expect(await db.prepare("SELECT why FROM today_aside WHERE item_id = 'p_0942'").first()).toEqual({ why: null })
    expect(await db.prepare("SELECT left_out_json FROM routine_slots WHERE slot_key = 's_0942'").first()).toEqual({ left_out_json: null })
  })

  it('holds the same rule open once, and again once the first is removed (failure 2)', async () => {
    await rule()
    await expect(rule()).rejects.toThrow(/UNIQUE/)
    await rule({ kind: 'warehouse-lag' })
    await rule({ kind: 'low-stock', skus_json: '["MUG-01"]' })
    await rule({ kind: 'low-stock', skus_json: '["MUG-02"]' })
    await db.prepare("UPDATE check_rules SET removed_by = 'm_0942', removed_at_ms = 2 WHERE kind = 'late-orders'").run()
    await rule()
  })

  it('refuses a rule removed by nobody, and words of no length or over 80 (failure 3)', async () => {
    await expect(rule({ words: 'a', removed_at_ms: 2 })).rejects.toThrow(/CHECK/)
    await expect(rule({ words: '' })).rejects.toThrow(/CHECK/)
    await expect(rule({ words: 'x'.repeat(81) })).rejects.toThrow(/CHECK/)
  })
})

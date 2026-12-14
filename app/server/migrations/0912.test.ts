// 0912_today_picks on top of every earlier migration, on a database of its own. Ways it can fail:
//  1. it does more than create the one table: another table, an index or a trigger changes;
//  2. a row takes a date of another shape, or no leads, picks, run or time;
//  3. a second row for the same run goes in (a re-delivered end must insert nothing: the insert's ON CONFLICT relies on
//     the key).
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const migrations = e.TEST_MIGRATIONS
const db = e.RESTORE_DB
const clean = (q: string) => q.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').trim()
const m0912 = migrations.filter(m => m.name.startsWith('0912_'))
const statements = (m0912[0]?.queries ?? []).map(clean).filter(q => q.length > 0)
type Schema = { type: string; name: string; sql: string }[]
const schema = async (): Promise<Schema> => (await db.prepare(
  "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations' ORDER BY type, name",
).all<{ type: string; name: string; sql: string }>()).results
let schemaBefore: Schema
let schemaAfter: Schema

const row = (over: Record<string, unknown> = {}) => {
  const r = { slot_key: 'routine-morning-check|2026-12-14|06:00', local_date: '2026-12-14', run_id: 'r_1', leads_json: '[]', picks_json: '{}', created_at_ms: 5, ...over }
  return db.prepare('INSERT INTO today_picks (slot_key, local_date, run_id, leads_json, picks_json, created_at_ms) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(r.slot_key, r.local_date, r.run_id, r.leads_json, r.picks_json, r.created_at_ms).run()
}

beforeAll(async () => {
  await applyD1Migrations(db, migrations.filter(m => m.name < '0912_'))
  schemaBefore = await schema()
  await applyD1Migrations(db, m0912)
  schemaAfter = await schema()
})

describe('0912_today_picks', () => {
  it('creates the one table and nothing else (failure 1)', () => {
    expect(m0912.map(m => m.name)).toEqual(['0912_today_picks.sql'])
    expect(statements).toHaveLength(1)
    expect(statements[0]!.startsWith('CREATE TABLE today_picks ')).toBe(true)
    expect(schemaAfter.filter(a => !schemaBefore.some(b => b.name === a.name)).map(a => [a.type, a.name])).toEqual([['table', 'today_picks']])
    expect(schemaAfter.filter(a => schemaBefore.some(b => b.name === a.name))).toEqual(schemaBefore)
  })

  it('refuses a malformed date and a missing field (failure 2)', async () => {
    const bad: [string, Record<string, unknown>][] = [
      ['a date of another shape', { local_date: '2026-12-1' }],
      ['no date', { local_date: null }],
      ['no run', { run_id: null }],
      ['no leads', { leads_json: null }],
      ['no picks', { picks_json: null }],
      ['no time', { created_at_ms: null }],
    ]
    for (const [name, over] of bad) await expect(row(over), name).rejects.toThrow(/constraint/i)
    expect((await db.prepare('SELECT COUNT(*) AS n FROM today_picks').first<{ n: number }>())!.n).toBe(0)
  })

  it('holds one row per run: a second insert for the same slot is refused, ON CONFLICT DO NOTHING keeps the first (failure 3)', async () => {
    await row()
    await expect(row({ run_id: 'r_2' })).rejects.toThrow(/UNIQUE|constraint/i)
    await db.prepare("INSERT INTO today_picks (slot_key, local_date, run_id, leads_json, picks_json, created_at_ms) VALUES ('routine-morning-check|2026-12-14|06:00', '2026-12-14', 'r_3', '[]', '{}', 9) ON CONFLICT (slot_key) DO NOTHING").run()
    expect(await db.prepare('SELECT run_id, created_at_ms FROM today_picks').all()).toMatchObject({ results: [{ run_id: 'r_1', created_at_ms: 5 }] })
  })
})

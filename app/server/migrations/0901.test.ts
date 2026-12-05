// 0901_today_figures (Today build 2, PR 3) on top of every earlier migration, on a database of its own. Ways it can fail:
//  1. it does more than create the two tables: another table, an index, a changed row or column elsewhere;
//  2. a figure day takes a half-read figure (a sum without its count, or the reverse), a negative count, a date or a
//     currency of another shape;
//  3. a NULL sum is refused (NULL is "not read", which the task writes) or a zero is turned into NULL.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const migrations = e.TEST_MIGRATIONS
const db = e.RESTORE_DB
const clean = (q: string) => q.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').trim()
const m0901 = migrations.find(m => m.name.startsWith('0901_'))
const statements = (m0901?.queries ?? []).map(clean).filter(q => q.length > 0)
const schema = async () => (await db.prepare(
  "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations' ORDER BY type, name",
).all<{ type: string; name: string; sql: string }>()).results
let schemaBefore: { type: string; name: string; sql: string }[]
let schemaAfter: { type: string; name: string; sql: string }[]

const day = (over: Record<string, unknown> = {}) => {
  const r = { local_date: '2026-11-30', tz: 'America/New_York', currency: 'USD', sales_minor: 0, sales_orders: 0, refunds_minor: 0, refunds_count: 0, read_at_ms: 1, ...over }
  return db.prepare('INSERT OR REPLACE INTO today_figure_days (local_date, tz, currency, sales_minor, sales_orders, refunds_minor, refunds_count, read_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(r.local_date, r.tz, r.currency, r.sales_minor, r.sales_orders, r.refunds_minor, r.refunds_count, r.read_at_ms).run()
}

beforeAll(async () => {
  await applyD1Migrations(db, migrations.filter(m => m.name < '0901_'))
  schemaBefore = await schema()
  await applyD1Migrations(db, migrations.filter(m => m.name.startsWith('0901_')))
  schemaAfter = await schema()
})

describe('0901_today_figures', () => {
  it('creates the two tables and nothing else (failure 1)', () => {
    expect(m0901?.name).toBe('0901_today_figures.sql')
    expect(statements).toHaveLength(2)
    expect(statements.every(s => s.startsWith('CREATE TABLE '))).toBe(true)
    const added = schemaAfter.filter(a => !schemaBefore.some(b => b.name === a.name))
    expect(added.map(a => [a.type, a.name])).toEqual([['table', 'today_figure_days'], ['table', 'today_summaries']])
    expect(schemaAfter.filter(a => schemaBefore.some(b => b.name === a.name))).toEqual(schemaBefore)
  })

  it('refuses a half-read figure, a negative count and a malformed date or currency (failure 2)', async () => {
    const bad: [string, Record<string, unknown>][] = [
      ['sales without its count', { sales_orders: null }],
      ['a count without its sales', { sales_minor: null }],
      ['refunds without their count', { refunds_count: null }],
      ['a count without its refunds', { refunds_minor: null }],
      ['a negative order count', { sales_orders: -1 }],
      ['a negative refund count', { refunds_count: -1 }],
      ['a date of another shape', { local_date: '2026-11-3' }],
      ['a lower-case currency', { currency: 'usd' }],
      ['no zone', { tz: null }],
    ]
    for (const [name, over] of bad) await expect(day(over), name).rejects.toThrow(/constraint/i)
    expect((await db.prepare('SELECT COUNT(*) AS n FROM today_figure_days').first<{ n: number }>())!.n).toBe(0)
  })

  it('keeps NULL as not read and 0 as a read zero (failure 3)', async () => {
    await day({ local_date: '2026-12-01', sales_minor: null, sales_orders: null, currency: null })
    await day({ local_date: '2026-12-02', refunds_minor: null, refunds_count: null })
    await day({ local_date: '2026-12-03' })
    const rows = (await db.prepare('SELECT local_date, currency, sales_minor, sales_orders, refunds_minor, refunds_count FROM today_figure_days ORDER BY local_date').all()).results
    expect(rows).toEqual([
      { local_date: '2026-12-01', currency: null, sales_minor: null, sales_orders: null, refunds_minor: 0, refunds_count: 0 },
      { local_date: '2026-12-02', currency: 'USD', sales_minor: 0, sales_orders: 0, refunds_minor: null, refunds_count: null },
      { local_date: '2026-12-03', currency: 'USD', sales_minor: 0, sales_orders: 0, refunds_minor: 0, refunds_count: 0 },
    ])
    await db.prepare("INSERT INTO today_summaries (local_date, as_of_ms, summary_json) VALUES ('2026-12-03', 5, '{}')").run()
    await expect(db.prepare("INSERT INTO today_summaries (local_date, as_of_ms, summary_json) VALUES ('2026-12-03', 6, '{}')").run()).rejects.toThrow(/UNIQUE|constraint/i)
  })
})

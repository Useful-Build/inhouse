// 0886_notices_body_cap (Stage 2 S-37) on top of every earlier migration. Ways it can fail:
//  1. rebuilding notices and notice_reads loses or alters existing member/team notices or read markers;
//  2. foreign-key integrity breaks, or notice_reads ends up pointing at notices_new instead of notices;
//  3. the sqlite_master indexes on notices and notice_reads differ before and after the rebuild;
//  4. a body at the new cap (4,000 chars) is refused, or a body over it (4,001 chars) is kept.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const migrations = e.TEST_MIGRATIONS
const m0886 = migrations.find(m => m.name.startsWith('0886_'))
const db = e.RESTORE_DB

const clean = (q: string) => q.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').trim()
const NOTICE_COLS = 'id, audience, audience_member_id, template, fields_json, body, icon, person_id, at_ms, waiting, link_json, source'
const READ_COLS = 'member_id, notice_id, at_ms'
type Row = Record<string, unknown>
type IndexRow = { name: string; tbl_name: string; sql: string | null }

const indexesOf = async () =>
  (await db.prepare(
    "SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%' AND tbl_name IN ('notices', 'notice_reads') ORDER BY name",
  ).all<IndexRow>()).results.map(r => ({ ...r, sql: r.sql === null ? null : clean(r.sql) }))

let beforeNotices: Row[]
let afterNotices: Row[]
let beforeReads: Row[]
let afterReads: Row[]
let beforeIndexes: IndexRow[]
let afterIndexes: IndexRow[]

beforeAll(async () => {
  await applyD1Migrations(db, migrations.filter(m => m.name < '0886_'))
  const body2000 = 'x'.repeat(2000)
  await db.batch([
    db.prepare("INSERT INTO members (id, kind, role, status, name, created_at_ms) VALUES ('m_0886', 'person', 'admin', 'active', 'Invented Admin', 0)"),
    db.prepare(
      `INSERT INTO notices (${NOTICE_COLS}) VALUES ('n_member_null', 'member', 'm_0886', 'tpl.member', '{}', NULL, 'bell', 'm_0886', 100, 0, '{"to":"today"}', 'test')`,
    ),
    db.prepare(
      `INSERT INTO notices (${NOTICE_COLS}) VALUES ('n_team_2000', 'team', NULL, 'tpl.team', '{}', ?, 'bell', 'm_0886', 200, 1, '{"to":"today"}', 'test')`,
    ).bind(body2000),
    db.prepare(`INSERT INTO notice_reads (${READ_COLS}) VALUES ('m_0886', 'n_member_null', 150)`),
    db.prepare(`INSERT INTO notice_reads (${READ_COLS}) VALUES ('m_0886', 'n_team_2000', 250)`),
  ])
  beforeNotices = (await db.prepare(`SELECT ${NOTICE_COLS} FROM notices ORDER BY id`).all<Row>()).results
  beforeReads = (await db.prepare(`SELECT ${READ_COLS} FROM notice_reads ORDER BY member_id, notice_id`).all<Row>()).results
  beforeIndexes = await indexesOf()

  await applyD1Migrations(db, migrations.filter(m => m.name.startsWith('0886_')))

  afterNotices = (await db.prepare(`SELECT ${NOTICE_COLS} FROM notices ORDER BY id`).all<Row>()).results
  afterReads = (await db.prepare(`SELECT ${READ_COLS} FROM notice_reads ORDER BY member_id, notice_id`).all<Row>()).results
  afterIndexes = await indexesOf()
})

describe('0886_notices_body_cap', () => {
  it('keeps every member/team notice and notice_reads row unchanged (failure 1)', () => {
    expect(m0886?.name).toBe('0886_notices_body_cap.sql')
    expect(beforeNotices).toHaveLength(2)
    expect(afterNotices).toEqual(beforeNotices)
    expect(beforeReads).toHaveLength(2)
    expect(afterReads).toEqual(beforeReads)
  })

  it('preserves foreign-key integrity and points notice_reads at notices, not notices_new (failure 2)', async () => {
    const fkErrors = (await db.prepare('PRAGMA foreign_key_check').all()).results
    expect(fkErrors).toEqual([])
    const fks = (await db.prepare('SELECT "table", "from", "to" FROM pragma_foreign_key_list(?) ORDER BY "from"').bind('notice_reads').all<{ table: string; from: string; to: string }>()).results
    expect(fks).toEqual([
      { table: 'members', from: 'member_id', to: 'id' },
      { table: 'notices', from: 'notice_id', to: 'id' },
    ])
  })

  it('matches the sqlite_master index list before and after the rebuild (failure 3)', () => {
    expect(beforeIndexes.length).toBe(3)
    expect(afterIndexes).toEqual(beforeIndexes)
  })

  it('accepts a 4,000-char body and refuses a 4,001-char body or empty body (failure 4)', async () => {
    const body4000 = 'y'.repeat(4000)
    await db.prepare(
      `INSERT INTO notices (${NOTICE_COLS}) VALUES ('n_team_4000', 'team', NULL, 'tpl.team', '{}', ?, 'bell', NULL, 300, 0, '{"to":"today"}', 'test')`,
    ).bind(body4000).run()
    expect(await db.prepare("SELECT length(body) AS len FROM notices WHERE id = 'n_team_4000'").first('len')).toBe(4000)

    await expect(
      db.prepare(
        `INSERT INTO notices (${NOTICE_COLS}) VALUES ('n_team_4001', 'team', NULL, 'tpl.team', '{}', ?, 'bell', NULL, 301, 0, '{"to":"today"}', 'test')`,
      ).bind('z'.repeat(4001)).run(),
    ).rejects.toThrow(/CHECK/)

    await expect(
      db.prepare(
        `INSERT INTO notices (${NOTICE_COLS}) VALUES ('n_team_empty', 'team', NULL, 'tpl.team', '{}', '', 'bell', NULL, 302, 0, '{"to":"today"}', 'test')`,
      ).run(),
    ).rejects.toThrow(/CHECK/)
  })
})

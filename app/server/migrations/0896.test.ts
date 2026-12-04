// 0896_brand_skill_body_cap (Stage 2 S-34) on top of every earlier migration, on a database of its own. Ways it can fail:
//  1. it does more than rebuild brand_skills with the widened body CHECK: another table or write;
//  2. a skill stored before it changes (a value, its rev, its sharing, a NULL maker) or is lost;
//  3. the table changes in any other way: a column, default, CHECK (the name, description and sharing rules), key or the
//     unique name;
//  4. a body past 12,000 characters still can't be stored, or one past 24,000 or an empty one can.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const migrations = e.TEST_MIGRATIONS
const db = e.RESTORE_DB
const clean = (q: string) => q.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').trim()
const m0896 = migrations.find(m => m.name.startsWith('0896_'))
const statements = (m0896?.queries ?? []).map(clean).filter(q => q.length > 0)
const COLUMNS = 'id, name, description, body, created_by, created_at_ms, updated_by, updated_at_ms, rev, req_id, visibility'
type Row = Record<string, unknown>
const tableSql = async () => (await db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'brand_skills'").first<{ sql: string }>())!.sql
const otherSchema = async () => (await db.prepare(
  "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations' AND name NOT IN ('brand_skills', 'brand_skills_new') ORDER BY type, name",
).all()).results
let before: Row[]
let after: Row[]
let sqlBefore: string
let sqlAfter: string
let othersBefore: unknown[]
let othersAfter: unknown[]

beforeAll(async () => {
  await applyD1Migrations(db, migrations.filter(m => m.name < '0896_'))
  await db.batch([
    db.prepare("INSERT INTO members (id, kind, role, status, name, created_at_ms) VALUES ('m_0896', 'person', 'member', 'active', 'Invented Person', 0)"),
    db.prepare(`INSERT INTO brand_skills (${COLUMNS}) VALUES ('bs_AAAAAAAAAAAAAAAAAAAAAA', 'weekly-report', 'Writes it.', 'Read the orders.', 'm_0896', 1, 'm_0896', 2, 3, 'req#1', 'team')`),
    db.prepare(`INSERT INTO brand_skills (${COLUMNS}) VALUES ('bs_BBBBBBBBBBBBBBBBBBBBBB', 'former-skill', 'Was made.', 'Steps.', NULL, 1, NULL, 1, 1, NULL, 'private')`),
    db.prepare(`INSERT INTO brand_skills (${COLUMNS}) VALUES ('bs_CCCCCCCCCCCCCCCCCCCCCC', 'long-one', 'Long.', '${'x'.repeat(12_000)}', 'm_0896', 1, 'm_0896', 1, 1, NULL, 'private')`),
  ])
  before = (await db.prepare(`SELECT ${COLUMNS} FROM brand_skills ORDER BY id`).all<Row>()).results
  sqlBefore = await tableSql()
  othersBefore = await otherSchema()
  await applyD1Migrations(db, migrations.filter(m => m.name.startsWith('0896_')))
  after = (await db.prepare(`SELECT ${COLUMNS} FROM brand_skills ORDER BY id`).all<Row>()).results
  sqlAfter = await tableSql()
  othersAfter = await otherSchema()
})

describe('0896_brand_skill_body_cap', () => {
  it('only rebuilds brand_skills (failure 1)', () => {
    expect(m0896?.name).toBe('0896_brand_skill_body_cap.sql')
    expect(statements.map(q => q.split(' ').slice(0, 3).join(' '))).toEqual([
      'CREATE TABLE brand_skills_new', 'INSERT INTO brand_skills_new', 'DROP TABLE brand_skills', 'ALTER TABLE brand_skills_new',
    ])
    expect(othersAfter).toEqual(othersBefore)
  })

  it('keeps every skill as it was (failure 2)', () => {
    expect(before).toHaveLength(3)
    expect(after).toEqual(before)
  })

  it('changes the body CHECK and nothing else of the table (failure 3)', () => {
    const norm = (s: string) => s.replace(/brand_skills_new|"brand_skills"/g, 'brand_skills').replace(/\s+/g, '')
    expect(norm(sqlAfter)).toBe(norm(sqlBefore).replace('AND12000', 'AND24000'))
  })

  it('stores a body up to 24,000 characters, and no more, and not an empty one (failure 4)', async () => {
    const put = (id: string, name: string, body: string) => db.prepare("INSERT INTO brand_skills (id, name, description, body, created_at_ms, updated_at_ms) VALUES (?, ?, 'D.', ?, 5, 5)").bind(id, name, body).run()
    await put('bs_DDDDDDDDDDDDDDDDDDDDDD', 'fits', 'y'.repeat(24_000))
    await expect(put('bs_EEEEEEEEEEEEEEEEEEEEEE', 'too-long', 'y'.repeat(24_001))).rejects.toThrow(/CHECK/)
    await expect(put('bs_FFFFFFFFFFFFFFFFFFFFFF', 'empty', '')).rejects.toThrow(/CHECK/)
  })
})

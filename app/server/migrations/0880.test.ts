// 0880_brand_skill_visibility (Stage 2 A1) on top of every earlier migration. Ways it can fail:
//  1. it does more than add the column and mark the existing skills shared: another statement, or a write elsewhere;
//  2. a skill made before it stops loading for the team (it isn't `team`), or loses or changes anything else;
//  3. an insert that leaves the column out is shared with the team (the default isn't `private`), or a value other
//     than `private` and `team` is kept.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const migrations = e.TEST_MIGRATIONS
/** A statement without its comment lines, on one line. */
const clean = (q: string) => q.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').trim()
const m0880 = migrations.find(m => m.name.startsWith('0880_'))
const statements = (m0880?.queries ?? []).map(clean).filter(q => q.length > 0)
const db = e.RESTORE_DB

const COLUMNS = 'id, name, description, body, created_by, created_at_ms, updated_by, updated_at_ms, rev, req_id'
type Row = Record<string, unknown>
let before: Row[]
let after: Row[]

beforeAll(async () => {
  // On a database of its own: every migration before 0880, two skills as P6a left them, then 0880 (nothing later).
  await applyD1Migrations(db, migrations.filter(m => m.name < '0880_'))
  await db.batch([
    db.prepare("INSERT INTO members (id, kind, role, status, name, created_at_ms) VALUES ('m_0880', 'person', 'member', 'active', 'Invented Person', 0)"),
    db.prepare(`INSERT INTO brand_skills (${COLUMNS}) VALUES ('bs_AAAAAAAAAAAAAAAAAAAAAA', 'weekly-report', 'Writes it.', 'Read the orders.', 'm_0880', 1, 'm_0880', 2, 3, 'req#1')`),
    db.prepare(`INSERT INTO brand_skills (${COLUMNS}) VALUES ('bs_BBBBBBBBBBBBBBBBBBBBBB', 'former-skill', 'Was made.', 'Steps.', NULL, 1, NULL, 1, 1, NULL)`),
  ])
  before = (await db.prepare(`SELECT ${COLUMNS} FROM brand_skills ORDER BY id`).all<Row>()).results
  await applyD1Migrations(db, migrations.filter(m => m.name.startsWith('0880_')))
  after = (await db.prepare(`SELECT ${COLUMNS}, visibility FROM brand_skills ORDER BY id`).all<Row>()).results
})

describe('0880_brand_skill_visibility', () => {
  it('adds the one column and marks the existing skills shared, nothing else (failure 1)', () => {
    expect(m0880?.name).toBe('0880_brand_skill_visibility.sql')
    expect(statements.map(q => q.replace(/;$/, ''))).toEqual([
      "ALTER TABLE brand_skills ADD COLUMN visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'team'))",
      "UPDATE brand_skills SET visibility = 'team'",
    ])
  })

  it('keeps every skill made before it as it was, shared with the team (failure 2)', () => {
    expect(before).toHaveLength(2)
    expect(after).toEqual(before.map(r => ({ ...r, visibility: 'team' })))
  })

  it("an insert without the column is private; only 'private' and 'team' are kept (failure 3)", async () => {
    await db.prepare("INSERT INTO brand_skills (id, name, description, body, created_at_ms, updated_at_ms) VALUES ('bs_CCCCCCCCCCCCCCCCCCCCCC', 'new-skill', 'New.', 'Steps.', 5, 5)").run()
    expect(await db.prepare("SELECT visibility FROM brand_skills WHERE id = 'bs_CCCCCCCCCCCCCCCCCCCCCC'").first('visibility')).toBe('private')
    for (const v of ['public', 'Team', '', 'everyone']) {
      await expect(db.prepare("UPDATE brand_skills SET visibility = ? WHERE id = 'bs_CCCCCCCCCCCCCCCCCCCCCC'").bind(v).run(), v).rejects.toThrow(/CHECK/)
    }
    await expect(db.prepare("UPDATE brand_skills SET visibility = NULL WHERE id = 'bs_CCCCCCCCCCCCCCCCCCCCCC'").run()).rejects.toThrow(/NOT NULL/)
    const columns = (await e.DB.prepare('SELECT name, "notnull", dflt_value FROM pragma_table_info(?) WHERE name = ?').bind('brand_skills', 'visibility').all()).results
    expect(columns).toEqual([{ name: 'visibility', notnull: 1, dflt_value: "'private'" }])
  })
})

// 0947_usage_turn_models on top of every earlier migration, on a database of its own: one new column and nothing else,
// an older turn reads as before, and the column takes JSON only.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'
import { entriesOf } from '../testing/migration-kit.ts'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const db = e.RESTORE_DB
const schema = () => entriesOf(db, 'usage_turns')
const turn = () => db.prepare('SELECT * FROM usage_turns').first<Record<string, unknown>>()

it('adds one nullable JSON column to usage_turns and nothing else', async () => {
  await applyD1Migrations(db, e.TEST_MIGRATIONS.filter(m => m.name < '0947_'))
  await db.prepare("INSERT INTO usage_months (month, cap_micro) VALUES ('2026-11', 1)").run()
  await db.prepare(`INSERT INTO usage_turns (turn_id, run_id, chat_id, member_id, model, month, reserved_micro, settled_micro, final, created_at_ms)
    VALUES ('t_old', 'r', 'c', 'm', 'claude-opus-5-6', '2026-11', 0, 5, 1, 1)`).run()
  const [before, tables] = [await turn(), await schema()]
  await applyD1Migrations(db, e.TEST_MIGRATIONS.filter(m => m.name.startsWith('0947_')))
  expect(await turn()).toEqual({ ...before, model_micro_json: null })
  expect(await schema()).toEqual(tables)
  await expect(db.prepare("UPDATE usage_turns SET model_micro_json = '{'").run()).rejects.toThrow(/CHECK/)
  await db.prepare(`UPDATE usage_turns SET model_micro_json = '{"claude-opus-5-6":5}'`).run()
})

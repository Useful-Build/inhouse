import { applyD1Migrations, type D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const db = e.RESTORE_DB

it('recovers all months of a routine chat while leaving unmatched and personal turns alone', async () => {
  await applyD1Migrations(db, e.TEST_MIGRATIONS.filter(m => m.name < '0954_'))
  await db.prepare("INSERT INTO usage_months (month, cap_micro) VALUES ('2026-04', 1), ('2026-05', 1)").run()
  await db.prepare(`INSERT INTO routine_slots (slot_key, routine_id, kind, local_date, tz, due_at_ms, deadline_ms, state,
    chat_id, client_key, prompt_text, submit_json, routine_rev, creator_id, claimed_at_ms, turn_id)
    VALUES ('slot', 'routine-morning-check', 'scheduled', '2026-04-30', 'UTC', 1, 2, 'ended', 'rc', 'rs', 'p', '{}', 1, 'm_system', 1, 'first')`).run()
  await db.prepare(`INSERT INTO usage_turns (turn_id, run_id, chat_id, member_id, model, month, reserved_micro, created_at_ms)
    VALUES ('first', 'r', 'rc', 'm_system', 'model', '2026-04', 0, 1),
           ('resume', 'r', 'rc', 'm_system', 'model', '2026-05', 0, 2),
           ('expired', 'r2', 'gone', 'm_system', 'model', '2026-04', 0, 3),
           ('personal', 'r3', 'rc', 'm_person', 'model', '2026-04', 0, 4)`).run()
  await applyD1Migrations(db, e.TEST_MIGRATIONS.filter(m => m.name.startsWith('0954_')))
  expect(await db.prepare('SELECT routine_id FROM usage_turns ORDER BY created_at_ms').raw()).toEqual([
    ['routine-morning-check'], ['routine-morning-check'], [null], [null],
  ])
})

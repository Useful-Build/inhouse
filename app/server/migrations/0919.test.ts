// 0919_outbox_change_note on top of every earlier migration, on a database of its own: it adds two nullable columns to
// `outbox_actions` and changes nothing else, and a row stored before it reads null in both.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const db = e.RESTORE_DB
const schema = async () => (await db.prepare(
  "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations' ORDER BY type, name",
).all<{ type: string; name: string; sql: string }>()).results
const columns = async () => (await db.prepare("SELECT name, type, \"notnull\" AS required FROM pragma_table_info('outbox_actions')").all<{ name: string; type: string; required: number }>()).results

it('adds the two columns, nothing else, and leaves a stored row as it was', async () => {
  await applyD1Migrations(db, e.TEST_MIGRATIONS.filter(m => m.name < '0919_'))
  await db.prepare(`INSERT INTO outbox_actions (id, rev, state, verdict, origin, via, asked_by, approver, chat_id, account_id, account_gen, operation,
      policy_rev, scope_json, scope_key, args_json, payload_hash, records, units, card_json, expires_at_ms, created_at_ms, updated_at_ms)
    VALUES ('ac_0919', 2, 'denied', 'ask', 'chat', 'tool', 'm_a', 'm_a', 'c_1', 'shopify:store', 1, 'shopify.order.tag_add', 1, '{}', 'k', '{}', 'h', 1, 1, '{}', 9, 1, 2)`).run()
  const [schemaBefore, columnsBefore] = [await schema(), await columns()]
  const row = () => db.prepare("SELECT * FROM outbox_actions WHERE id = 'ac_0919'").first()
  const before = await row()
  await applyD1Migrations(db, e.TEST_MIGRATIONS.filter(m => m.name.startsWith('0919_')))
  const others = (s: Awaited<ReturnType<typeof schema>>) => s.filter(x => x.name !== 'outbox_actions')
  expect(others(await schema())).toEqual(others(schemaBefore))
  expect(await columns()).toEqual([...columnsBefore, { name: 'change_note', type: 'TEXT', required: 0 }, { name: 'change_note_by', type: 'TEXT', required: 0 }])
  expect(await row()).toEqual({ ...before, change_note: null, change_note_by: null })
})

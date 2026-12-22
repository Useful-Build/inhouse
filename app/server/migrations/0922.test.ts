// 0922_outbox_steps on top of every earlier migration, on a database of its own: it adds two nullable columns and one
// partial index to `outbox_actions` and changes nothing else, a row stored before it reads null in both, and two steps of
// one group can't share a number.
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
const insert = (id: string, extra = '', values = '') => db.prepare(`INSERT INTO outbox_actions (id, rev, state, verdict, origin, via, asked_by, approver, chat_id, account_id, account_gen, operation,
    policy_rev, scope_json, scope_key, args_json, payload_hash, records, units, card_json, expires_at_ms, created_at_ms, updated_at_ms${extra})
  VALUES (?, 2, 'denied', 'ask', 'chat', 'tool', 'm_a', 'm_a', 'c_1', 'shopify:store', 1, 'shopify.order.tag_add', 1, '{}', 'k', '{}', 'h', 1, 1, '{}', 9, 1, 2${values})`).bind(id).run()

it('adds the two columns and their index, nothing else, and leaves a stored row as it was', async () => {
  await applyD1Migrations(db, e.TEST_MIGRATIONS.filter(m => m.name < '0922_'))
  await insert('ac_0922')
  const [schemaBefore, columnsBefore] = [await schema(), await columns()]
  const row = () => db.prepare("SELECT * FROM outbox_actions WHERE id = 'ac_0922'").first()
  const before = await row()
  await applyD1Migrations(db, e.TEST_MIGRATIONS.filter(m => m.name.startsWith('0922_')))
  const others = (s: Awaited<ReturnType<typeof schema>>) => s.filter(x => x.name !== 'outbox_actions' && x.name !== 'outbox_actions_steps')
  expect(others(await schema())).toEqual(others(schemaBefore))
  expect(await columns()).toEqual([...columnsBefore, { name: 'group_id', type: 'TEXT', required: 0 }, { name: 'group_step', type: 'INTEGER', required: 0 }])
  expect(await row()).toEqual({ ...before, group_id: null, group_step: null })
  await insert('ac_1', ', group_id, group_step', ", 'ac_1', 1")
  await insert('ac_2', ', group_id, group_step', ", 'ac_1', 2")
  await expect(insert('ac_3', ', group_id, group_step', ", 'ac_1', 2")).rejects.toThrow(/UNIQUE/)
})

// 0945_today_fix_fixed on top of every earlier migration, on a database of its own. It would fail if a finished fix from
// before left Results, or if a reorder, held orders, an open fix or one that didn't finish read as finished.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const db = e.RESTORE_DB
const rows = async () => (await db.prepare('SELECT * FROM today_fixes ORDER BY id').all<Record<string, unknown>>()).results

it('gives a finished fix from before its close, and nothing else a time', async () => {
  await applyD1Migrations(db, e.TEST_MIGRATIONS.filter(m => m.name < '0945_'))
  await db.prepare("INSERT INTO members (id, kind, role, status, name, created_at_ms) VALUES ('m_0945', 'person', 'member', 'active', 'Invented Person', 0)").run()
  const fix = (id: string, outcome: string | null, line: string | null) => db.prepare(
    "INSERT INTO today_fixes (id, kind, item_id, chat_id, started_by, started_at_ms, closed_at_ms, outcome, line) VALUES (?, ?, 'p_1', ?, 'm_0945', 1, ?, ?, ?)").bind(id, id, `c_${id}`, outcome === null ? null : 50, outcome, line).run()
  const order = (id: string, finalAtMs: number) => db.prepare(
    `INSERT INTO outbox_actions (id, state, verdict, origin, via, asked_by, approver, chat_id, account_id, account_gen, operation, policy_rev, scope_json, scope_key, args_json, payload_hash,
       records, units, card_json, final_at_ms, expires_at_ms, created_at_ms, updated_at_ms)
     VALUES (?, 'sent', 'exact', 'chat', 'tool', 'm_0945', 'm_0945', ?, 'inhouse', 1, 'purchase_order.create', 1, '{}', 'k', '{}', 'h', 1, 1, '{}', ?, 9e15, 1, 1)`).bind(`ac_${id}`, `c_${id}`, finalAtMs).run()
  await fix('done', 'done', '1 change done.')
  await fix('held', 'done', '1 order on hold, not shipped. 1 other change done.')
  await fix('open', null, null)
  await fix('partly', 'partly', '1 of 2 done. 1 was declined.')
  await fix('reorder', 'done', '1 change done.')
  await order('reorder', 40)
  await fix('reordered_later', 'done', 'All 2 changes done.')
  await order('reordered_later', 60)
  const before = await rows()
  await applyD1Migrations(db, e.TEST_MIGRATIONS.filter(m => m.name.startsWith('0945_')))
  expect(await rows()).toEqual(before.map(r => ({ ...r, fixed_at_ms: r.id === 'done' || r.id === 'reordered_later' ? 50 : null })))
})

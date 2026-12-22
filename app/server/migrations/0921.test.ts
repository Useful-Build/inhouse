// 0921_notify_summary on top of every earlier migration, on a database of its own. Ways it can fail:
//  1. a channel already listed changes, or starts with the summary on;
//  2. two listed channels hold the summary's mark, or a removed one keeps the next from taking it.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const db = e.RESTORE_DB
const rows = async () => (await db.prepare('SELECT * FROM notify_channels ORDER BY channel_id').all<Record<string, unknown>>()).results

it('adds the mark, off for every channel, and lets one listed channel hold it', async () => {
  await applyD1Migrations(db, e.TEST_MIGRATIONS.filter(m => m.name < '0921_'))
  await db.batch(['C0TEST0001', 'C0TEST0002'].map((id, i) => db.prepare("INSERT INTO notify_channels (channel_id, name, alerts, added_by, added_at_ms) VALUES (?, ?, ?, 'm_system', 1)").bind(id, `c${i}`, i)))
  const before = await rows()
  await applyD1Migrations(db, e.TEST_MIGRATIONS.filter(m => m.name.startsWith('0921_')))
  expect(await rows()).toEqual(before.map(r => ({ ...r, summary: 0 })))

  const mark = (id: string) => db.prepare('UPDATE notify_channels SET summary = 1 WHERE channel_id = ?').bind(id).run()
  await mark('C0TEST0001')
  await expect(mark('C0TEST0002')).rejects.toThrow(/UNIQUE/)
  await db.prepare("UPDATE notify_channels SET removed_at_ms = 2 WHERE channel_id = 'C0TEST0001'").run()
  await mark('C0TEST0002')
})

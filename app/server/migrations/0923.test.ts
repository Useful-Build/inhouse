// 0923_slack_teammate on top of every earlier migration, on a database of its own. Ways it can fail:
//  1. Inhouse starts on in Slack, or can be on with no workspace;
//  2. one Slack account names two people, or one person two accounts;
//  3. a delivery's key can be kept twice.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const db = e.RESTORE_DB
const run = (sql: string) => db.prepare(sql).run()

it('starts off and empty, and holds one of each', async () => {
  await applyD1Migrations(db, e.TEST_MIGRATIONS.filter(m => m.name < '0924_'))
  expect(await db.prepare('SELECT COUNT(*) AS n FROM slack_settings').first('n')).toBe(0)
  await expect(run("INSERT INTO slack_settings (id, is_on, rev, updated_by, updated_at_ms) VALUES (1, 1, 1, 'm_system', 1)")).rejects.toThrow(/CHECK/)
  await run("INSERT INTO slack_settings (id, is_on, rev, updated_by, updated_at_ms) VALUES (1, 0, 1, 'm_system', 1)")
  await expect(run("INSERT INTO slack_settings (id, is_on, rev, updated_by, updated_at_ms) VALUES (2, 0, 1, 'm_system', 1)")).rejects.toThrow(/CHECK/)

  await run("INSERT INTO members (id, kind, role, status, created_at_ms) VALUES ('m_other', 'person', 'member', 'active', 1)")
  const link = (member: string, user: string) => run(`INSERT INTO slack_links (member_id, team_id, user_id, name, linked_at_ms) VALUES ('${member}', 'T1', '${user}', 'x', 1)`)
  await link('m_system', 'U1')
  await expect(link('m_system', 'U2')).rejects.toThrow(/UNIQUE/)
  await expect(link('m_other', 'U1')).rejects.toThrow(/UNIQUE/)

  await run("INSERT INTO slack_inbox (key, payload_json, received_at_ms) VALUES ('message:C1:1.1', '{}', 1)")
  await expect(run("INSERT INTO slack_inbox (key, payload_json, received_at_ms) VALUES ('message:C1:1.1', '{}', 2)")).rejects.toThrow(/UNIQUE/)
})

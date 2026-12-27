// 0955_tools_pause_index on top of every earlier migration, on a database of its own: one index and nothing else.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'
import { entriesOf } from '../testing/migration-kit.ts'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const db = e.RESTORE_DB
const schema = () => entriesOf(db)

it('adds the audit log pause index and nothing else', async () => {
  await applyD1Migrations(db, e.TEST_MIGRATIONS.filter(m => m.name < '0955_'))
  const before = await schema()
  await applyD1Migrations(db, e.TEST_MIGRATIONS.filter(m => m.name.startsWith('0955_')))
  const added = new Set(['audit_log_action_target'])
  const now = await schema()
  expect(now.filter(o => added.has(o.name)).map(o => o.type)).toEqual(['index'])
  expect(now.filter(o => !added.has(o.name))).toEqual(before)
})

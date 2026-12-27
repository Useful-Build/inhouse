// 0957_outbox_request_id on top of every earlier migration, on a database of its own: one column and nothing else.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'
import { entriesOf } from '../testing/migration-kit.ts'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const db = e.RESTORE_DB
const schema = () => entriesOf(db)
const columns = async () => (await db.prepare("SELECT name, type, \"notnull\", dflt_value FROM pragma_table_info('outbox_actions')").all()).results

it('adds the outbox row\'s request id, empty on older rows, and nothing else', async () => {
  await applyD1Migrations(db, e.TEST_MIGRATIONS.filter(m => m.name < '0957_'))
  const before = await schema()
  const had = await columns()
  await applyD1Migrations(db, e.TEST_MIGRATIONS.filter(m => m.name.startsWith('0957_')))
  expect(await columns()).toEqual([...had, { name: 'request_id', type: 'TEXT', notnull: 0, dflt_value: null }])
  const others = (all: Awaited<ReturnType<typeof schema>>) => all.filter(o => o.name !== 'outbox_actions')
  expect(others(await schema())).toEqual(others(before))
})

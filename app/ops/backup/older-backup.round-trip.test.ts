// A backup taken while a table was still read whole must restore after the table moved to pages.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'
import { SYSTEM_MEMBER_ID } from '../../server/db/ids.ts'
import { backupManifestKey } from '../../server/db/r2-keys.ts'
import { openStores } from '../../server/db/stores.ts'
import { seedBrand } from '../../server/seed/seed.ts'
import { backup } from './backup.ts'
import { restore } from './restore.ts'
import { TABLE_RULES } from './tables.ts'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const T = 1_800_000_000_000

it('restores a backup that read the now paged tables whole', async () => {
  await applyD1Migrations(e.RESTORE_DB, e.TEST_MIGRATIONS)
  await seedBrand(e.DB, openStores(e), T)
  const taken = await backup({ db: e.DB, bucket: e.FILES, nowMs: T + 1 })
  const paged = new Set(TABLE_RULES.filter(r => r.mode === 'paged').map(r => r.name))
  const old = { ...taken, tables: taken.tables.map(t => (paged.has(t.name) ? { ...t, mode: 'snapshot' as const, point: undefined, consistency: 'exact' as const } : t)) }
  await e.FILES.put(backupManifestKey(taken.backupId), JSON.stringify(old))
  const record = await restore({ bucket: e.FILES, target: e.RESTORE_DB, live: e.DB, backupId: taken.backupId, at: { actorId: SYSTEM_MEMBER_ID, requestId: 'req-old', nowMs: T + 2 } })
  expect(record).toMatchObject({ status: 'restored_unreconciled' })
  expect(record.d1.tables.every(t => t.verified)).toBe(true)
})

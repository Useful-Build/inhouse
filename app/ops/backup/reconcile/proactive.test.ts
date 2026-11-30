// Stage 1 M5-R (N71): a restore leaves Proactive mode off, through a real backup, restore, reconcile and confirm. The
// backup holds the switch on at epoch 5 with an Admin-set budget. Ways it can fail, written down first:
//  1. the restored database comes back with the switch on, or at the backup's epoch (a background row made before the
//     restore could then be claimed again once someone turns it on);
//  2. the step creates a gate row where none was (a missing row is off, N54: nothing seeds it);
//  3. the confirm turns it back on, or a re-run of the reconcile fails on the step's own write;
//  4. order: the step runs before the reconcile reaches step 4 (a reconcile stopped at the FTS rebuild changes nothing).
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, expect, it } from 'vitest'
import { SYSTEM_MEMBER_ID } from '../../../server/db/ids.ts'
import { openStores } from '../../../server/db/stores.ts'
import { seedBrand } from '../../../server/seed/seed.ts'
import { tables } from '../../tables/index.ts'
import { backup } from '../backup.ts'
import type { RestoreRecord } from '../manifest.ts'
import { restore } from '../restore.ts'
import { confirmRestore, reconcile } from './index.ts'
import { holdProactive } from './proactive.ts'
import { ftsStub } from './test-support.ts'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const T = 1_800_000_000_000
const B = T + 3_600_000
const at = (nowMs: number, actorId = SYSTEM_MEMBER_ID) => ({ actorId, requestId: `req-proactive-${nowMs}`, nowMs })
const registry = tables.filter(t => ['members', 'settings', 'support_grants', 'audit_log', 'photos/', 'backups/', 'restore/', 'deletion-log/'].includes(t.name))

let record: RestoreRecord
let ids: { admin: string; inhouse: string }
const gateOf = (db: D1Database) => db.prepare('SELECT enabled, epoch, budget_micro, budget_set_by FROM proactive_gate WHERE id = 1').first()
const deps = (fts = ftsStub()) => ({ bucket: e.FILES, target: e.RESTORE_DB, restoreId: record.restoreId, rebuildFts: fts.rebuildFts, at: at(B + 60), registry })

beforeAll(async () => {
  await applyD1Migrations(e.RESTORE_DB, e.TEST_MIGRATIONS)
  const seeded = await seedBrand(e.DB, openStores(e), T)
  ids = { admin: seeded.members.admin, inhouse: seeded.members.inhouse }
  // The step on a database with no gate row: it stays without one (failure 2).
  expect(await holdProactive(e.DB, { restoreId: 'rs_none', nowMs: T, actorId: SYSTEM_MEMBER_ID })).toEqual({ gate: 'absent' })
  expect(await gateOf(e.DB)).toBeNull()
  await e.DB.prepare(`INSERT INTO proactive_gate (id, enabled, epoch, budget_micro, budget_set_by, quiet_from, quiet_to, brief_at, rev, updated_by, updated_at_ms)
    VALUES (1, 1, 5, 100000000, ?, '20:00', '07:00', '07:30', 3, ?, ?)`).bind(ids.admin, ids.admin, T).run()
  const manifest = await backup({ db: e.DB, bucket: e.FILES, nowMs: B })
  record = await restore({ bucket: e.FILES, target: e.RESTORE_DB, live: e.DB, backupId: manifest.backupId, at: at(B + 50), durableObjects: [{ name: 'BrandAgent', recoveredAtMs: B }] })
  expect(record, record.reason).toMatchObject({ status: 'restored_unreconciled' })
  // The restored database is the backup's: on, at epoch 5.
  expect(await gateOf(e.RESTORE_DB)).toEqual({ enabled: 1, epoch: 5, budget_micro: 100_000_000, budget_set_by: ids.admin })
})

it('a reconcile stopped before step 4 leaves the gate as restored (failure 4)', async () => {
  expect(await reconcile(deps(ftsStub('failed')))).toMatchObject({ refused: expect.stringMatching(/^fts_rebuild_failed/) })
  expect(await gateOf(e.RESTORE_DB)).toMatchObject({ enabled: 1, epoch: 5 })
})

it('the reconcile turns it off and raises the epoch, keeping the budget an Admin set (failure 1)', async () => {
  const out = await reconcile(deps())
  if (!('ok' in out)) throw new Error(out.refused)
  expect(await gateOf(e.RESTORE_DB)).toEqual({ enabled: 0, epoch: 6, budget_micro: 100_000_000, budget_set_by: ids.admin })
  expect(await e.RESTORE_DB.prepare('SELECT rev, updated_by, updated_at_ms FROM proactive_gate WHERE id = 1').first()).toEqual({ rev: 4, updated_by: SYSTEM_MEMBER_ID, updated_at_ms: B + 60 })
  // The live database is untouched (the restore never writes it).
  expect(await gateOf(e.DB)).toMatchObject({ enabled: 1, epoch: 5 })
})

it('a re-run keeps it off; the confirm leaves it off (failure 3)', async () => {
  const again = await reconcile(deps())
  if (!('ok' in again)) throw new Error(again.refused)
  expect(await gateOf(e.RESTORE_DB)).toMatchObject({ enabled: 0, epoch: 7 })
  const confirmed = await confirmRestore({ bucket: e.FILES, target: e.RESTORE_DB, restoreId: record.restoreId, at: at(B + 70, ids.inhouse), approvedBy: ids.admin })
  expect(confirmed).toMatchObject({ ok: expect.anything() })
  expect(await gateOf(e.RESTORE_DB)).toMatchObject({ enabled: 0, epoch: 7 })
  // After the confirm the step changes nothing, and reads the gate as it is.
  expect(await holdProactive(e.RESTORE_DB, { restoreId: record.restoreId, nowMs: B + 80, actorId: SYSTEM_MEMBER_ID })).toEqual({ gate: 'off', epoch: 7 })
})

// Helpers for the reconcile's tests. Never imported by a job.
import { env } from 'cloudflare:workers'
import { restoreKey } from '../../../server/db/r2-keys.ts'
import { listAll } from '../../delete/r2.ts'
import type { RebuildDeps, RebuildResult } from '../fts/rebuild.ts'
import { readRecord } from './record.ts'

/** This release's migration names, as the runbook's operator hands them to `reconcile`. */
export const migrations = (env as Env & { TEST_MIGRATIONS: { name: string }[] }).TEST_MIGRATIONS.map(m => m.name)

/**
 * A stand-in for C1's `rebuildAfterRestore` (ops/backup/fts/rebuild.ts) where a test isn't about the indexes: refuses
 * unless the record is `restored_unreconciled`, writes an `fts.json` with `status`. `calls` counts its runs.
 * finish.test.ts runs the real one.
 */
export function ftsStub(status: 'rebuilt' | 'failed' = 'rebuilt') {
  const stub = {
    calls: 0,
    async rebuildFts(p: RebuildDeps): Promise<RebuildResult> {
      stub.calls++
      const { record } = await readRecord(p.bucket, p.restoreId)
      if (record.status !== 'restored_unreconciled') return { refused: `restore_status: ${record.status}` }
      const fts = { format: 1 as const, restoreId: p.restoreId, atMs: p.nowMs ?? 0, status, tables: [] }
      await p.bucket.put(restoreKey(p.restoreId, 'fts.json'), JSON.stringify(fts))
      return status === 'rebuilt' ? { ok: fts } : { failed: status }
    },
  }
  return stub
}

/** Deletes every object, the backup set included (a job's own `deleteKeys` refuses that one). */
export async function emptyBucket(bucket: R2Bucket): Promise<void> {
  const keys = (await listAll(bucket, '')).map(o => o.key)
  for (let i = 0; i < keys.length; i += 1000) await bucket.delete(keys.slice(i, i + 1000))
}

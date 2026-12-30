// Whether the image provider turned down the last picture tried for a reason of the account's, kept so that Settings and the
// Images skill's page can say it without a call of their own. It's a row of `settings` under a key the registry doesn't have:
// no settings route lists or writes it, and only the image maker does. It isn't anyone's change, so it has no audit line.
import { ImageRefusalSchema, type ImageRefusal } from '../../shared/contract/images.ts'
import { SYSTEM_MEMBER_ID, writeStamp } from '../db/ids.ts'
import { first, runBatch, stmt } from '../db/sql.ts'
import type { EgressRpc } from '../egress/deps.ts'

export const IMAGE_REFUSAL_KEY = 'internal:image_refusal'

/** The refusal that stands, or null. */
export async function imageRefusal(db: D1Database): Promise<ImageRefusal | null> {
  const row = await first<{ value_json: string }>(db, stmt("SELECT value_json FROM settings WHERE owner = 'brand' AND key = ?", IMAGE_REFUSAL_KEY))
  return row === null ? null : ImageRefusalSchema.nullable().parse(JSON.parse(row.value_json))
}

/** Keeps this refusal, or with null takes back the one that stood. Open tabs are told only when that changed something. */
export async function noteImageRefusal(refusal: ImageRefusal | null, d: { db: D1Database; rpc: Pick<EgressRpc, 'listsChanged'>; nowMs: number }): Promise<void> {
  const json = JSON.stringify(refusal)
  const by = [d.nowMs, SYSTEM_MEMBER_ID, writeStamp('image-refusal')] as const
  const change = refusal === null
    ? stmt("UPDATE settings SET value_json = ?, updated_at_ms = ?, updated_by = ?, req_id = ?, rev = rev + 1 WHERE owner = 'brand' AND key = ? AND value_json <> 'null'", json, ...by, IMAGE_REFUSAL_KEY)
    : stmt(
      `INSERT INTO settings (owner, key, value_json, rev, updated_at_ms, updated_by, req_id) VALUES ('brand', ?, ?, 1, ?, ?, ?)
       ON CONFLICT (owner, key) DO UPDATE SET value_json = excluded.value_json, rev = rev + 1, updated_at_ms = excluded.updated_at_ms,
         updated_by = excluded.updated_by, req_id = excluded.req_id WHERE value_json <> excluded.value_json`,
      IMAGE_REFUSAL_KEY, json, ...by,
    )
  const [result] = await runBatch(d.db, [change])
  if (result.meta.changes > 0) await d.rpc.listsChanged(['meta'], null)
}

// The brand's logo: bytes in R2 under `brand-logo/<version>`, a new random version on every upload, the version in a row
// of `settings` under a key the registry doesn't have (as images/refusal.ts keeps its own): no settings route lists or
// writes it, only this store does. The order is the member photo's (photos.ts): the new object first, then one D1 batch
// (the version and its `logo.changed` line); a batch that changes nothing or fails takes the new object back; once it
// commits, the old object goes (best effort, logged). The row changes only at the `rev` read before, so two uploads at once
// leave no orphan, and only while its writer is still an active Admin.
import { auditInsert } from './audit.ts'
import type { AuditHook } from './audit.ts'
import { writeStamp } from './ids.ts'
import type { At } from './members.ts'
import type { PhotoType } from './photo-bytes.ts'
import type { PhotoFiles } from './photos.ts'
import { brandLogoKey } from './r2-keys.ts'
import { BRAND_OWNER, BRAND_WRITER } from './settings.ts'
import { first, runBatch, stmt, storage } from './sql.ts'

export const BRAND_LOGO_SETTING = 'internal:brand_logo'

/** The Worker's URL for a version of the logo (null: none): a replaced logo gets a new one, so no cache shows the old picture. */
export const brandLogoUrl = (version: string | null): string | null => (version === null ? null : `/api/brand/logo?v=${version}`)

/** `conflict`: another upload or removal landed first, and the version it left. `not_admin`: the writer stopped being an active Admin. */
export type LogoWrite = { version: string | null } | { conflict: string | null } | { refused: 'not_admin' }

export interface BrandLogoStoreDeps {
  db: D1Database
  files: PhotoFiles
  hook?: AuditHook
  /** Tests only: runs just before the D1 batch (to fail it, or to win a race against it). */
  beforeBatch?: () => Promise<void>
}

export function brandLogoStore({ db, files, hook = s => s, beforeBatch }: BrandLogoStoreDeps) {
  const read = async (): Promise<{ version: string | null; rev: number }> => {
    const row = await first<{ value_json: string; rev: number }>(db, stmt('SELECT value_json, rev FROM settings WHERE owner = ? AND key = ?', BRAND_OWNER, BRAND_LOGO_SETTING))
    return row === null ? { version: null, rev: 0 } : { version: JSON.parse(row.value_json) as string | null, rev: row.rev }
  }
  const drop = (version: string) => storage('R2', () => files.delete(brandLogoKey(version)))
  const dropOld = async (version: string) => {
    try {
      await drop(version)
    } catch (err) {
      console.error({ event: 'brand_logo_old_delete_failed', key: brandLogoKey(version), error: err instanceof Error ? err.name : 'unknown' })
    }
  }
  /** The row and its line in one batch: whether this write changed the row. */
  const write = async (version: string | null, rev: number, args: Parameters<typeof auditInsert>[0]['args'], at: At): Promise<boolean> => {
    await beforeBatch?.()
    const stamp = writeStamp(at.requestId)
    const [change] = await runBatch(db, [
      stmt(
        `INSERT INTO settings (owner, key, value_json, rev, updated_at_ms, updated_by, req_id)
         SELECT ?, ?, ?, 1, ?, bw.id, ? FROM members bw WHERE bw.id = ? AND ${BRAND_WRITER}
         ON CONFLICT (owner, key) DO UPDATE SET value_json = excluded.value_json, rev = rev + 1, updated_at_ms = excluded.updated_at_ms,
           updated_by = excluded.updated_by, req_id = excluded.req_id WHERE rev = ?`,
        BRAND_OWNER, BRAND_LOGO_SETTING, JSON.stringify(version), at.nowMs, stamp, at.actorId, rev,
      ),
      hook(auditInsert(
        { atMs: at.nowMs, actorId: at.actorId, args, target: { kind: 'setting', id: BRAND_LOGO_SETTING }, requestId: at.requestId },
        { table: 'settings', where: 'owner = ? AND key = ?', params: [BRAND_OWNER, BRAND_LOGO_SETTING], stamp },
      )),
    ])
    return change.meta.changes > 0
  }
  const mayWrite = async (actorId: string): Promise<boolean> =>
    (await first(db, stmt(`SELECT 1 AS one FROM members bw WHERE bw.id = ? AND ${BRAND_WRITER}`, actorId))) !== null
  /** Why a write changed nothing. */
  const whyNot = async (actorId: string): Promise<LogoWrite> =>
    (await mayWrite(actorId)) ? { conflict: (await read()).version } : { refused: 'not_admin' }

  return {
    version: async (): Promise<string | null> => (await read()).version,

    async set(input: { bytes: Uint8Array; type: PhotoType }, at: At): Promise<LogoWrite> {
      const before = await read()
      const version = crypto.randomUUID().replaceAll('-', '')
      await storage('R2', () => files.put(brandLogoKey(version), input.bytes, { httpMetadata: { contentType: input.type } }))
      let changed: boolean
      try {
        changed = await write(version, before.rev, { action: 'logo.changed', type: input.type, size: input.bytes.byteLength }, at)
      } catch (err) {
        // The batch may have committed before the error reached us: the new object goes only once the row is known not to
        // name it (a row that can't be read keeps it: an orphan beats a logo that is gone).
        const now = await read().catch(() => undefined)
        if (now === undefined) throw err
        if (now.version !== version) { await drop(version); throw err }
        changed = true
      }
      if (!changed) {
        await drop(version)
        return whyNot(at.actorId)
      }
      if (before.version !== null) await dropOld(before.version)
      return { version }
    },

    /** Also when there was none: nothing changes, nothing is logged. */
    async remove(at: At): Promise<LogoWrite> {
      if (!(await mayWrite(at.actorId))) return { refused: 'not_admin' }
      const before = await read()
      if (before.version === null) return { version: null }
      let changed: boolean
      try {
        changed = await write(null, before.rev, { action: 'logo.removed' }, at)
      } catch (err) {
        // As in `set`, the batch may have committed: a row that names no logo says it did.
        const now = await read().catch(() => undefined)
        if (now === undefined || now.version !== null) throw err
        changed = true
      }
      if (!changed) return whyNot(at.actorId)
      await dropOld(before.version)
      return { version: null }
    },

    /** The bytes and the type recorded at upload, or null. */
    async get(): Promise<{ body: ReadableStream; type: string } | null> {
      const { version } = await read()
      if (version === null) return null
      const object = await storage('R2', () => files.get(brandLogoKey(version)))
      if (!object) return null
      const type = object.httpMetadata?.contentType
      if (!type) throw new Error('get: logo stored without a type')
      return { body: object.body, type }
    },
  }
}

export type BrandLogoStore = ReturnType<typeof brandLogoStore>

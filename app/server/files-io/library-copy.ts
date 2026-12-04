// Stage 2 S-38 (PR-12): `library_get`'s copy of a Library file into a chat, as an attachment (an `input` row at
// `inputs/<fileId>-<name>`). Three steps, each guarded in one statement, so racing calls, a delete and the caps can't slip
// between a check and a write:
//  1. reserve: one conditional insert of a `pending` input row, only while the chat is live, the source is still listed
//     at the revision the tool checked (files/store.ts `STILL_LIVE_SQL`), no current copy of the same file (its name and
//     bytes) is saved or being made, and the chat stays within the caps: `COPY_MAX_INPUTS` current inputs, and its
//     current files' bytes with this one within `FILE_CAPS.maxRestoreBytes` (what a run can bring in);
//  2. bytes: streamed from the source's object to the row's own key through files-io/bytes.ts (the type from the bytes,
//     the size caps attachments get, S-16's text cap included, the source's SHA-256 checked before the last byte is written);
//  3. publish: the row turns `saved` only while the chat and the source still hold and no other copy of the file was
//     saved first; otherwise the row and its object go, so a copy that loses leaves nothing behind.
// A pending row whose Worker died is the orphan sweep's (orphan-sweep.ts takes pending rows of either kind, and their
// objects); past `COPY_STALE_MS` it no longer holds the file's place, and step 3 still keeps one saved copy.
import { chatFileKey } from '../db/r2-keys.ts'
import type { KeyedBucket } from '../db/r2-keys.ts'
import { first, runBatch, stmt } from '../db/sql.ts'
import { STILL_LIVE_SQL } from '../files/store.ts'
import type { LibraryRow } from '../files/store.ts'
import { newFileId, streamFile } from './bytes.ts'
import type { FileRefusal } from './bytes.ts'
import { FILE_CAPS, TEXT_READ_MAX_BYTES } from './caps.ts'

/** The most current attachments a chat may hold for a copy to be added (Library copies and uploads alike). */
export const COPY_MAX_INPUTS = 100
/** How long a copy being made holds its file's place: past it, a new copy may start (its Worker likely died). */
export const COPY_STALE_MS = 5 * 60_000

export type CopyRefusal = 'not_found' | 'chat_gone' | 'chat_full' | 'in_progress' | FileRefusal
export type CopyOutcome = { path: string; contentType: string; bytes: number; reused: boolean } | { refused: CopyRefusal }
export type CopySource = Pick<LibraryRow, 'id' | 'source' | 'rev' | 'content_type' | 'bytes' | 'sha256'>

export interface CopyDeps {
  db: D1Database
  bucket: Pick<KeyedBucket, 'put' | 'delete'>
  /** The source's bytes with their stored size, or null when R2 has none. */
  read: () => Promise<{ body: ReadableStream; size: number } | null>
}

const CHAT_LIVE = 'EXISTS (SELECT 1 FROM chats WHERE id = ? AND deleted_at_ms IS NULL)'
const SAME_FILE = "SELECT path, content_type, bytes FROM chat_files WHERE chat_id = ? AND kind = 'input' AND name = ? AND sha256 = ? AND replaced_at_ms IS NULL"

/** Copies `source` into the chat as `name` (already route 39's name), or answers the copy it already has. */
export async function copyIntoChat(d: CopyDeps, c: { chatId: string; name: string; source: CopySource; createdBy: string; nowMs: number }): Promise<CopyOutcome> {
  const { db } = d
  const s = c.source
  const still = [s.id, s.source, s.rev] as const
  const same = [c.chatId, c.name, s.sha256] as const
  const fresh = c.nowMs - COPY_STALE_MS
  const savedCopy = async (): Promise<CopyOutcome | null> => {
    const r = await first<{ path: string; content_type: string; bytes: number }>(db, stmt(`${SAME_FILE} AND state = 'saved' ORDER BY created_at_ms DESC, id DESC LIMIT 1`, ...same))
    return r ? { path: r.path, contentType: r.content_type, bytes: r.bytes, reused: true } : null
  }
  const holds = async (sql: string, ...params: (string | number)[]) => (await first<{ ok: number }>(db, stmt(`SELECT ${sql} AS ok`, ...params)))?.ok === 1

  const had = await savedCopy()
  if (had) return had

  const id = newFileId()
  const r2Key = chatFileKey(c.chatId, id)
  const path = `inputs/${id}-${c.name}`
  const [r] = await runBatch(db, [stmt(
    `INSERT INTO chat_files (id, chat_id, kind, path, name, content_type, bytes, sha256, r2_key, state, turn_id, created_by, created_at_ms)
     SELECT ?, ?, 'input', ?, ?, ?, ?, ?, ?, 'pending', NULL, ?, ?
     WHERE ${CHAT_LIVE} AND ${STILL_LIVE_SQL}
       AND NOT EXISTS (${SAME_FILE} AND (state = 'saved' OR created_at_ms > ?))
       AND (SELECT COUNT(*) FROM chat_files WHERE chat_id = ? AND kind = 'input' AND replaced_at_ms IS NULL AND (state = 'saved' OR created_at_ms > ?)) < ?
       AND (SELECT COALESCE(SUM(bytes), 0) FROM chat_files WHERE chat_id = ? AND replaced_at_ms IS NULL
             AND (state = 'saved' OR (kind = 'input' AND created_at_ms > ?))) + ? <= ?`,
    id, c.chatId, path, c.name, s.content_type, s.bytes, s.sha256, r2Key, c.createdBy, c.nowMs,
    c.chatId, ...still,
    ...same, fresh,
    c.chatId, fresh, COPY_MAX_INPUTS,
    c.chatId, fresh, s.bytes, FILE_CAPS.maxRestoreBytes,
  )])
  if ((r?.meta.changes ?? 0) !== 1) {
    // Why it wasn't reserved, read after the fact (the words only: the insert above decided).
    if (!(await holds(CHAT_LIVE, c.chatId))) return { refused: 'chat_gone' }
    const won = await savedCopy()
    if (won) return won
    if (await holds(`EXISTS (${SAME_FILE} AND state = 'pending' AND created_at_ms > ?)`, ...same, fresh)) return { refused: 'in_progress' }
    if (!(await holds(STILL_LIVE_SQL, ...still))) return { refused: 'not_found' }
    return { refused: 'chat_full' }
  }

  let kept = false
  try {
    const o = await d.read()
    if (!o) return { refused: 'not_found' }
    const request = new Request('https://library.invalid/copy', { method: 'POST', headers: { 'Content-Length': String(o.size) }, body: o.body })
    const saved = await streamFile(request, c.name, {
      max: FILE_CAPS.maxFileBytes,
      textMax: TEXT_READ_MAX_BYTES,
      sha256: s.sha256,
      put: (body, contentType) => d.bucket.put(r2Key, body, { sha256: s.sha256, httpMetadata: { contentType } }),
    })
    if ('refused' in saved) return saved
    if ('failed' in saved) throw saved.failed
    const [p] = await runBatch(db, [stmt(
      `UPDATE chat_files SET state = 'saved', content_type = ?, bytes = ? WHERE id = ? AND state = 'pending'
         AND ${CHAT_LIVE} AND ${STILL_LIVE_SQL} AND NOT EXISTS (${SAME_FILE} AND state = 'saved')`,
      saved.contentType, saved.bytes, id, c.chatId, ...still, ...same,
    )])
    if ((p?.meta.changes ?? 0) === 1) {
      kept = true
      return { path, contentType: saved.contentType, bytes: saved.bytes, reused: false }
    }
    const won = await savedCopy()
    if (won) return won
    return { refused: (await holds(CHAT_LIVE, c.chatId)) ? 'not_found' : 'chat_gone' }
  } finally {
    if (!kept) {
      // The row first (only while still pending), then its object: nothing names a key whose row is gone.
      await runBatch(db, [stmt("DELETE FROM chat_files WHERE id = ? AND state = 'pending'", id)])
      await d.bucket.delete(r2Key)
    }
  }
}

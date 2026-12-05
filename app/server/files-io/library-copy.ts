// Stage 2 S-38 (PR-12): `library_get`'s copy of a Library file into a chat, as an attachment (an `input` row at
// `inputs/<fileId>-<name>`). Three steps, each guarded in one statement, so racing calls, a delete and the caps can't slip
// between a check and a write:
//  1. reserve: one conditional insert of a `pending` input row, only while the chat is live, the source is still listed
//     at the revision the tool checked (files/store.ts `STILL_LIVE_SQL`), no current copy of the same file (its name and
//     bytes) is saved or being made, and the chat stays within the caps: `COPY_MAX_INPUTS` current inputs, and its
//     current files' bytes with this one within `FILE_CAPS.maxRestoreBytes` (what a run can bring in);
//  2. bytes: streamed from the source's object to the row's own key through files-io/bytes.ts (the type from the bytes,
//     the size caps attachments get, S-16's text cap included, the source's SHA-256 checked before the last byte is written).
//     An HTML or SVG file (S-20) goes through its markup path with `exact`: a Library file is kept as its save made it safe
//     (HTML stamped, SVG cleaned, a fixed point of shared/files/safe-markup.ts), so the copy is those same bytes under the
//     source's hash, and a source that isn't already safe is refused (`type_not_allowed`), never changed under that hash;
//  3. publish: the row turns `saved` only while the chat and the source still hold, no other copy of the file was saved
//     first and the chat still has room for the bytes as streamed (an upload may have landed meanwhile); otherwise the
//     row goes, and its object once no row names it, so a copy that loses leaves nothing behind. A publish whose reply
//     was lost is read back from its row: a saved row keeps its object, whatever the error said.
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
import { safeError } from '../safe-error.ts'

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
  // The chat's room for this copy of `bytes`: its other current attachments (a copy being made counts) under the count
  // cap, and its other current files' bytes with these within what a run can bring in. Checked again at the publish, with
  // the bytes as streamed, so an upload that landed meanwhile can't take the copy past either cap.
  const ROOM = `(SELECT COUNT(*) FROM chat_files WHERE chat_id = ? AND kind = 'input' AND replaced_at_ms IS NULL AND id <> ? AND (state = 'saved' OR created_at_ms > ?)) < ?
       AND (SELECT COALESCE(SUM(bytes), 0) FROM chat_files WHERE chat_id = ? AND replaced_at_ms IS NULL AND id <> ?
             AND (state = 'saved' OR (kind = 'input' AND created_at_ms > ?))) + ? <= ?`
  const room = (bytes: number) => [c.chatId, id, fresh, COPY_MAX_INPUTS, c.chatId, id, fresh, bytes, FILE_CAPS.maxRestoreBytes] as const
  /** Why a reserve or publish changed nothing, read after the fact (the words only: the guarded write decided). */
  const why = async (bytes: number): Promise<CopyOutcome> => {
    if (!(await holds(CHAT_LIVE, c.chatId))) return { refused: 'chat_gone' }
    const won = await savedCopy()
    if (won) return won
    if (!(await holds(STILL_LIVE_SQL, ...still))) return { refused: 'not_found' }
    // A cap refusal is the lasting reason, so it is said even while another copy of the file is being made (that call's
    // answer won't make room); only a chat with room is told to wait for the copy in progress.
    if (!(await holds(ROOM, ...room(bytes)))) return { refused: 'chat_full' }
    if (await holds(`EXISTS (${SAME_FILE} AND state = 'pending' AND id <> ? AND created_at_ms > ?)`, ...same, id, fresh)) return { refused: 'in_progress' }
    return { refused: 'chat_full' }
  }
  const [r] = await runBatch(db, [stmt(
    `INSERT INTO chat_files (id, chat_id, kind, path, name, content_type, bytes, sha256, r2_key, state, turn_id, created_by, created_at_ms)
     SELECT ?, ?, 'input', ?, ?, ?, ?, ?, ?, 'pending', NULL, ?, ?
     WHERE ${CHAT_LIVE} AND ${STILL_LIVE_SQL}
       AND NOT EXISTS (${SAME_FILE} AND (state = 'saved' OR created_at_ms > ?))
       AND ${ROOM}`,
    id, c.chatId, path, c.name, s.content_type, s.bytes, s.sha256, r2Key, c.createdBy, c.nowMs,
    c.chatId, ...still,
    ...same, fresh,
    ...room(s.bytes),
  )])
  if ((r?.meta.changes ?? 0) !== 1) return why(s.bytes)

  const savedRow = async () => (await first<{ state: string }>(db, stmt('SELECT state FROM chat_files WHERE id = ?', id)))?.state === 'saved'
  let published = false
  try {
    const o = await d.read()
    if (!o) return { refused: 'not_found' }
    const request = new Request('https://library.invalid/copy', { method: 'POST', headers: { 'Content-Length': String(o.size) }, body: o.body })
    const saved = await streamFile(request, c.name, {
      max: FILE_CAPS.maxFileBytes,
      textMax: TEXT_READ_MAX_BYTES,
      sha256: s.sha256,
      // HTML and SVG: kept only when already safe, so the copy is the source's bytes and hash (see step 2 above).
      exact: true,
      put: (body, contentType) => d.bucket.put(r2Key, body, { sha256: s.sha256, httpMetadata: { contentType } }),
    })
    if ('refused' in saved) return saved
    if ('failed' in saved) throw saved.failed
    const publish = stmt(
      `UPDATE chat_files SET state = 'saved', content_type = ?, bytes = ? WHERE id = ? AND state = 'pending'
         AND ${CHAT_LIVE} AND ${STILL_LIVE_SQL} AND NOT EXISTS (${SAME_FILE} AND state = 'saved') AND ${ROOM}`,
      saved.contentType, saved.bytes, id, c.chatId, ...still, ...same, ...room(saved.bytes),
    )
    published = await runBatch(db, [publish]).then(
      ([p]) => (p?.meta.changes ?? 0) === 1,
      // The reply was lost, but D1 may have committed the write: the row says which (egress/files.ts's rule).
      async (e: unknown) => {
        if (await savedRow()) return true
        throw e
      },
    )
    if (published) return { path, contentType: saved.contentType, bytes: saved.bytes, reused: false }
    return why(saved.bytes)
  } finally {
    if (!published) await cleanUp()
  }

  /**
   * A copy that didn't publish: its row goes (only while still pending), and its object only once no row names its key.
   * A saved row (a publish whose reply was lost) keeps its object; anything unsure is the orphan sweep's (a pending row
   * past its window, an object no row names). Never thrown in place of the tool's own answer.
   */
  async function cleanUp(): Promise<void> {
    try {
      await runBatch(db, [stmt("DELETE FROM chat_files WHERE id = ? AND state = 'pending'", id)])
      if ((await first<{ state: string }>(db, stmt('SELECT state FROM chat_files WHERE id = ?', id))) === null) await d.bucket.delete(r2Key)
    } catch (e) {
      console.log({ event: 'library_copy_cleanup_failed', error: safeError(e) })
    }
  }
}

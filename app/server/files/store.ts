// The Library's store slot. It reads `chat_files` (never writes it) and owns
// `library_uploads`, `library_marks` (0240) and the R2 prefix `library/`.
//
// What the Library lists (BD11), and so the only ids any Library route resolves:
// - a chat's current saved output: `kind = 'output'`, `state = 'saved'`, `replaced_at_ms IS NULL` (its chat may be
//   deleted: what a chat makes is the team's, OC 2);
// - a saved team upload.
// The lists and the search leave out a draft (`pick = 0`: a picture the agent made on the way to its answer's results). It
// stays with its task, so a read by id, the trash and a restore know it as any other.
// An input, a pending or superseded output, a pending upload, a transcript (R2 `sessions/`, never in D1) or an unknown id
// resolves to nothing, so every route answers 404 for it.
//
// Writes: every change, its audit line and its Activity lines (each guarded on this write's stamp) go in one `DB.batch`. A delete or restore of several files is one batch whose
// every statement carries the same predicate over all its files ("each is still at the revision the request sent, or
// already at the next one with this write's stamp"). The predicate holds for the whole batch iff it held at its start,
// so a stale revision anywhere (another writer got in first) makes every statement match nothing and the batch changes
// nothing; a first mark is `INSERT ... ON CONFLICT(file_id) DO NOTHING` under the same predicate (never `OR REPLACE`).
import { AuditArgsSchema } from '../../shared/contract/audit.ts'
import type { AuditArgs, LibraryTypeSchema } from '../../shared/contract/audit.ts'
import type { z } from 'zod'
import { recordActivity } from '../activity/store.ts'
import type { ActivityGuard } from '../activity/store.ts'
import type { ActivityTemplateId } from '../activity/templates.ts'
import { SYSTEM_MEMBER_ID, writeStamp } from '../db/ids.ts'
import { libraryKey, smallPictureKey } from '../db/r2-keys.ts'
import type { KeyedBucket } from '../db/r2-keys.ts'
import { all, first, storage, stmt } from '../db/sql.ts'
import { newFileId, streamFile } from '../files-io/bytes.ts'
import type { FileRefusal } from '../files-io/bytes.ts'
import { FILE_CAPS, TEXT_READ_MAX_BYTES } from '../files-io/caps.ts'
import { TEXT_PREVIEW_MAX, TEXT_PREVIEW_TYPES, completeUtf8 } from './kinds.ts'
import { hasSmallPicture, smallPicture } from './small-picture.ts'
import { safeError } from '../safe-error.ts'

/** One listed file, from either source, with what its card needs. */
export interface LibraryRow {
  source: 'chat' | 'upload'
  id: string
  name: string
  content_type: string
  bytes: number
  at_ms: number
  r2_key: string
  /** A chat output's chat, its owner, title and whether it's deleted; null on an upload. */
  chat_id: string | null
  owner_id: string | null
  chat_title: string | null
  chat_deleted: 0 | 1 | null
  /** The routine whose run made the file, by its name now; null on any other file. */
  routine_name: string | null
  /** An upload's uploader; null on a chat output. */
  created_by: string | null
  /** The chat owner's (an output) or uploader's (an upload) current name; null for a former member. */
  person_name: string | null
  /** The SHA-256 (hex) of the file's bytes, as its row keeps it. */
  sha256: string
  /** The file's revision: its mark's, else 1. */
  rev: number
  deleted_at_ms: number | null
}

/** Rows `find` reads per batch. */
const FIND_BATCH = 200
/** The newest files a word search reads; past it the answer says it stopped. */
export const FIND_SCAN_MAX = 2_000

/** Who acts: the member, the request (for the write's stamp) and the request's one clock. */
export interface At {
  actorId: string
  requestId: string
  nowMs: number
}

/**
 * A file a task made once it had read a customer's details: at or after the access log's first line for its chat
 * (db/customer-reads.ts). The Library is the whole team's, and what that task holds stays in the chat that asked.
 */
const KEPT_APART = 'EXISTS (SELECT 1 FROM customer_data_reads r WHERE r.chat_id = f.chat_id AND r.at_ms <= f.created_at_ms)'
/**
 * Who still reads such a file by its id: the person whose chat made it, while that chat stands (route 41's rule), so
 * their own chat can show it, or that chat's own task, so it can work on what it made. One `?` each. No one else, and
 * no list, search or copy.
 */
const OWN = { person: 'c.owner_id = ? AND c.deleted_at_ms IS NULL', chat: 'f.chat_id = ?' } as const
export type OwnReader = { person: string } | { chat: string }

/**
 * The listed chat outputs in `from`, which joins `chat_files f`, `chats c` and `library_marks m`. Members' names only
 * while they have one (a pseudonymised member has none). An output of a chat the system owns (`m_system`) is a routine run's.
 * `seen` holds a file kept apart out of the list, unless a by-id read names who may still have it.
 */
const outputs = (from: string, seen = `NOT ${KEPT_APART}`) => `
  SELECT 'chat' AS source, f.id AS id, f.name AS name, f.content_type AS content_type, f.bytes AS bytes,
    f.created_at_ms AS at_ms, f.r2_key AS r2_key, f.chat_id AS chat_id, c.owner_id AS owner_id, COALESCE(c.custom_title, c.title) AS chat_title,
    CASE WHEN c.deleted_at_ms IS NULL THEN 0 ELSE 1 END AS chat_deleted,
    CASE WHEN c.owner_id = '${SYSTEM_MEMBER_ID}' THEN (SELECT r.name FROM routine_slots s JOIN routines r ON r.id = s.routine_id WHERE s.chat_id = f.chat_id LIMIT 1) END AS routine_name,
    NULL AS created_by,
    (SELECT p.name FROM members p WHERE p.id = c.owner_id AND p.pseudonymised_at_ms IS NULL) AS person_name, f.sha256 AS sha256,
    COALESCE(m.rev, 1) AS rev, m.deleted_at_ms AS deleted_at_ms
  FROM ${from}
  WHERE f.kind = 'output' AND f.state = 'saved' AND f.replaced_at_ms IS NULL AND ${seen}`
/** The listed team uploads in `from`, which joins `library_uploads u` and `library_marks m`: the same columns. */
const uploads = (from: string) => `
  SELECT 'upload' AS source, u.id AS id, u.name AS name, u.content_type AS content_type, u.bytes AS bytes,
    u.created_at_ms AS at_ms, u.r2_key AS r2_key, NULL AS chat_id, NULL AS owner_id, NULL AS chat_title,
    NULL AS chat_deleted, NULL AS routine_name, u.created_by AS created_by,
    (SELECT p.name FROM members p WHERE p.id = u.created_by AND p.pseudonymised_at_ms IS NULL) AS person_name, u.sha256 AS sha256,
    COALESCE(m.rev, 1) AS rev, m.deleted_at_ms AS deleted_at_ms
  FROM ${from}
  WHERE u.state = 'saved'`
// `CROSS JOIN` keeps SQLite reading the first table first (https://www.sqlite.org/optoverview.html, "manual control of
// query plans using CROSS JOIN"): a page's order comes from that table's index.
const CHAT_FROM = "chat_files f CROSS JOIN chats c ON c.id = f.chat_id LEFT JOIN library_marks m ON m.file_id = f.id AND m.source = 'chat'"
const LISTED_CHAT = outputs(CHAT_FROM)
/** A chat's outputs less its drafts: what a list shows. */
const LISTED_RESULTS = `${LISTED_CHAT} AND f.pick IS NOT 0`
const LISTED_UPLOADS = uploads("library_uploads u LEFT JOIN library_marks m ON m.file_id = u.id AND m.source = 'upload'")
/** The listed files as one table. `?` slots: none. */
const LISTED = `${LISTED_CHAT} UNION ALL ${LISTED_UPLOADS}`
/** The same, less the drafts: what a search reads. */
const SEARCHED = `${LISTED_RESULTS} UNION ALL ${LISTED_UPLOADS}`
/** The listed files and the ones kept apart that this reader still has, as one table. `?` slots: the reader. */
const readableBy = (own: keyof typeof OWN) => `${outputs(CHAT_FROM, `(NOT ${KEPT_APART} OR (${OWN[own]}))`)} UNION ALL ${LISTED_UPLOADS}`

/**
 * A page of the live files, or of the deleted ones: `?1` and `?2` are the cursor's time and id, `?3` the limit. Each
 * half stops at the limit by itself, off an index in the page's own order (0240, 0951), so a page reads about a page of
 * rows however many files the brand has. The plans are pinned in store.test.ts.
 */
const half = (listed: string, only: string, atMs: string, id: string) =>
  `SELECT * FROM (${listed} AND ${only} AND (${atMs}, ${id}) < (?1, ?2) ORDER BY ${atMs} DESC, ${id} DESC LIMIT ?3)`
const LIVE = 'm.deleted_at_ms IS NULL'
const LIVE_PAGE = `${half(LISTED_RESULTS, LIVE, 'f.created_at_ms', 'f.id')} UNION ALL ${half(LISTED_UPLOADS, LIVE, 'u.created_at_ms', 'u.id')}
  ORDER BY at_ms DESC, id DESC LIMIT ?3`
const DELETED_CHAT = outputs('library_marks m CROSS JOIN chat_files f ON f.id = m.file_id CROSS JOIN chats c ON c.id = f.chat_id')
const DELETED_UPLOADS = uploads('library_marks m CROSS JOIN library_uploads u ON u.id = m.file_id')
const gone = (source: LibraryRow['source']) => `m.source = '${source}' AND m.deleted_at_ms IS NOT NULL`
const DELETED_PAGE = `${half(DELETED_CHAT, gone('chat'), 'm.deleted_at_ms', 'm.file_id')} UNION ALL ${half(DELETED_UPLOADS, gone('upload'), 'm.deleted_at_ms', 'm.file_id')}
  ORDER BY deleted_at_ms DESC, id DESC LIMIT ?3`
/** The first page's cursor: past every time there is. */
const START = { atMs: Number.MAX_SAFE_INTEGER, id: '' }

/**
 * Holds while a file is still what `live` returned: listed, not deleted, at the same revision (a copy into a chat is
 * reserved and published only then, so a file deleted, restored or superseded during the copy never lands). Three
 * parameters: the id, the source and the revision.
 */
export const STILL_LIVE_SQL = `EXISTS (SELECT 1 FROM (${LISTED}) l WHERE l.id = ? AND l.source = ? AND l.rev = ? AND l.deleted_at_ms IS NULL)`

/** One changed file of a delete or restore: its id, source, the revision it was at and whether it has a mark (a mark starts at 2). */
interface Change {
  id: string
  source: 'chat' | 'upload'
  rev: number
  marked: boolean
}

/**
 * The batch's predicate (see the header): every file the request names, the ones it won't change included, is at its
 * revision (no mark yet, for one at 1 with none) or at the next one stamped by this write. Two parameters: the files as
 * JSON, the stamp; then their count.
 */
const STILL_AT = `(SELECT COUNT(*) FROM json_each(?) j LEFT JOIN library_marks k ON k.file_id = json_extract(j.value, '$.id')
  WHERE (k.file_id IS NULL AND json_extract(j.value, '$.marked') = 0)
     OR (k.rev = json_extract(j.value, '$.rev') AND json_extract(j.value, '$.marked') = 1)
     OR (k.rev = json_extract(j.value, '$.rev') + 1 AND k.req_id = ?)) = ?`

export type WriteOutcome = { ok: LibraryRow[] } | { not_found: true } | { conflict: LibraryRow[] }

export function libraryStore({ db, bucket, images }: { db: D1Database; bucket: Pick<KeyedBucket, 'put' | 'get' | 'delete'>; images?: ImagesBinding }) {
  /** The listed files with these ids (deleted or not), by id; with a reader, the ones kept apart that are theirs too. */
  async function resolve(ids: readonly string[], reader?: OwnReader): Promise<Map<string, LibraryRow>> {
    if (ids.length === 0) return new Map()
    const among = 'WHERE id IN (SELECT value FROM json_each(?))'
    const rows = await all<LibraryRow>(db, reader === undefined
      ? stmt(`SELECT * FROM (${LISTED}) ${among}`, JSON.stringify(ids))
      : 'person' in reader ? stmt(`SELECT * FROM (${readableBy('person')}) ${among}`, reader.person, JSON.stringify(ids))
        : stmt(`SELECT * FROM (${readableBy('chat')}) ${among}`, reader.chat, JSON.stringify(ids)))
    return new Map(rows.map(r => [r.id, r]))
  }

  /** An audit line that lands only when this write stamped `stamp` on some row of `table`. */
  const audit = (at: At, args: AuditArgs, target: { kind: string; id: string } | null, table: 'library_uploads' | 'library_marks', stamp: string) => {
    const { action, ...rest } = AuditArgsSchema.parse(args)
    return db.prepare(
      `INSERT INTO audit_log (at_ms, actor_id, action, target_kind, target_id, args_json, req_id)
        SELECT ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM ${table} WHERE req_id = ?)`,
    ).bind(at.nowMs, at.actorId, action, target?.kind ?? null, target?.id ?? null, JSON.stringify(rest), at.requestId, stamp)
  }

  const personLine = (template: ActivityTemplateId, fields: Record<string, number>, at: At, key: string, guard?: ActivityGuard) =>
    recordActivity(db, { template, fields, actorId: at.actorId, atMs: at.nowMs }, { source: 'library', key }, guard)

  /** Delete (`deleted`) or restore (`live`) the files, against their revisions. */
  async function mark(to: 'deleted' | 'live', items: readonly { id: string; ifRev: number }[], at: At): Promise<WriteOutcome> {
    const ids = items.map(i => i.id)
    const found = await resolve(ids)
    if (ids.some(id => !found.has(id))) return { not_found: true }
    const rows = ids.map(id => found.get(id)!)
    if (items.some(i => found.get(i.id)!.rev !== i.ifRev)) return { conflict: rows }
    // A delete of a deleted file, or a restore of a live one (a file with no mark included), changes nothing.
    const changes: Change[] = rows
      .filter(r => (to === 'deleted') === (r.deleted_at_ms === null))
      .map(r => ({ id: r.id, source: r.source, rev: r.rev, marked: r.rev > 1 }))
    if (changes.length === 0) return { ok: rows }
    const stamp = writeStamp(at.requestId)
    // Every file the request names goes in the guard, the ones it won't change too: one of them moving under the request
    // (a restore of a deleted one between this read and the batch) fails the whole batch.
    const named = rows.map(r => ({ id: r.id, rev: r.rev, marked: r.rev > 1 }))
    const guard = [JSON.stringify(named), stamp, named.length] as const
    const deletedAt = to === 'deleted' ? at.nowMs : null
    const deletedBy = to === 'deleted' ? at.actorId : null
    const writes = changes.map(c => c.marked
      ? db.prepare(`UPDATE library_marks SET deleted_at_ms = ?, deleted_by = ?, rev = rev + 1, req_id = ? WHERE file_id = ? AND rev = ? AND ${STILL_AT}`)
        .bind(deletedAt, deletedBy, stamp, c.id, c.rev, ...guard)
      : db.prepare(`INSERT INTO library_marks (file_id, source, deleted_at_ms, deleted_by, rev, req_id) SELECT ?, ?, ?, ?, 2, ? WHERE ${STILL_AT}
          ON CONFLICT (file_id) DO NOTHING`)
        .bind(c.id, c.source, deletedAt, deletedBy, stamp, ...guard))
    const fileIds = changes.map(c => c.id)
    const action = to === 'deleted' ? 'library.deleted' : 'library.restored'
    // One Activity line per changed file, keyed by the revision it makes, in the same batch and only while this write's
    // stamp is on that file's mark: a batch that changes nothing writes no line, a failed one rolls them back.
    const template = to === 'deleted' ? 'library_deleted' : 'library_restored'
    const lines = changes.map(c => personLine(template, {}, at, `${c.id}|rev${c.rev + 1}`, { sql: 'EXISTS (SELECT 1 FROM library_marks WHERE file_id = ? AND req_id = ?)', params: [c.id, stamp] }))
    const results = await storage('D1', () => db.batch([...writes, audit(at, { action, fileIds }, null, 'library_marks', stamp), ...lines]))
    const changed = results.slice(0, writes.length).map(r => r.meta.changes)
    // The predicate is the same for every statement: all changed, or none (someone else's write got in first).
    if (changed.some(n => n !== 1)) {
      if (changed.some(n => n === 1)) throw new Error('library mark: a batch changed some files and not others')
      const now = await resolve(ids)
      if (ids.some(id => !now.has(id))) return { not_found: true }
      return { conflict: ids.map(id => now.get(id)!) }
    }
    if (to === 'deleted') {
      const pictures = rows.filter(hasSmallPicture).map(r => smallPictureKey(r.r2_key))
      // Best effort: no route serves a deleted file's copy, and the nightly Library job removes one left behind.
      if (pictures.length > 0) await storage('R2', () => bucket.delete(pictures)).catch((err: unknown) => console.error({ event: 'small_picture_delete_failed', files: pictures.length, error: safeError(err) }))
    }
    const after = await resolve(ids)
    return { ok: ids.map(id => after.get(id)!) }
  }

  return {
    /** A page of live files, newest first, or of deleted ones, last deleted first (ties by id). */
    async page(q: { deleted: boolean; limit: number; before: { atMs: number; id: string } | null }): Promise<{ rows: LibraryRow[]; last: { atMs: number; id: string } | null }> {
      const key = q.deleted ? 'deleted_at_ms' : 'at_ms'
      const before = q.before ?? START
      const found = await all<LibraryRow>(db, stmt(q.deleted ? DELETED_PAGE : LIVE_PAGE, before.atMs, before.id, q.limit + 1))
      const rows = found.slice(0, q.limit)
      const lastRow = rows[rows.length - 1]
      return { rows, last: found.length > q.limit && lastRow ? { atMs: lastRow[key]!, id: lastRow.id } : null }
    },

    /** The listed files with these ids (deleted or not), by id: an id the Library doesn't list is absent. */
    byIds: resolve,
    /** The ids among these whose delete this member made: deleted now, by them (not one a teammate deleted). */
    async deletedBy(ids: readonly string[], memberId: string): Promise<Set<string>> {
      const rows = await all<{ file_id: string }>(db, stmt('SELECT file_id FROM library_marks WHERE deleted_at_ms IS NOT NULL AND deleted_by = ? AND file_id IN (SELECT value FROM json_each(?))', memberId, JSON.stringify(ids)))
      return new Set(rows.map(r => r.file_id))
    },

    /** One listed file (deleted or not), or one kept apart that is this reader's, or null. */
    async byId(id: string, reader?: OwnReader): Promise<LibraryRow | null> {
      return (await resolve([id], reader)).get(id) ?? null
    },

    /**
     * A file whose bytes the Library serves (route 64's rule): listed and not deleted, else null. Whoever may open the
     * Library may have it: the list is the team's (BD11), so a member, an admin and a routine run see the same files.
     * With a reader, a file kept apart that is theirs is served too.
     */
    async live(id: string, reader?: OwnReader): Promise<LibraryRow | null> {
      const row = (await resolve([id], reader)).get(id)
      return row && row.deleted_at_ms === null ? row : null
    },

    /**
     * The live (not deleted) listed files whose name holds every one of `words` (any case, any script, folded in JS the way
     * the Library page folds it, since D1's `lower()` and LIKE fold A to Z only; no words: every file), of these types when
     * `types` is given, newest first (ties by id), at most `limit`: the Library's own list, searched by name (the
     * `library_search` tool). Rows are read in newest-first batches until `limit` match, the list ends or `FIND_SCAN_MAX` are read.
     */
    async find(q: { words: readonly string[]; types: readonly string[] | null; limit: number; scanMax?: number }): Promise<{ rows: LibraryRow[]; capped: boolean }> {
      const scanMax = q.scanMax ?? FIND_SCAN_MAX
      const needles = q.words.map(w => w.toLowerCase())
      const hits: LibraryRow[] = []
      let before: { atMs: number; id: string } | null = null
      let scanned = 0
      // One row past the cap is read (never matched) to know whether the list goes on: a list that ends at exactly the cap isn't capped.
      let more = false
      while (hits.length < q.limit && scanned < scanMax) {
        const room = scanMax - scanned
        // Without words every row matches, so the batch is exactly what's still wanted.
        const want = needles.length === 0 ? q.limit - hits.length : FIND_BATCH
        // A batch that reaches the cap takes the one row past it.
        const size = want < room ? want : room + 1
        const batch: LibraryRow[] = await all<LibraryRow>(db, stmt(
          `SELECT * FROM (${SEARCHED}) WHERE deleted_at_ms IS NULL
            AND (? IS NULL OR content_type IN (SELECT value FROM json_each(?)))
            AND (? IS NULL OR at_ms < ? OR (at_ms = ? AND id < ?))
            ORDER BY at_ms DESC, id DESC LIMIT ?`,
          q.types === null ? null : 1, JSON.stringify(q.types ?? []), before?.atMs ?? null, before?.atMs ?? null, before?.atMs ?? null, before?.id ?? null, size,
        ))
        const read = batch.slice(0, scanMax - scanned)
        for (const row of read) {
          const name = row.name.toLowerCase()
          if (hits.length < q.limit && needles.every(n => name.includes(n))) hits.push(row)
        }
        scanned += read.length
        more = batch.length > read.length
        const last = read[read.length - 1]
        if (batch.length < size || !last) break
        before = { atMs: last.at_ms, id: last.id }
      }
      // Capped only when the list goes on past the cap with room left in the answer.
      return { rows: hits, capped: hits.length < q.limit && more }
    },

    /** A file's bytes (only `range` of them, when given) with the whole object's stored size, or null when R2 has none. */
    async readObject(row: Pick<LibraryRow, 'r2_key'>, range?: { offset: number; length: number }): Promise<{ body: ReadableStream; size: number } | null> {
      const o = await storage('R2', () => bucket.get(row.r2_key, range ? { range } : undefined))
      return o ? { body: o.body, size: o.size } : null
    },

    /** True when this picture's card and row draw a small copy: the Images binding is here and the picture is worth one. */
    hasSmallPicture: (row: LibraryRow): boolean => images !== undefined && hasSmallPicture(row),
    /** A live picture's small copy, made on its first view; null when there's none to give (the caller sends the original). `reader`: who `row` was read for. */
    async smallPicture(row: LibraryRow, reader?: OwnReader): Promise<{ body: ReadableStream | ArrayBuffer; size: number } | null> {
      if (images === undefined || !hasSmallPicture(row)) return null
      return smallPicture({ images, bucket, stillLive: async () => (await resolve([row.id], reader)).get(row.id)?.deleted_at_ms === null }, row)
    },

    /**
     * A text file's contents for its card (React renders it as text): the file itself when it is at most
     * `TEXT_PREVIEW_MAX` bytes, else its first `TEXT_PREVIEW_MAX` bytes cut on a character, with `cut` true (the viewer
     * says so and points to the download). Only that much is read from R2. Undefined for any other type.
     */
    async textPreview(row: Pick<LibraryRow, 'r2_key' | 'content_type' | 'bytes'>): Promise<{ text: string; cut: boolean } | undefined> {
      if (!TEXT_PREVIEW_TYPES.includes(row.content_type)) return undefined
      const cut = row.bytes > TEXT_PREVIEW_MAX
      const o = await storage('R2', () => bucket.get(row.r2_key, cut ? { range: { offset: 0, length: TEXT_PREVIEW_MAX } } : undefined))
      if (!o) return undefined
      const bytes = new Uint8Array(await o.arrayBuffer())
      return { text: new TextDecoder().decode(cut ? completeUtf8(bytes) : bytes), cut }
    },

    /**
     * Route 41's rule: true when this chat output has a live delete mark, so it's
     * withdrawn from everyone but its chat's owner until a restore.
     */
    async withdrawn(fileId: string): Promise<boolean> {
      return (await first<{ one: number }>(db, stmt("SELECT 1 AS one FROM library_marks WHERE file_id = ? AND source = 'chat' AND deleted_at_ms IS NOT NULL", fileId))) !== null
    },

    /** Route 41's rule too: true when this chat file is one kept apart, so it opens for its chat's owner alone. */
    async keptApart(fileId: string): Promise<boolean> {
      return (await first<{ one: number }>(db, stmt(`SELECT 1 AS one FROM chat_files f WHERE f.id = ? AND ${KEPT_APART}`, fileId))) !== null
    },

    /**
     * A team upload (route 63): a pending row, the body streamed to R2 with the chat files' checks (its declared length up to the
     * cap, its type from its bytes on their list, the claimed SHA-256), then `saved` with its audit and Activity lines in
     * one batch. Any refusal or failure removes the pending row and the object before it answers.
     */
    async upload(u: { name: string; request: Request; sha256: string | undefined; at: At }): Promise<{ ok: LibraryRow } | { refused: FileRefusal }> {
      const id = newFileId()
      const key = libraryKey(id)
      await storage('D1', () => db.prepare(
        `INSERT INTO library_uploads (id, name, content_type, bytes, sha256, r2_key, state, created_by, created_at_ms, req_id)
          VALUES (?, ?, '', 0, '', ?, 'pending', ?, ?, NULL)`,
      ).bind(id, u.name, key, u.at.actorId, u.at.nowMs).run())
      let kept = false
      try {
        const s = await streamFile(u.request, u.name, {
          max: FILE_CAPS.maxFileBytes, textMax: TEXT_READ_MAX_BYTES, sha256: u.sha256,
          put: (body, contentType) => bucket.put(key, body, { httpMetadata: { contentType } }),
        })
        if ('refused' in s) return s
        if ('failed' in s) throw s.failed
        const stamp = writeStamp(u.at.requestId)
        const [saved] = await storage('D1', () => db.batch([
          db.prepare("UPDATE library_uploads SET state = 'saved', content_type = ?, bytes = ?, sha256 = ?, req_id = ? WHERE id = ? AND state = 'pending'")
            .bind(s.contentType, s.bytes, s.sha256, stamp, id),
          audit(u.at, { action: 'library.uploaded', fileId: id, contentType: s.contentType as z.infer<typeof LibraryTypeSchema>, bytes: s.bytes }, { kind: 'file', id }, 'library_uploads', stamp),
          // The row was inserted by this request a moment ago and only this request moves it: the update can't match
          // nothing, so the line rides the batch unguarded.
          personLine('library_uploaded', { files: 1 }, u.at, `${id}|uploaded`),
        ]))
        if (saved?.meta.changes !== 1) throw new Error('library upload: the pending row was gone at save')
        kept = true
        const row = await resolve([id])
        return { ok: row.get(id)! }
      } finally {
        if (!kept) {
          // Both run even when one fails; a failure here leaves a pending row (and maybe its object) for retention.
          const done = await Promise.allSettled([
            storage('R2', () => bucket.delete(key)),
            storage('D1', () => db.prepare("DELETE FROM library_uploads WHERE id = ? AND state = 'pending'").bind(id).run()),
          ])
          const failed = done.find(d => d.status === 'rejected')
          if (failed) console.error(JSON.stringify({ event: 'library_upload_cleanup_failed', fileId: id, error: safeError((failed as PromiseRejectedResult).reason) }))
        }
      }
    },

    delete: (items: readonly { id: string; ifRev: number }[], at: At) => mark('deleted', items, at),
    restore: (items: readonly { id: string; ifRev: number }[], at: At) => mark('live', items, at),
  }
}

export type LibraryStore = ReturnType<typeof libraryStore>

// The `files` store slot. The chat files table (`0120_chat_files`): attachments
// (`input`, saved at upload) and outputs (`output`, `pending` from the egress's PUT until `confirm`). Every method takes
// data and returns data (the store contract in server/routes.ts). The bytes live in R2 under `files/<chatId>/<fileId>`
// (r2-keys.ts), streamed there (files-io/bytes.ts). An output is written with the SHA-256 its sender claims (R2 docs:
// checked for integrity, kept in the object's `checksums`); an upload's hash is known only once its bytes are in, so its
// row keeps the hash counted as it streamed (R2 keeps its own MD5 of a single-part put).
import type { ChatFile } from '../do/brand-agent/ports.ts'
import type { TurnFile } from '../../shared/contract/runs.ts'
import type { MadeImage } from '../../shared/contract/images.ts'
import { imageModelName } from '../model/image-models.ts'
import { chatFileKey, previewKey } from '../db/r2-keys.ts'
import type { KeyedBucket } from '../db/r2-keys.ts'
import { all, first, runBatch, stmt } from '../db/sql.ts'
import type { Stmt } from '../db/sql.ts'
import { newFileId, streamFile } from './bytes.ts'
import type { FileRefusal } from './bytes.ts'
import { FILE_CAPS, TEXT_READ_MAX_BYTES } from './caps.ts'
import type { PixelSize } from '../images/size.ts'

interface Row {
  id: string
  chat_id: string
  kind: 'input' | 'output'
  path: string
  name: string
  content_type: string
  bytes: number
  sha256: string
  r2_key: string
  state: 'pending' | 'saved'
  turn_id: string | null
  created_by: string | null
  created_at_ms: number
  replaced_at_ms: number | null
  preview_key: string | null
  preview_bytes: number | null
  preview_pages: number | null
  parts: number | null
  ai_model: string | null
  ai_call: string | null
  ai_n: number | null
  width: number | null
  height: number | null
  pick: number | null
}

/** A saved file with where its bytes are and when it was made. */
export interface StoredFile extends ChatFile {
  r2Key: string
  createdAtMs: number
  createdBy: string | null
  /** A deck's PDF preview, once the runner confirmed one: where its bytes are, their size and its pages. */
  preview: { r2Key: string; bytes: number; pages: number } | null
}

/**
 * What a turn file says of its preview: its page count, 0 when the runner made none, absent while it hasn't said (a
 * live turn's preview is still coming; an ended turn's never came).
 */
const previewPages = (r: Pick<Row, 'preview_pages'>): { previewPages?: number } => (r.preview_pages === null ? {} : { previewPages: r.preview_pages })

/** A workbook's sheets or a PDF's pages, when the save could tell. */
const partsOf = (r: Pick<Row, 'parts'>): { parts?: number } => (r.parts === null ? {} : { parts: r.parts })

/** An image model's picture, as the chat's grid places it. */
const imageOf = (r: Pick<Row, 'ai_model' | 'ai_call' | 'ai_n' | 'width' | 'height'>): { image?: MadeImage } =>
  r.ai_model === null || r.ai_call === null || r.ai_n === null ? {}
    : { image: { call: r.ai_call, n: r.ai_n, model: imageModelName(r.ai_model) ?? r.ai_model, ...(r.width === null || r.height === null ? {} : { width: r.width, height: r.height }) } }

/** Any other picture's size, kept when the agent chose it as a result. */
const pixelsOf = (r: Pick<Row, 'ai_model' | 'width' | 'height'>): { pixels?: PixelSize } =>
  r.ai_model !== null || r.width === null || r.height === null ? {} : { pixels: { width: r.width, height: r.height } }

/** What the agent chose of it: a result's place, or 0 for a draft. */
const pickOf = (r: Pick<Row, 'pick'>): { pick?: number } => (r.pick === null ? {} : { pick: r.pick })

/**
 * The `chat_files` row is one of its answer's results: not a draft, or the answer has nothing but drafts. One that was
 * deleted or replaced still counts as the answer's, so a draft never takes its place.
 */
export const IS_RESULT = `(chat_files.pick IS NOT 0 OR NOT EXISTS (SELECT 1 FROM chat_files r WHERE r.turn_id = chat_files.turn_id AND r.kind = 'output' AND r.state = 'saved' AND r.pick IS NOT 0))`

const file = (r: Row): StoredFile => ({
  id: r.id, chatId: r.chat_id, kind: r.kind, path: r.path, name: r.name, contentType: r.content_type, bytes: r.bytes, sha256: r.sha256,
  turnId: r.turn_id, r2Key: r.r2_key, createdAtMs: r.created_at_ms, createdBy: r.created_by, ...previewPages(r), ...partsOf(r), ...imageOf(r), ...pixelsOf(r), ...pickOf(r),
  preview: r.preview_key !== null && r.preview_bytes !== null && r.preview_pages !== null && r.preview_pages > 0
    ? { r2Key: r.preview_key, bytes: r.preview_bytes, pages: r.preview_pages } : null,
})

/** The `chat_files` row is in the Library's trash: a person deleted it, and nobody has restored it. */
export const IN_TRASH = "EXISTS (SELECT 1 FROM library_marks m WHERE m.file_id = chat_files.id AND m.source = 'chat' AND m.deleted_at_ms IS NOT NULL)"

/**
 * The saved outputs of the turns `turns` selects (an SQL subquery and its parameters: a history page's turns, so it runs
 * in the page's own batch), oldest first, as their live `file` events named them. A superseded one (a later turn saved
 * the same path) is still its turn's file, as it was live, and one in the Library's trash is named as deleted. Bounded by the page's turns times the outputs a turn may save
 * (`FILE_CAPS.maxFilesPerTurn`). Its rows read with `turnFileOf`.
 */
export const savedOfTurnsStmt = (chatId: string, turns: Stmt): Stmt => stmt(
  `SELECT *, ${IN_TRASH} AS in_trash FROM chat_files WHERE chat_id = ? AND kind = 'output' AND state = 'saved' AND turn_id IN (${turns.sql})
   ORDER BY created_at_ms, id`,
  chatId, ...turns.params,
)
/** A `savedOfTurnsStmt` row: `turn_id IN (...)`, so never null. */
export type TurnFileRow = Row & { turn_id: string; in_trash: 0 | 1 }
export const turnFileOf = (r: TurnFileRow): TurnFile =>
  ({ turnId: r.turn_id, fileId: r.id, name: r.name, bytes: r.bytes, contentType: r.content_type, ...previewPages(r), ...partsOf(r), ...imageOf(r), ...pixelsOf(r), ...pickOf(r), ...(r.in_trash === 1 ? { deleted: true } : {}) })

/** A turn's outputs and their previews, pending ones at their declared size: what the answer's total counts. */
const ANSWER_BYTES = "COALESCE((SELECT SUM(bytes + COALESCE(preview_bytes, 0)) FROM chat_files WHERE turn_id = ? AND kind = 'output'), 0)"

/**
 * The pictures image models made since a moment, by when their places were taken. One that is owed (`oweImage`) holds no
 * place: the call that fetches it again takes one for it, so it is counted once, when it reaches a chat.
 */
const AI_MADE = '(SELECT COUNT(*) FROM chat_files WHERE ai_model IS NOT NULL AND ai_source IS NULL AND created_at_ms >= ?)'

/**
 * A row that already holds `path` for this turn: the chat's current saved file, or a pending output of the turn begun
 * after `since` (an older one died before its confirm was queued, or was confirmed long ago). Its parameters: `heldParams`.
 */
const HELD = `FROM chat_files WHERE chat_id = ? AND path = ? AND ((state = 'saved' AND replaced_at_ms IS NULL) OR (state = 'pending' AND turn_id = ? AND created_at_ms > ?))`
const heldParams = (s: { chatId: string; turnId: string; path: string }, since: number) => [s.chatId, s.path, s.turnId, since]

export interface OutputSlot {
  id: string
  chatId: string
  turnId: string
  path: string
  name: string
  r2Key: string
  nowMs: number
  /** The bytes the PUT declared (its Content-Length): held on the pending row from the reservation, so what is written is counted before it is written. */
  bytes?: number
  /** Only while nothing holds `path` yet (`outputAt` with this `since`), so two calls saving one file at once can't both. */
  onceSince?: number
}

/** The statements of `confirm`, for a batch that holds one. */
function confirmStmts(chatId: string, turnId: string, path: string, sha256: string, nowMs: number, parts?: number): Stmt[] {
  const match = `SELECT id FROM chat_files WHERE chat_id = ? AND turn_id = ? AND path = ? AND sha256 = ? AND kind = 'output' AND state = 'pending'`
  const savedSame = `SELECT 1 FROM chat_files WHERE chat_id = ? AND turn_id = ? AND path = ? AND sha256 = ? AND kind = 'output' AND state = 'saved' AND replaced_at_ms IS NULL`
  const same = [chatId, turnId, path, sha256] as const
  const chosen = "chat_id = ? AND turn_id = ? AND path = ? AND sha256 <> ? AND state = 'saved' AND replaced_at_ms IS NULL AND pick > 0"
  return [
    stmt(
      `UPDATE chat_files SET pick = (SELECT pick FROM chat_files WHERE ${chosen}) WHERE id = (${match} ORDER BY created_at_ms DESC, id DESC LIMIT 1) AND EXISTS (SELECT 1 FROM chat_files WHERE ${chosen})`,
      ...same, ...same, ...same,
    ),
    stmt(`UPDATE chat_files SET pick = 0 WHERE ${chosen} AND EXISTS (${match})`, ...same, ...same),
    // The older current row of the path is superseded, unless it already is this turn's file with this hash.
    stmt(
      `UPDATE chat_files SET replaced_at_ms = ? WHERE chat_id = ? AND path = ? AND state = 'saved' AND replaced_at_ms IS NULL
       AND NOT (turn_id IS ? AND sha256 = ?) AND EXISTS (${match})`,
      nowMs, chatId, path, turnId, sha256, ...same,
    ),
    // The newest matching pending row is saved, unless this file is saved already.
    stmt(
      `UPDATE chat_files SET state = 'saved', parts = ? WHERE id = (${match} ORDER BY created_at_ms DESC, id DESC LIMIT 1) AND NOT EXISTS (${savedSame})`,
      parts ?? null, ...same, ...same,
    ),
    // Any other pending copy of the same file (a retried PUT) is dropped: its slot comes free.
    stmt(`DELETE FROM chat_files WHERE id IN (${match}) AND EXISTS (${savedSame})`, ...same, ...same),
  ]
}

/** A file of a turn by its path and hash, as the runner's save names it. `size`: a picture's own, where its row has none yet. */
export interface ChosenFile { path: string; sha256: string; size: PixelSize | null }

const chosenStmt = (chatId: string, turnId: string): Stmt =>
  stmt("SELECT * FROM chat_files WHERE chat_id = ? AND turn_id = ? AND kind = 'output' AND state = 'saved' AND pick IS NOT NULL ORDER BY pick, created_at_ms, id", chatId, turnId)
const choiceOf = (rows: readonly Row[]): { results: StoredFile[]; drafts: string[] } =>
  ({ results: rows.filter(r => r.pick !== 0).map(file), drafts: rows.filter(r => r.pick === 0).map(r => r.id) })

export function fileStore({ db, bucket }: { db: D1Database; bucket: Pick<KeyedBucket, 'put' | 'get' | 'delete'> }) {
  return {
    /**
     * Writes a file's bytes (a stream of known length, or a buffer) under its key, with their SHA-256 (hex) when it's
     * known before the bytes: R2 checks the bytes against it, refuses the put on a mismatch, and keeps it.
     */
    async putBytes(key: string, body: ReadableStream<Uint8Array> | Uint8Array<ArrayBuffer>, sha256: string | undefined, contentType: string): Promise<void> {
      await bucket.put(key, body, sha256 === undefined ? { httpMetadata: { contentType } } : { sha256, httpMetadata: { contentType } })
    },

    /** The ledger's state of an output row (`null` when it is gone). */
    async outputState(id: string): Promise<'pending' | 'saved' | null> {
      return (await first<{ state: 'pending' | 'saved' }>(db, stmt('SELECT state FROM chat_files WHERE id = ?', id)))?.state ?? null
    },

    /** Removes bytes written for a slot that could not be confirmed (its row was gone when they finished). */
    async deleteBytes(key: string): Promise<void> {
      await bucket.delete(key)
    },

    /** A saved file's bytes (only `range` of them, when given), or null when R2 has none. */
    async readBytes(f: Pick<StoredFile, 'r2Key'>, range?: { offset: number; length: number }): Promise<ReadableStream | null> {
      return (await bucket.get(f.r2Key, range ? { range } : undefined))?.body ?? null
    },

    /** The owner of a live (not deleted) chat, or null. */
    async chatOwner(chatId: string): Promise<string | null> {
      return (await first<{ owner_id: string }>(db, stmt('SELECT owner_id FROM chats WHERE id = ? AND deleted_at_ms IS NULL', chatId)))?.owner_id ?? null
    },

    /**
     * Takes one of the turn's output slots (8.5) and the bytes it declared: one conditional insert, so two PUTs racing
     * for the last slot, or for the last bytes of the answer's total (`answer.max`, over every output row of the turn,
     * pending ones at their declared size), can't both get it. The row is `pending` with no hash yet (`sha256 = ''`), so
     * nothing can confirm it until it's complete. False when the turn has no slot left or the bytes don't fit. A retried
     * PUT's pending duplicate holds its declared bytes (and its slot) until `confirm` drops it or the sweep expires it, so
     * for that while both count toward the answer's total.
     */
    async reserveOutput(s: OutputSlot, maxPerTurn: number, answer?: { max: number }): Promise<boolean> {
      const bytes = s.bytes ?? 0
      const room = answer === undefined ? '' : ` AND ${ANSWER_BYTES} + ? <= ?`
      const once = s.onceSince === undefined ? '' : ` AND NOT EXISTS (SELECT 1 ${HELD})`
      const [r] = await runBatch(db, [stmt(
        `INSERT INTO chat_files (id, chat_id, kind, path, name, content_type, bytes, sha256, r2_key, state, turn_id, created_by, created_at_ms)
         SELECT ?, ?, 'output', ?, ?, '', ?, '', ?, 'pending', ?, NULL, ?
         WHERE (SELECT COUNT(*) FROM chat_files WHERE turn_id = ? AND kind = 'output') < ?${room}${once}`,
        s.id, s.chatId, s.path, s.name, bytes, s.r2Key, s.turnId, s.nowMs, s.turnId, maxPerTurn, ...(answer === undefined ? [] : [s.turnId, bytes, answer.max]),
        ...(s.onceSince === undefined ? [] : heldParams(s, s.onceSince)),
      )])
      return (r?.meta.changes ?? 0) === 1
    },

    /**
     * Takes places for pictures a model is about to make, all of them or none, in one conditional insert before any is
     * paid for: within the turn's `maxPerTurn` files and `maxAnswerBytes` (each at its slot's `bytes`), and the brand's
     * `maxPerDay` pictures made since `dayFrom`. The rows are `reserveOutput`'s, marked with the model and the call that make them and each one's place in it.
     * `draft`: they're material for a file of the answer, so none is a result unless the agent chooses it.
     */
    async reserveImages(slots: readonly OutputSlot[], by: { model: string; call: string; draft?: boolean }, most: { perTurn: number; answerBytes: number; perDay: number; dayFrom: number }): Promise<boolean> {
      const { chatId, turnId, nowMs } = slots[0]!
      const bytes = slots.reduce((sum, s) => sum + (s.bytes ?? 0), 0)
      const [r] = await runBatch(db, [stmt(
        `INSERT INTO chat_files (id, chat_id, kind, path, name, content_type, bytes, sha256, r2_key, state, turn_id, created_by, created_at_ms, ai_model, ai_call, ai_n, pick)
         SELECT value ->> 'id', ?, 'output', value ->> 'path', value ->> 'name', '', value ->> 'bytes', '', value ->> 'r2Key', 'pending', ?, NULL, ?, ?, ?, key + 1, ?
         FROM json_each(?)
         WHERE (SELECT COUNT(*) FROM chat_files WHERE turn_id = ? AND kind = 'output') + ? <= ? AND ${ANSWER_BYTES} + ? <= ? AND ${AI_MADE} + ? <= ?`,
        chatId, turnId, nowMs, by.model, by.call, by.draft === true ? 0 : null, JSON.stringify(slots.map(s => ({ id: s.id, path: s.path, name: s.name, bytes: s.bytes ?? 0, r2Key: s.r2Key }))),
        turnId, slots.length, most.perTurn, turnId, bytes, most.answerBytes, most.dayFrom, slots.length, most.perDay,
      )])
      return (r?.meta.changes ?? 0) === slots.length
    },

    /**
     * Turns a picture's place into one that is owed: the model was paid and the picture never reached the chat. The row
     * stays pending, off its turn (it counts toward no answer's files and no day's pictures), with the address the picture
     * can still be fetched from and `ask`, what was asked for it. `sinceMs`: when it was first made, which a later call
     * that fails to fetch it must not move. `tries`: how often fetching it again has failed. `name` and `path`: the
     * place's own, less the ending `completeOutput` may have given them, as an owed place has no bytes to say its type.
     * False when the place is gone.
     */
    async oweImage(id: string, owed: { source: string; ask: string; sinceMs: number; tries: number; name: string; path: string }): Promise<boolean> {
      const [r] = await runBatch(db, [stmt(
        `UPDATE chat_files SET ai_source = ?, ai_ask = ?, ai_tries = ?, created_at_ms = ?, name = ?, path = ?, turn_id = NULL, bytes = 0, sha256 = '', content_type = '', width = NULL, height = NULL
         WHERE id = ? AND state = 'pending'`,
        owed.source, owed.ask, owed.tries, owed.sinceMs, owed.name, owed.path, id,
      )])
      return (r?.meta.changes ?? 0) === 1
    },

    /**
     * Takes the chat's oldest owed picture that was asked for as `ask` and made since `sinceMs`, for the place `intoId`.
     * The place gets the name and path that picture's place had: the name the person saw where it stayed empty, and asks
     * for it again by. The owed row goes in the same batch, so two calls at one moment can't both fetch the same
     * picture. Its address, when it was made, how often fetching it again has failed, and that name and path; null when
     * none is owed.
     */
    async takeOwed(chatId: string, ask: string, sinceMs: number, intoId: string): Promise<{ source: string; sinceMs: number; tries: number; name: string; path: string } | null> {
      const oldest = `SELECT id FROM chat_files WHERE chat_id = ? AND ai_ask = ? AND ai_source IS NOT NULL AND created_at_ms >= ? AND state = 'pending' AND turn_id IS NULL
           ORDER BY created_at_ms, id LIMIT 1`
      const which = [chatId, ask, sinceMs] as const
      const [, taken] = await runBatch(db, [
        stmt(`UPDATE chat_files SET (name, path) = (SELECT name, path FROM chat_files WHERE id = (${oldest})) WHERE id = ? AND state = 'pending' AND EXISTS (${oldest})`, ...which, intoId, ...which),
        stmt(`DELETE FROM chat_files WHERE id = (${oldest}) RETURNING ai_source, created_at_ms, ai_tries, name, path`, ...which),
      ])
      const r = (taken?.results as { ai_source: string; created_at_ms: number; ai_tries: number | null; name: string; path: string }[] | undefined)?.[0]
      return r === undefined ? null : { source: r.ai_source, sinceMs: r.created_at_ms, tries: r.ai_tries ?? 0, name: r.name, path: r.path }
    },

    /** How many pictures the brand's models made since `dayFrom`, the ones being made now included. */
    async imagesMadeSince(dayFrom: number): Promise<number> {
      return (await first<{ n: number }>(db, stmt(`SELECT ${AI_MADE} AS n`, dayFrom)))?.n ?? 0
    },

    /**
     * Whether `path` is already held for this turn: `kept` (saved, or its bytes are in and its confirm is
     * on its way), `deleted` (saved, and the person deleted it in the Library: it waits in the trash, so it is neither
     * kept nor free to save again), `saving` (another call is writing it), or null when it's free.
     */
    async outputAt(at: { chatId: string; turnId: string; path: string }, since: number): Promise<'kept' | 'deleted' | 'saving' | null> {
      const r = await first<{ kept: number; deleted: number }>(db, stmt(
        `SELECT (state = 'saved' OR sha256 <> '') AS kept,
          ${IN_TRASH} AS deleted
         ${HELD} ORDER BY kept DESC LIMIT 1`, ...heldParams(at, since)))
      return r === null ? null : r.kept === 1 ? (r.deleted === 1 ? 'deleted' : 'kept') : 'saving'
    },

    /** How many output rows the turn holds and their bytes (pending ones at their declared size): says why a reservation was refused. */
    async turnOutputs(turnId: string): Promise<{ count: number; bytes: number }> {
      const r = await first<{ n: number; b: number }>(db, stmt("SELECT COUNT(*) AS n, COALESCE(SUM(bytes + COALESCE(preview_bytes, 0)), 0) AS b FROM chat_files WHERE turn_id = ? AND kind = 'output'", turnId))
      return { count: r?.n ?? 0, bytes: r?.b ?? 0 }
    },

    /**
     * The reserved output's bytes are in R2: its type, size and hash, and a made picture's pixels and
     * its name and path, now that its type gives them their ending (still `pending`). False when no pending row of that
     * id was there to change (the sweep expired it, or a purge deleted it, while the bytes were written).
     */
    async completeOutput(id: string, f: { contentType: string; bytes: number; sha256: string; width?: number; height?: number; name?: string; path?: string }): Promise<boolean> {
      const [r] = await runBatch(db, [stmt("UPDATE chat_files SET content_type = ?, bytes = ?, sha256 = ?, width = ?, height = ?, name = COALESCE(?, name), path = COALESCE(?, path) WHERE id = ? AND state = 'pending'", f.contentType, f.bytes, f.sha256, f.width ?? null, f.height ?? null, f.name ?? null, f.path ?? null, id)])
      return (r?.meta.changes ?? 0) === 1
    },

    /**
     * Holds `bytes` of the answer's total for the preview of this turn's deck at `path` with this hash (pending or saved,
     * as the runner's `file_saved` may not be confirmed yet), in one conditional update: false when there's no such deck,
     * it has a preview already, or the bytes don't fit. The preview's key is set with them, so the orphan sweep counts its
     * object as named from the first byte written.
     */
    async reservePreview(p: { chatId: string; turnId: string; path: string; sha256: string; contentType: string; bytes: number }, answer: { max: number }): Promise<{ id: string; r2Key: string } | null> {
      const deck = await first<{ id: string }>(db, stmt(
        `SELECT id FROM chat_files WHERE chat_id = ? AND turn_id = ? AND path = ? AND sha256 = ? AND content_type = ? AND kind = 'output' AND preview_key IS NULL
         ORDER BY created_at_ms DESC, id DESC LIMIT 1`,
        p.chatId, p.turnId, p.path, p.sha256, p.contentType,
      ))
      if (!deck) return null
      const r2Key = previewKey(p.chatId, deck.id)
      const [r] = await runBatch(db, [stmt(
        `UPDATE chat_files SET preview_key = ?, preview_bytes = ? WHERE id = ? AND preview_key IS NULL AND ${ANSWER_BYTES} + ? <= ?`,
        r2Key, p.bytes, deck.id, p.turnId, p.bytes, answer.max,
      )])
      return (r?.meta.changes ?? 0) === 1 ? { id: deck.id, r2Key } : null
    },

    /** Lets a reserved preview go (its bytes were refused or not written): the deck keeps no preview. */
    async dropPreview(id: string): Promise<void> {
      await runBatch(db, [stmt('UPDATE chat_files SET preview_key = NULL, preview_bytes = NULL WHERE id = ? AND preview_pages IS NULL', id)])
    },

    /**
     * The runner's word on the preview of its saved deck at `path` with this hash: its pages, or null for none. Pages count
     * only when a preview's bytes were kept (else it's 0: no preview); the first word stands (idempotent). The deck as
     * saved, or null when this turn saved no such deck.
     */
    async previewed(chatId: string, turnId: string, path: string, sha256: string, pages: number | null): Promise<StoredFile | null> {
      const same = [chatId, turnId, path, sha256] as const
      const match = "chat_id = ? AND turn_id = ? AND path = ? AND sha256 = ? AND kind = 'output' AND state = 'saved'"
      await runBatch(db, [stmt(
        `UPDATE chat_files SET preview_pages = CASE WHEN ? IS NOT NULL AND preview_key IS NOT NULL THEN ? ELSE 0 END
         WHERE ${match} AND preview_pages IS NULL`,
        pages, pages, ...same,
      )])
      const row = await first<Row>(db, stmt(`SELECT * FROM chat_files WHERE ${match} ORDER BY created_at_ms DESC, id DESC LIMIT 1`, ...same))
      return row ? file(row) : null
    },

    /** Frees a refused PUT's slot (only while it's still pending). */
    async dropOutput(id: string): Promise<void> {
      await runBatch(db, [stmt("DELETE FROM chat_files WHERE id = ? AND state = 'pending'", id)])
    },

    /**
     * Flips the turn's pending output at `path` with this hash to saved and supersedes the older saved row of that path,
     * in one batch (8.5). Idempotent: a repeat, or a retry after a lost reply, answers the same saved row. A retried PUT
     * leaves a duplicate pending row with the same path and hash: the batch drops it (freeing its slot) whether it comes
     * before or after the first confirm, and the turn keeps one saved row for that file. Null when no output of the turn
     * has that path and hash. A file the agent changed after it chose it as a result is saved again: the new one takes
     * the old one's place, and the old one is a draft.
     */
    async confirm(chatId: string, turnId: string, path: string, sha256: string, nowMs: number, parts?: number): Promise<StoredFile | null> {
      await runBatch(db, confirmStmts(chatId, turnId, path, sha256, nowMs, parts))
      const row = await first<Row>(db, stmt(
        "SELECT * FROM chat_files WHERE chat_id = ? AND turn_id = ? AND path = ? AND sha256 = ? AND kind = 'output' AND state = 'saved' ORDER BY created_at_ms DESC, id DESC LIMIT 1",
        chatId, turnId, path, sha256,
      ))
      return row ? file(row) : null
    },

    /**
     * An attachment (route 39): its body streamed to R2 with the checks of files-io/bytes.ts (its type from its bytes,
     * on the allowed list), its own path `inputs/<fileId>-<name>` (so two uploads with one name both stay), then its row,
     * saved at once. A refused body leaves nothing in R2; a failed R2 write throws.
     */
    async saveInput(f: { chatId: string; name: string; request: Request; createdBy: string; nowMs: number }): Promise<StoredFile | { refused: FileRefusal }> {
      const id = newFileId()
      const r2Key = chatFileKey(f.chatId, id)
      const s = await streamFile(f.request, f.name, { max: FILE_CAPS.maxFileBytes, textMax: TEXT_READ_MAX_BYTES, put: (body, contentType) => bucket.put(r2Key, body, { httpMetadata: { contentType } }) })
      if ('refused' in s) return s
      if ('failed' in s) throw s.failed
      const row: Row = {
        id, chat_id: f.chatId, kind: 'input', path: `inputs/${id}-${f.name}`, name: f.name, content_type: s.contentType,
        bytes: s.bytes, sha256: s.sha256, r2_key: r2Key, state: 'saved', turn_id: null,
        created_by: f.createdBy, created_at_ms: f.nowMs, replaced_at_ms: null, preview_key: null, preview_bytes: null, preview_pages: null, parts: null,
        ai_model: null, ai_call: null, ai_n: null, width: null, height: null, pick: null,
      }
      await runBatch(db, [stmt(
        `INSERT INTO chat_files (id, chat_id, kind, path, name, content_type, bytes, sha256, r2_key, state, turn_id, created_by, created_at_ms)
         VALUES (?, ?, 'input', ?, ?, ?, ?, ?, ?, 'saved', NULL, ?, ?)`,
        row.id, row.chat_id, row.path, row.name, row.content_type, row.bytes, row.sha256, row.r2_key, row.created_by, row.created_at_ms,
      )])
      return file(row)
    },

    /**
     * A text file the server itself wrote for a turn (a routine report's chart), saved at once. The same `id` again
     * changes nothing, and neither does a path the chat already holds a file at. The bytes go first: a row that never
     * lands leaves an object no row names, which the sweep takes.
     */
    async saveMade(f: { id: string; chatId: string; turnId: string; name: string; contentType: string; text: string; nowMs: number }): Promise<void> {
      const r2Key = chatFileKey(f.chatId, f.id)
      const bytes = new TextEncoder().encode(f.text)
      const sha256 = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(b => b.toString(16).padStart(2, '0')).join('')
      await bucket.put(r2Key, bytes, { sha256, httpMetadata: { contentType: f.contentType } })
      await runBatch(db, [stmt(
        `INSERT INTO chat_files (id, chat_id, kind, path, name, content_type, bytes, sha256, r2_key, state, turn_id, created_by, created_at_ms)
         VALUES (?, ?, 'output', ?, ?, ?, ?, ?, ?, 'saved', ?, NULL, ?) ON CONFLICT DO NOTHING`,
        f.id, f.chatId, `outputs/${f.name}`, f.name, f.contentType, bytes.byteLength, sha256, r2Key, f.turnId, f.nowMs,
      )])
    },

    /**
     * The chat's current saved files: attachments first, then outputs, each newest first (the restore order). `forRun`:
     * the ones a run's work folder gets, so none in the Library's trash.
     */
    async listCurrent(chatId: string, forRun = false): Promise<StoredFile[]> {
      return (await all<Row>(db, stmt(
        `SELECT * FROM chat_files WHERE chat_id = ? AND state = 'saved' AND replaced_at_ms IS NULL${forRun ? ` AND NOT ${IN_TRASH}` : ''}
         ORDER BY CASE kind WHEN 'input' THEN 0 ELSE 1 END, created_at_ms DESC, id DESC`,
        chatId,
      ))).map(file)
    },

    /**
     * Whether the chat holds a file a run's start could list: a saved one (`listCurrent`'s) or an output still pending,
     * whose confirm may land after the next turn's start (the confirm is drained after the turn that saved it ended).
     * False means `listCurrent` answers none, and keeps answering none until something is uploaded or saved again. One in
     * the Library's trash counts: the start's list is what takes its copy out of a warm folder, and a restore can bring it back.
     */
    async holdsAny(chatId: string): Promise<boolean> {
      return (await first(db, stmt(
        `SELECT 1 FROM chat_files WHERE chat_id = ? AND state = 'saved' AND replaced_at_ms IS NULL
         UNION ALL SELECT 1 FROM chat_files WHERE chat_id = ? AND state = 'pending' LIMIT 1`,
        chatId, chatId,
      ))) !== null
    },

    /** The chat's current saved file at `path`, or null. */
    async currentAt(chatId: string, path: string): Promise<StoredFile | null> {
      const row = await first<Row>(db, stmt("SELECT * FROM chat_files WHERE chat_id = ? AND path = ? AND state = 'saved' AND replaced_at_ms IS NULL", chatId, path))
      return row ? file(row) : null
    },

    /**
     * This turn's own file at `path`, its newest copy: saved, or only sent (`pending`, its bytes in): one the runner sent for
     * a call mid-run, which nothing confirms, so the sweep takes it later. Null when the turn sent none.
     */
    async turnFileAt(chatId: string, turnId: string, path: string): Promise<StoredFile | null> {
      const row = await first<Row>(db, stmt("SELECT * FROM chat_files WHERE chat_id = ? AND turn_id = ? AND path = ? AND kind = 'output' AND sha256 <> '' ORDER BY created_at_ms DESC, id DESC LIMIT 1", chatId, turnId, path))
      return row ? file(row) : null
    },

    /** This turn's own file by id, as `turnFileAt` by path. Null for any file that isn't this turn's, or that a newer one of its path replaced. */
    async turnFileById(chatId: string, turnId: string, id: string): Promise<StoredFile | null> {
      const row = await first<Row>(db, stmt("SELECT * FROM chat_files WHERE id = ? AND chat_id = ? AND turn_id = ? AND kind = 'output' AND sha256 <> '' AND replaced_at_ms IS NULL", id, chatId, turnId))
      return row ? file(row) : null
    },

    /**
     * Makes these files of the turn its results, in this order, and its other made pictures drafts, with whatever an earlier
     * choice named. One batch saves those still pending (`confirm`) and marks them all, so it's the whole choice or nothing,
     * and a later one replaces it. A file the agent saved itself and never chose stays unchosen. Throws when one of them is
     * gone: then none is marked. Answers the choice as `chosenOf` reads it.
     */
    async choose(chatId: string, turnId: string, results: readonly ChosenFile[], nowMs: number): Promise<{ results: StoredFile[]; drafts: string[] }> {
      const listed = JSON.stringify(results.map(r => ({ path: r.path, sha256: r.sha256, ...r.size })))
      const same = "value ->> 'path' = chat_files.path AND value ->> 'sha256' = chat_files.sha256 AND chat_files.replaced_at_ms IS NULL"
      const mine = (what: string) => `(SELECT ${what} FROM json_each(?) WHERE ${same})`
      const saved = "chat_id = ? AND turn_id = ? AND kind = 'output' AND state = 'saved'"
      const out = await runBatch(db, [
        ...results.flatMap(r => confirmStmts(chatId, turnId, r.path, r.sha256, nowMs)),
        stmt(
          `UPDATE chat_files SET pick = COALESCE(${mine('key + 1')}, 0), width = COALESCE(width, ${mine("value ->> 'width'")}), height = COALESCE(height, ${mine("value ->> 'height'")})
           WHERE ${saved} AND (ai_model IS NOT NULL OR pick IS NOT NULL OR EXISTS ${mine('1')})
           AND (SELECT COUNT(*) FROM json_each(?) JOIN chat_files ON ${same} WHERE ${saved}) = ?`,
          listed, listed, listed, chatId, turnId, listed, listed, chatId, turnId, results.length,
        ),
        chosenStmt(chatId, turnId),
      ])
      if (out.at(-2)!.meta.changes === 0) throw new Error('a chosen file is gone')
      return choiceOf(out.at(-1)!.results as unknown as Row[])
    },

    /** The turn's choice as it stands: its results in order, and the ids of its drafts. */
    async chosenOf(chatId: string, turnId: string): Promise<{ results: StoredFile[]; drafts: string[] }> {
      return choiceOf(await all<Row>(db, chosenStmt(chatId, turnId)))
    },

    /** A saved file by id, with its chat's owner, or null (pending, unknown, or its chat deleted). */
    async savedById(id: string): Promise<(StoredFile & { ownerId: string }) | null> {
      const row = await first<Row & { owner_id: string }>(db, stmt(
        "SELECT f.*, c.owner_id FROM chat_files f JOIN chats c ON c.id = f.chat_id WHERE f.id = ? AND f.state = 'saved' AND c.deleted_at_ms IS NULL", id,
      ))
      return row ? { ...file(row), ownerId: row.owner_id } : null
    },

    /** A saved output's preview by the output's id, its chat deleted or not: for a caller that has already checked the Library lists it. */
    async outputPreview(id: string): Promise<StoredFile['preview']> {
      const row = await first<Row>(db, stmt("SELECT * FROM chat_files WHERE id = ? AND kind = 'output' AND state = 'saved'", id))
      return row ? file(row).preview : null
    },

    /**
     * The saved `input` rows of this chat for these ids, in the order asked (`FileLedgerPort.inputsOf`: route 29 builds a
     * turn's attachments from them), or the ids that aren't one.
     */
    async inputsOf(chatId: string, fileIds: readonly string[]): Promise<{ ok: true; files: StoredFile[] } | { missing: string[] }> {
      if (fileIds.length === 0) return { ok: true, files: [] }
      const rows = await all<Row>(db, stmt(
        `SELECT * FROM chat_files WHERE chat_id = ? AND kind = 'input' AND state = 'saved' AND id IN (${fileIds.map(() => '?').join(', ')})`,
        chatId, ...fileIds,
      ))
      const byId = new Map(rows.map(r => [r.id, file(r)]))
      const missing = fileIds.filter(id => !byId.has(id))
      return missing.length === 0 ? { ok: true, files: fileIds.map(id => byId.get(id)!) } : { missing }
    },
  }
}

/** What the `files` store offers. */
export type FileStore = ReturnType<typeof fileStore>

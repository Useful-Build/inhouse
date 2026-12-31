// The `chats` store slot. Every method takes data and returns data (the
// store contract in server/routes.ts): the owner lookup routes 29 and 49 prefilter with, the `agent.paused` /
// `agent.resumed` lines (routes 36 and 37), and the chats and their history (routes 22 to 28; 4.8 writes the history,
// from the BrandAgent). Whether a chat is `running` is the BrandAgent's, so records here leave it out.
import { withdrawForDeletedChats } from '../outbox/chat-deleted.ts'
import { shownTitle } from '../../shared/chat-title.ts'
import type { FileNote, StoredMessage, TurnEnd } from '../../shared/contract/chats.ts'
import type { FileRefusalReason } from '../../shared/contract/attachments.ts'
import type { CancelWhy, TurnFailure, TurnFile } from '../../shared/contract/runs.ts'
import { auditInsert } from './audit.ts'
import type { At } from './members.ts'
import { all, first, runBatch, stmt } from './sql.ts'
import { savedOfTurnsStmt, turnFileOf } from '../files-io/store.ts'
import type { TurnFileRow } from '../files-io/store.ts'
import { placeFrom, placeStmt } from '../slack/place.ts'
import type { PlaceRow } from '../slack/place.ts'
import { SYSTEM_MEMBER_ID } from './ids.ts'
import { HIDDEN_TURN_SOURCES, JOB_CARRIED_ON_TEXT, isServerTurnSource, serverTurnText } from '../../shared/server-turn-text.ts'

/** A chat's owner and whether it's deleted, or null when there's no such chat. */
export interface ChatOwner { ownerId: string; deleted: boolean }

/** A chat as D1 has it: the contract's summary without `running`, plus its owner. */
export interface ChatRecord {
  id: string
  ownerId: string
  title: string
  customTitle: string | null
  pinned: boolean
  deleted: boolean
  at: { iso: string; ms: number }
  rev: number
  /** When the owner last opened it; null when they never did (a chat the server made for them). */
  openedAt: { iso: string; ms: number } | null
}

/** Where a page of chats starts: after this `(last_at_ms, id)`. */
export interface ChatKey { atMs: number; id: string }

export type RevWrite = { ok: ChatRecord } | { conflict: ChatRecord } | null

export interface ChatStore {
  ownerOf(chatId: string): Promise<ChatOwner | null>
  /** The pause or resume line, by the Admin who did it (item 19). */
  recordAgentLine(action: 'agent.paused' | 'agent.resumed', at: At): Promise<void>
  /**
   * Route 51's line: one revive by the release job, whatever its result. The release token has no member row,
   * so the line's actor is the system row (`m_system`); only the release token reaches the route (class `open`).
   */
  recordTaskRevive(r: { kind: string; id: string; result: 'revived' | 'not_quarantined' | 'not_found' }, at: { nowMs: number; requestId: string }): Promise<void>
  get(chatId: string): Promise<ChatRecord | null>
  /** Up to `limit` of one owner's chats, `(last_at_ms DESC, id DESC)` after `after`. */
  list(q: { ownerId: string; deleted: boolean; limit: number; after: ChatKey | null }): Promise<ChatRecord[]>
  /** Every pinned chat of one owner that isn't deleted, in the list's order. */
  pinned(ownerId: string): Promise<ChatRecord[]>
  /** Saves the chat unless its id exists (idempotent), then answers the chat with that id, whoever owns it. */
  create(chat: { id: string; title: string }, at: At): Promise<ChatRecord>
  /** The custom title (null: back to the first question's), while the rev is `ifRev`; null when the chat isn't the owner's. */
  setTitle(chatId: string, ownerId: string, title: string | null, ifRev: number, at: At): Promise<RevWrite>
  setPinned(chatId: string, ownerId: string, pinned: boolean, ifRev: number, at: At): Promise<RevWrite>
  /**
   * The owner opened the chat at `at.nowMs`: their last-opened time moves forward, never back (a late write from another
   * tab can't bring back an answer already read). The rev doesn't move: it isn't a change to the chat, so a rename or pin
   * sent with the rev the person read still applies. The chat after, or null when it isn't the owner's.
   */
  markOpened(chatId: string, ownerId: string, at: At): Promise<ChatRecord | null>
  /** Each id's owner, rev and whether it's deleted (ids not found are absent). */
  statesOf(chatIds: string[]): Promise<Map<string, { ownerId: string; rev: number; deleted: boolean }>>
  /**
   * Marks the owner's chats deleted and reads them back in the same batch (one D1 transaction), so each record carries
   * this delete's own rev. A chat already deleted keeps its deletion time, and its rev moves too: a restore that read
   * it before no longer applies (`restore`). The chats after, in order.
   */
  markDeleted(chatIds: string[], ownerId: string, at: At): Promise<ChatRecord[]>
  /**
   * Restores `chats`, all or none: one statement that changes a row only while every one of them is still deleted at
   * the rev it was read at. Reads `chatIds` back in the same batch. `applied`: they were restored.
   */
  restore(chats: { id: string; rev: number }[], chatIds: string[], ownerId: string, at: At): Promise<{ records: ChatRecord[]; applied: boolean }>
  /** Up to `limit` messages, `pos DESC`, below `beforePos` when given. */
  messages(chatId: string, beforePos: number | null, limit: number): Promise<StoredMessage[]>
  /**
   * A history page of the owner's chat in one D1 batch (one round): the chat, `size` messages `pos DESC` below `beforePos`
   * when given, the files the page's turns saved and the question cards owed to them (both by a subquery on the same
   * page, so neither waits for it). Every statement on the chat is the owner's only: another person's chat reads as null,
   * with nothing of it read (where a task from Slack is asked is dropped with it). `messages` holds each question its turns asked and don't hold yet: a turn that ended before its
   * question was asked (the part only joins a turn that is still open) shows the card after its last message, as one
   * that held it. `next`: the position of the page's oldest stored row when there are older ones (a card leaves the
   * page's size and cursor the stored rows').
   */
  page(chatId: string, ownerId: string, beforePos: number | null, size: number): Promise<ChatPageRead | null>
}

export interface ChatPageRead { chat: ChatRecord; messages: StoredMessage[]; files: TurnFile[]; next: number | null; /** Where a task from Slack is asked (slack/place.ts). */ slack: string | null | undefined }

interface ChatRow {
  id: string; owner_id: string; title: string; custom_title: string | null; pinned: number; deleted_at_ms: number | null
  last_at_ms: number; rev: number; opened_at_ms: number | null
}
interface MessageRow {
  id: string; run_id: string; turn_id: string; pos: number; role: 'user' | 'agent' | 'event'; text: string
  part_json: string | null; extra_json: string | null; model: string | null; at_ms: number
}

const CHAT_COLUMNS = 'id, owner_id, title, custom_title, pinned, deleted_at_ms, last_at_ms, rev, opened_at_ms'
const MESSAGE_COLUMNS = 'id, run_id, turn_id, pos, role, text, part_json, extra_json, model, at_ms'
const instant = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })
const marks = (n: number) => Array.from({ length: n }, () => '?').join(', ')

const readBack = (chatIds: string[]) => stmt(`SELECT ${CHAT_COLUMNS} FROM chats WHERE id IN (${marks(chatIds.length)})`, ...chatIds)
const inOrder = (chatIds: string[], rows: ChatRow[]): ChatRecord[] => {
  const byId = new Map(rows.map(r => [r.id, record(r)]))
  return chatIds.map(id => byId.get(id)!)
}

const record = (r: ChatRow): ChatRecord => ({
  id: r.id, ownerId: r.owner_id, title: r.custom_title ?? shownTitle(r.title), customTitle: r.custom_title, pinned: r.pinned === 1,
  deleted: r.deleted_at_ms !== null, at: instant(r.last_at_ms), rev: r.rev, openedAt: r.opened_at_ms === null ? null : instant(r.opened_at_ms),
})

/** What a reloaded chat shows for a job's continuation: the agent went on by itself (no button, nothing to answer). */
export { JOB_CARRIED_ON_TEXT }

/**
 * A question's resume row shows nothing (its answer is on the question's card), nor does a check-back's: left out in
 * SQL, so a page still holds `limit` rows and the cursor stays right. A row written before the source existed has none
 * and shows as it did (hence the COALESCE: a NULL source must compare false, never NULL). The names are the shared
 * list's own constants, never input.
 */
const SHOWN = `NOT (role = 'user' AND extra_json IS NOT NULL AND COALESCE(json_extract(extra_json, '$.source'), '') IN (${HIDDEN_TURN_SOURCES.map(s => `'${s}'`).join(', ')}))`

/**
 * A stored row as the contract's message (`extra_json`: a user message's quote and attachments, an agent part's
 * trace). An attachment shows by its name, with the generic file icon (as the demo engine projects it), and keeps its
 * file id, so the question can be asked again with it.
 */
function message(r: MessageRow): StoredMessage {
  const where = { turnId: r.turn_id, runId: r.run_id, pos: r.pos, at: instant(r.at_ms) }
  const extra = (r.extra_json === null ? {} : JSON.parse(r.extra_json)) as {
    quote?: string; attachments?: { fileId: string; name: string }[]; trace?: string; failure?: TurnFailure; retryQuestion?: string; cheaper?: string; why?: CancelWhy
    outcome?: 'stopped' | 'interrupted'; source?: string; refused?: { name: string; reason: FileRefusalReason }; leftOut?: string[]
  }
  // A turn the server wrote (a job continuation, an action resume): the server's own note, never the
  // person's words (the D1 row keeps the text the agent got, with its `source`). shared/server-turn-text.ts.
  if (r.role === 'user' && isServerTurnSource(extra.source)) {
    const text = serverTurnText(extra.source)
    if (text === null) throw new Error(`chat_messages ${r.id}: a ${extra.source} row the query should have left out`)
    return { id: r.id, role: 'event', text, ...where }
  }
  if (r.role === 'user') {
    return {
      id: r.id, role: 'user', text: r.text, ...(extra.quote === undefined ? {} : { quote: extra.quote }),
      ...(extra.attachments?.length ? { atts: extra.attachments.map(a => ({ name: a.name, meta: '', icon: 'description', fileId: a.fileId })) } : {}), ...where,
    }
  }
  if (r.role === 'agent') {
    if (r.part_json === null) throw new Error(`chat_messages ${r.id}: an agent row without a part`)
    return { id: r.id, role: 'agent', part: JSON.parse(r.part_json), trace: extra.trace ?? r.turn_id, ...(r.model === null ? {} : { model: r.model }), ...where }
  }
  // An end row (projection.ts): how its turn ended, for the client to put in words.
  const end: TurnEnd | null = extra.failure !== undefined
    ? { failure: extra.failure, retryQuestion: extra.retryQuestion ?? '', ...(extra.cheaper === undefined ? {} : { cheaper: extra.cheaper }) }
    : extra.outcome !== undefined ? { outcome: extra.outcome } : extra.why !== undefined ? { why: extra.why } : null
  // A file note's row (projection.ts `noteRow`): which note, for the client to put in words.
  const note: FileNote | null = extra.refused !== undefined ? { refused: extra.refused } : extra.leftOut !== undefined ? { leftOut: extra.leftOut } : null
  return { id: r.id, role: 'event', text: r.text, ...(end === null ? {} : { end }), ...(note === null ? {} : { note }), ...where }
}

export function chatStore(deps: { db: D1Database }): ChatStore {
  const { db } = deps
  const get = async (chatId: string) => {
    const r = await first<ChatRow>(db, stmt(`SELECT ${CHAT_COLUMNS} FROM chats WHERE id = ?`, chatId))
    return r ? record(r) : null
  }
  /** A guarded write: the changed chat, or the chat as it is (`conflict`), or null when it isn't the owner's. */
  const revWrite = async (chatId: string, ownerId: string, set: string, value: string | number | null, ifRev: number, at: At): Promise<RevWrite> => {
    const [res] = await runBatch(db, [stmt(
      `UPDATE chats SET ${set} = ?, rev = rev + 1, req_id = ? WHERE id = ? AND owner_id = ? AND rev = ? RETURNING ${CHAT_COLUMNS}`,
      value, at.requestId, chatId, ownerId, ifRev)])
    const changed = (res.results as ChatRow[])[0]
    if (changed) return { ok: record(changed) }
    const now = await get(chatId)
    return now && now.ownerId === ownerId ? { conflict: now } : null
  }
  return {
    async ownerOf(chatId) {
      const row = await first<{ owner_id: string; deleted_at_ms: number | null }>(db, stmt('SELECT owner_id, deleted_at_ms FROM chats WHERE id = ?', chatId))
      return row ? { ownerId: row.owner_id, deleted: row.deleted_at_ms !== null } : null
    },
    async recordAgentLine(action, at) {
      await runBatch(db, [auditInsert({ atMs: at.nowMs, actorId: at.actorId, args: { action }, target: null, requestId: at.requestId }, null)])
    },
    async recordTaskRevive(r, at) {
      await runBatch(db, [auditInsert({
        atMs: at.nowMs, actorId: SYSTEM_MEMBER_ID, args: { action: 'ops_task_revive', kind: r.kind, id: r.id, result: r.result, by: 'release' }, target: null,
        requestId: at.requestId,
      }, null)])
    },
    get,
    async list(q) {
      const where = ['owner_id = ?', q.deleted ? 'deleted_at_ms IS NOT NULL' : 'deleted_at_ms IS NULL']
      const params: (string | number)[] = [q.ownerId]
      if (q.after) { where.push('(last_at_ms < ? OR (last_at_ms = ? AND id < ?))'); params.push(q.after.atMs, q.after.atMs, q.after.id) }
      const rows = await all<ChatRow>(db, stmt(
        `SELECT ${CHAT_COLUMNS} FROM chats WHERE ${where.join(' AND ')} ORDER BY last_at_ms DESC, id DESC LIMIT ?`, ...params, q.limit))
      return rows.map(record)
    },
    async pinned(ownerId) {
      const rows = await all<ChatRow>(db, stmt(
        `SELECT ${CHAT_COLUMNS} FROM chats WHERE owner_id = ? AND deleted_at_ms IS NULL AND pinned = 1 ORDER BY last_at_ms DESC, id DESC`, ownerId))
      return rows.map(record)
    },
    async create(chat, at) {
      // The person who starts a chat is in it: opened as it's made.
      await runBatch(db, [stmt(
        'INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms, opened_at_ms, req_id) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING',
        chat.id, at.actorId, chat.title, at.nowMs, at.nowMs, at.nowMs, at.requestId)])
      const saved = await get(chat.id)
      if (!saved) throw new Error(`chats ${chat.id}: not there after its insert`)
      return saved
    },
    setTitle: (chatId, ownerId, title, ifRev, at) => revWrite(chatId, ownerId, 'custom_title', title, ifRev, at),
    setPinned: (chatId, ownerId, pinned, ifRev, at) => revWrite(chatId, ownerId, 'pinned', pinned ? 1 : 0, ifRev, at),
    async markOpened(chatId, ownerId, at) {
      const [res] = await runBatch(db, [stmt(
        `UPDATE chats SET opened_at_ms = MAX(COALESCE(opened_at_ms, 0), ?) WHERE id = ? AND owner_id = ? RETURNING ${CHAT_COLUMNS}`,
        at.nowMs, chatId, ownerId)])
      const r = (res.results as ChatRow[])[0]
      return r ? record(r) : null
    },
    async statesOf(chatIds) {
      const rows = await all<{ id: string; owner_id: string; rev: number; deleted_at_ms: number | null }>(db,
        stmt(`SELECT id, owner_id, rev, deleted_at_ms FROM chats WHERE id IN (${marks(chatIds.length)})`, ...chatIds))
      return new Map(rows.map(r => [r.id, { ownerId: r.owner_id, rev: r.rev, deleted: r.deleted_at_ms !== null }]))
    },
    async markDeleted(chatIds, ownerId, at) {
      const results = await runBatch(db, [
        stmt(`UPDATE chats SET deleted_at_ms = COALESCE(deleted_at_ms, ?), rev = rev + 1, req_id = ? WHERE id IN (${marks(chatIds.length)}) AND owner_id = ?`,
          at.nowMs, at.requestId, ...chatIds, ownerId),
        // The chats' waiting and approved actions are withdrawn in the same batch.
        ...withdrawForDeletedChats(chatIds, ownerId, at),
        readBack(chatIds),
      ])
      return inOrder(chatIds, results[results.length - 1]!.results as ChatRow[])
    },
    async restore(chats, chatIds, ownerId, at) {
      // `{ id: rev }` as one bound JSON value (50 pairs would pass D1's 100 bound parameters), read with `json_each`:
      // https://developers.cloudflare.com/d1/sql-api/query-json/ (read 2026-11-21). The count is over the chats still
      // deleted at their rev, so one that moved leaves every row as it was.
      const want = JSON.stringify(Object.fromEntries(chats.map(c => [c.id, c.rev])))
      const writes = chats.length === 0 ? [] : [stmt(
        `UPDATE chats SET deleted_at_ms = NULL, rev = rev + 1, req_id = ? WHERE id IN (SELECT key FROM json_each(?))
          AND (SELECT COUNT(*) FROM chats c JOIN json_each(?) w ON w.key = c.id AND w.value = c.rev
            WHERE c.owner_id = ? AND c.deleted_at_ms IS NOT NULL) = ?`,
        at.requestId, want, want, ownerId, chats.length)]
      const results = await runBatch(db, [...writes, readBack(chatIds)])
      const applied = writes.length === 0 || results[0].meta.changes === chats.length
      return { records: inOrder(chatIds, results[writes.length].results as ChatRow[]), applied }
    },
    async messages(chatId, beforePos, limit) {
      const rows = await all<MessageRow>(db, beforePos === null
        ? stmt(`SELECT ${MESSAGE_COLUMNS} FROM chat_messages WHERE chat_id = ? AND ${SHOWN} ORDER BY pos DESC LIMIT ?`, chatId, limit)
        : stmt(`SELECT ${MESSAGE_COLUMNS} FROM chat_messages WHERE chat_id = ? AND pos < ? AND ${SHOWN} ORDER BY pos DESC LIMIT ?`, chatId, beforePos, limit))
      return rows.map(message)
    },
    async page(chatId, ownerId, beforePos, size) {
      // The page's rows, the owner's only; `n` of them: `size + 1` for the page and whether there are older ones, `size`
      // for where the page ends.
      const rows = (n: number) => stmt(
        `SELECT ${MESSAGE_COLUMNS} FROM chat_messages WHERE chat_id = ? AND chat_id IN (SELECT id FROM chats WHERE id = ? AND owner_id = ?)
          ${beforePos === null ? '' : 'AND pos < ?'} AND ${SHOWN} ORDER BY pos DESC LIMIT ?`,
        chatId, chatId, ownerId, ...(beforePos === null ? [] : [beforePos]), n)
      const pageRows = rows(size)
      // The turns whose files and cards it shows: every turn with a row down to the page's oldest, one no page shows (`SHOWN`)
      // too. A question's resume may hold nothing else and still ask the next question.
      const turns = stmt(
        `SELECT turn_id FROM chat_messages WHERE chat_id = ? ${beforePos === null ? '' : 'AND pos < ?'} AND pos >= (SELECT MIN(pos) FROM (${pageRows.sql}))`,
        chatId, ...(beforePos === null ? [] : [beforePos]), ...pageRows.params)
      const [chatRes, msgRes, owedRes, fileRes, placeRes] = await runBatch(db, [
        stmt(`SELECT ${CHAT_COLUMNS} FROM chats WHERE id = ? AND owner_id = ?`, chatId, ownerId),
        rows(size + 1),
        stmt(
          `SELECT q.id, a.turn_id, a.run_id, a.pos, a.model, a.at_ms FROM questions q
             JOIN chat_messages a ON a.chat_id = q.chat_id AND a.pos = (SELECT MAX(m.pos) FROM chat_messages m WHERE m.chat_id = q.chat_id AND m.turn_id = q.turn_id AND m.role <> 'event')
            WHERE q.chat_id = ? AND q.turn_id IN (${turns.sql})
              AND NOT EXISTS (SELECT 1 FROM chat_messages m WHERE m.chat_id = q.chat_id AND m.turn_id = q.turn_id AND json_extract(m.part_json, '$.type') = 'question')
            ORDER BY q.created_at_ms, q.id`, chatId, ...turns.params),
        savedOfTurnsStmt(chatId, turns),
        placeStmt(chatId),
      ])
      const chat = (chatRes.results as unknown as ChatRow[])[0]
      if (!chat) return null
      const stored = (msgRes.results as unknown as MessageRow[]).map(message)
      const page = stored.slice(0, size)
      const out = [...page]
      for (const q of owedRes.results as unknown as (Pick<MessageRow, 'turn_id' | 'run_id' | 'pos' | 'model' | 'at_ms'> & { id: string })[]) {
        // Only on the page that holds the turn's last message; an older page of a turn that straddles two never adds it.
        if (q.pos < page.at(-1)!.pos || (beforePos !== null && q.pos >= beforePos)) continue
        // The page is newest first, so the card goes after that message in the list and shares its position (a page is read
        // in order of position, and a tie keeps the list's order). A message no page shows leaves its place to the card.
        const older = out.findIndex(m => m.pos < q.pos)
        out.splice(older < 0 ? out.length : older, 0, {
          id: `${q.turn_id}.q`, role: 'agent', part: { type: 'question', questionId: q.id }, trace: q.turn_id, turnId: q.turn_id, runId: q.run_id,
          pos: q.pos, at: instant(q.at_ms), ...(q.model === null ? {} : { model: q.model }),
        })
      }
      return { chat: record(chat), messages: out, files: (fileRes.results as TurnFileRow[]).map(turnFileOf), next: stored.length > size ? page.at(-1)!.pos : null, slack: placeFrom((placeRes.results as unknown as PlaceRow[])[0]) }
    },
  }
}

/**
 * Makes the chat if it isn't there: idempotent by id, for any member owner, the system member (`m_system`,
 * the routine chats) included. A chat that exists keeps its title and everything else. Throws when the id belongs to
 * another owner (a routine's derived id colliding with a person's chat): never a silent share.
 */
export async function ensureChat(db: D1Database, c: { id: string; ownerId: string; title: string }, nowMs: number = Date.now()): Promise<void> {
  await db.prepare('INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING')
    .bind(c.id, c.ownerId, c.title, nowMs, nowMs).run()
  const row = await db.prepare('SELECT owner_id FROM chats WHERE id = ?').bind(c.id).first<{ owner_id: string }>()
  if (!row || row.owner_id !== c.ownerId) throw new Error('ensureChat: the chat id belongs to another owner')
}

/**
 * A new chat's short title (the runner's `title` event, cleaned) in place of its first message, while the person hasn't
 * named the chat (`custom_title` NULL): a title they gave is never replaced, and clearing it later shows this one. The
 * rev doesn't move (a rename or pin sent with the rev the person read still applies). True when the row changed.
 */
export async function setShortTitle(db: D1Database, c: { chatId: string; ownerId: string; title: string }): Promise<boolean> {
  const r = await db.prepare('UPDATE chats SET title = ? WHERE id = ? AND owner_id = ? AND custom_title IS NULL AND title != ?')
    .bind(c.title, c.chatId, c.ownerId, c.title).run()
  return r.meta.changes > 0
}

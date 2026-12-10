// A new chat's id held for the person whose page prepared it (`SESSION_PRESTART`, prestart.ts): the object's two
// tables, and the two reads the turn engine makes of them (core-start.ts: a send's admission and the first start).
import { SPARE_LIFE_MS } from '../../../shared/protocol/spare.ts'

/** How long a prepared chat id is held for its person: a spare's own life. */
export const PRESTART_HOLD_MS = SPARE_LIFE_MS
/** One counted signal per person per this long. */
export const PREPARE_EVERY_MS = 30_000

export function createPrestartTables(sql: SqlStorage) {
  sql.exec(`CREATE TABLE IF NOT EXISTS prestart_chats (chat_id TEXT PRIMARY KEY, owner_id TEXT NOT NULL,
    session_id TEXT NOT NULL, until_ms INTEGER NOT NULL)`)
  sql.exec('CREATE TABLE IF NOT EXISTS prestart_people (member_id TEXT PRIMARY KEY, at_ms INTEGER NOT NULL)')
}

/** Whether another person holds this chat id now (a send naming it is then refused as another person's chat). */
export function reservedByOther(sql: SqlStorage, chatId: string, memberId: string, nowMs: number): boolean {
  return sql.exec('SELECT 1 FROM prestart_chats WHERE chat_id = ? AND owner_id != ? AND until_ms > ?', chatId, memberId, nowMs).toArray().length > 0
}

/**
 * The session id the chat's spare was started under, when its owner holds it, and the hold is gone either way: the
 * chat's first start uses it (a spare can outlive the hold by its own set-up, so an ended hold of the owner's still counts).
 */
export function takeReserved(sql: SqlStorage, chatId: string, ownerId: string): string | null {
  const row = sql.exec<{ owner_id: string; session_id: string }>('DELETE FROM prestart_chats WHERE chat_id = ? RETURNING owner_id, session_id', chatId).toArray()[0]
  return row !== undefined && row.owner_id === ownerId ? row.session_id : null
}


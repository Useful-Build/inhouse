// A new chat's id held for the person whose page prepared it (`SESSION_PRESTART`, prestart.ts): the object's two
// tables, and the two reads the turn engine makes of them (core-start.ts: a send's admission and the first start).
import { SPARE_LIFE_MS } from '../../../shared/protocol/spare.ts'

/** How long a prepared chat id is held for its person: a spare's own life. */
export const PRESTART_HOLD_MS = SPARE_LIFE_MS
/** A chat's signal counts once per this long, and a person's signals come back one per this long after a burst. */
export const PREPARE_EVERY_MS = 30_000
/** The signals a person may spend at once: three tasks opened in a row, and the page they started from. */
export const PREPARE_BURST = 4

export function createPrestartTables(sql: SqlStorage) {
  sql.exec(`CREATE TABLE IF NOT EXISTS prestart_chats (chat_id TEXT PRIMARY KEY, owner_id TEXT NOT NULL,
    session_id TEXT NOT NULL, until_ms INTEGER NOT NULL)`)
  sql.exec('CREATE TABLE IF NOT EXISTS prestart_people (member_id TEXT PRIMARY KEY, at_ms INTEGER NOT NULL)')
}

/**
 * Spends one of the person's signals; false when none is left. `at_ms` is the time their spent signals reach to at one
 * per `PREPARE_EVERY_MS`: never further back than the burst, never past now (a row past it: the clock stepped back). No row: the whole burst.
 */
export function spendSignal(sql: SqlStorage, memberId: string, nowMs: number): boolean {
  // Rows this old are a whole burst again, and so is one from a clock that has since stepped back: waiting for it to catch up could take hours.
  sql.exec('DELETE FROM prestart_people WHERE at_ms <= ? OR at_ms > ?', nowMs - PREPARE_BURST * PREPARE_EVERY_MS, nowMs)
  const from = sql.exec<{ at_ms: number }>('SELECT at_ms FROM prestart_people WHERE member_id = ?', memberId).toArray()[0]?.at_ms ?? nowMs - PREPARE_BURST * PREPARE_EVERY_MS
  if (from + PREPARE_EVERY_MS > nowMs) return false
  sql.exec('INSERT OR REPLACE INTO prestart_people (member_id, at_ms) VALUES (?, ?)', memberId, from + PREPARE_EVERY_MS)
  return true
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


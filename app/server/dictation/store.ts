// Dictation's D1 store: the member's rate limit and the usage record, one row per transcription. No audio, no text.
import { first, runBatch, stmt } from '../db/sql.ts'

/** At most this many transcriptions per member in a rolling `RATE_WINDOW_MS`. */
export const RATE_LIMIT = 12
export const RATE_WINDOW_MS = 60_000

export interface DictationStore {
  /** Books one use for the member unless they already have `RATE_LIMIT` in the last window (one statement, so two requests at once can't both pass). Answers the row's id, or null when over the limit. */
  claim(memberId: string, nowMs: number): Promise<number | null>
  /** Records the audio time (kept in milliseconds) the model reported for a claimed use. */
  settle(id: number, seconds: number): Promise<void>
  /** The member's recorded audio seconds since `sinceMs` (the usage figure). */
  seconds(memberId: string, sinceMs: number): Promise<number>
}

export function dictationStore(deps: { db: D1Database }): DictationStore {
  const { db } = deps
  return {
    async claim(memberId, nowMs) {
      const [done] = await runBatch(db, [stmt(
        `INSERT INTO dictation_uses (member_id, at_ms)
         SELECT ?, ? WHERE (SELECT COUNT(*) FROM dictation_uses WHERE member_id = ? AND at_ms > ?) < ?`,
        memberId, nowMs, memberId, nowMs - RATE_WINDOW_MS, RATE_LIMIT,
      )])
      return done.meta.changes === 1 ? done.meta.last_row_id : null
    },
    async settle(id, seconds) {
      await runBatch(db, [stmt('UPDATE dictation_uses SET audio_ms = ? WHERE id = ?', Math.round(seconds * 1000), id)])
    },
    async seconds(memberId, sinceMs) {
      return ((await first<{ s: number | null }>(db, stmt('SELECT SUM(audio_ms) AS s FROM dictation_uses WHERE member_id = ? AND at_ms >= ?', memberId, sinceMs)))?.s ?? 0) / 1000
    },
  }
}

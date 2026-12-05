// Dictation's D1 store: the member's rate limits and the usage record, one row per transcription. No audio, no text.
import { first, runBatch, stmt } from '../db/sql.ts'

/** At most this many transcriptions per member in a rolling `RATE_WINDOW_MS`. */
export const RATE_LIMIT = 12
export const RATE_WINDOW_MS = 60_000
/** And at most an hour of audio per member in a rolling day (a cost cap). */
export const DAILY_AUDIO_MS = 60 * 60_000
export const DAY_MS = 86_400_000
/** A use whose audio time isn't known yet (the model hasn't answered, or failed) counts as a full clip. */
const PENDING_AUDIO_MS = 60_000

export type Claim = { id: number } | { refused: 'rate' | 'daily' }

export interface DictationStore {
  /** Books one use for the member unless they already have `RATE_LIMIT` in the last minute or an hour of audio in the last day (one statement, so two requests at once can't both pass). */
  claim(memberId: string, nowMs: number): Promise<Claim>
  /** Records the audio time (kept in milliseconds) the model reported for a claimed use. */
  settle(id: number, seconds: number): Promise<void>
}

export function dictationStore(deps: { db: D1Database }): DictationStore {
  const { db } = deps
  const minuteCount = 'SELECT COUNT(*) FROM dictation_uses WHERE member_id = ? AND at_ms > ?'
  const dayAudio = `SELECT COALESCE(SUM(COALESCE(audio_ms, ${PENDING_AUDIO_MS})), 0) FROM dictation_uses WHERE member_id = ? AND at_ms > ?`
  return {
    async claim(memberId, nowMs) {
      const [done] = await runBatch(db, [stmt(
        `INSERT INTO dictation_uses (member_id, at_ms)
         SELECT ?, ? WHERE (${minuteCount}) < ? AND (${dayAudio}) < ?`,
        memberId, nowMs, memberId, nowMs - RATE_WINDOW_MS, RATE_LIMIT, memberId, nowMs - DAY_MS, DAILY_AUDIO_MS,
      )])
      if (done.meta.changes === 1) return { id: done.meta.last_row_id }
      // Refused: which limit, for the words. (Only the answer's wording depends on this read, not the refusal.)
      const recent = await first<{ n: number }>(db, stmt(`SELECT (${minuteCount}) AS n`, memberId, nowMs - RATE_WINDOW_MS))
      return { refused: (recent?.n ?? 0) >= RATE_LIMIT ? 'rate' : 'daily' }
    },
    async settle(id, seconds) {
      await runBatch(db, [stmt('UPDATE dictation_uses SET audio_ms = ? WHERE id = ?', Math.round(seconds * 1000), id)])
    },
  }
}

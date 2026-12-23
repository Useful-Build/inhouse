// Prompt v9: what the time line at the end of a turn's prompt reads from D1 when the turn starts (core.ts
// `turnFacts`): the brand's time zone (`g:tz`, the day a use counts toward, outbox/facts.ts) and the turn owner's role.
// Server facts only. A routine's turn (the system member, not a person) has no role. A stored time zone no runtime knows
// throws, and the turn gets the UTC-only time line instead (logged). And whether the task is a Slack thread, with Inhouse on there.
import { brandTimeZone } from '../../outbox/facts.ts'
import { first, stmt } from '../../db/sql.ts'
import type { TurnFacts } from '../../prompt/turn-context.ts'

export function turnFactsOf(db: D1Database): (ownerId: string, chatId: string) => Promise<TurnFacts> {
  return async (ownerId, chatId) => {
    const [timeZone, row] = await Promise.all([
      brandTimeZone(db),
      first<{ role: string | null; shared: number | null }>(db, stmt(`SELECT (SELECT role FROM members WHERE id = ? AND kind = 'person') AS role,
        (SELECT t.shared FROM slack_threads t JOIN slack_settings s ON s.is_on = 1 WHERE t.chat_id = ?) AS shared`, ownerId, chatId)),
    ])
    const { role, shared } = row!
    return { timeZone, role: role === 'admin' || role === 'member' ? role : null, ...(shared === null ? {} : { slack: shared === 1 ? 'channel' : 'direct' }) }
  }
}

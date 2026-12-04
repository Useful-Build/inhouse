// Prompt v9 (S-05): what the time line at the end of a turn's prompt reads from D1 when the turn starts (core.ts
// `turnFacts`): the brand's time zone (`g:tz`, the day a use counts toward, outbox/facts.ts) and the turn owner's role.
// Server facts only. A routine's turn (the system member, not a person) has no role. A stored time zone no runtime knows
// throws, and the turn gets the UTC-only time line instead (logged).
import { brandTimeZone } from '../../outbox/facts.ts'
import { first, stmt } from '../../db/sql.ts'
import type { TurnFacts } from '../../prompt/turn-context.ts'

export function turnFactsOf(db: D1Database): (ownerId: string) => Promise<TurnFacts> {
  return async ownerId => {
    const [timeZone, row] = await Promise.all([
      brandTimeZone(db),
      first<{ role: string | null }>(db, stmt("SELECT role FROM members WHERE id = ? AND kind = 'person'", ownerId)),
    ])
    return { timeZone, role: row?.role === 'admin' ? 'admin' : row?.role === 'member' ? 'member' : null }
  }
}

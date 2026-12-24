// The saved notes: the facts a task's agent is handed with its first message, so a rule nobody mentions is still used.
// They hold what the memory tools would answer the same reader and nothing more: the person's own active facts and the
// team's, and the team's alone in a routine's run or a chat others read (`othersRead`, as the tools ask it).
// A tool's answer passes the leak check and a prompt doesn't, so a fact holding what that check looks for (an id, an
// email, an order number), a phone or a card number stays out: it is counted, and `memory_search` finds it.
import { all, stmt } from '../../../db/sql.ts'
import { SYSTEM_MEMBER_ID } from '../../../db/ids.ts'
import { othersRead } from '../../../slack/shared.ts'
import { extractTokens } from '../../../../shared/taint/tokens.ts'
import { personalDataIn } from './personal-data.ts'
import { factVisible } from './visibility.ts'

export interface SavedNotes {
  /** Others read the chat. */
  shared: boolean
  /** The notes are one person's (their facts with the team's), not a routine's or a shared chat's. */
  person: boolean
  /** Every fact the reader may see; `facts` holds the first of them, in the order they are shown. */
  total: number
  facts: { scope: 'brand' | 'person'; text: string; changedAtMs: number }[]
}

/** About 70 facts of normal length. */
export const NOTES_MAX_CHARS = 6000
/** More facts than the notes can ever show, so a large memory isn't read whole at every start. */
const READ_MAX = 500

/** Reads the facts for a turn: the person's own first (nothing in a request hints at a preference), latest change first. */
export function savedNotesOf(db: D1Database): (ownerId: string, chatId: string) => Promise<SavedNotes> {
  return async (ownerId, chatId) => {
    const shared = await othersRead(db, chatId)
    const reader = shared ? SYSTEM_MEMBER_ID : ownerId
    const rows = await all<{ scope: 'brand' | 'person'; text: string; updated_at_ms: number; total: number }>(db, stmt(
      `SELECT m.scope, m.text, m.updated_at_ms, COUNT(*) OVER () AS total FROM memories m WHERE ${factVisible('m')}
       ORDER BY m.scope = 'person' DESC, m.updated_at_ms DESC, m.n DESC LIMIT ?`, reader, READ_MAX))
    return {
      shared, person: reader !== SYSTEM_MEMBER_ID, total: rows[0]?.total ?? 0,
      facts: rows.map(r => ({ scope: r.scope, text: r.text, changedAtMs: r.updated_at_ms })),
    }
  }
}

/** A street address stays in: the leak check doesn't look for one, and where returns go is what a team saves. */
function staysOut(text: string): boolean {
  const kind = personalDataIn(text)
  return extractTokens(text).length > 0 || (kind !== null && kind !== 'address')
}

const month = new Intl.DateTimeFormat('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' })
/** A fact as one line with no square bracket, so nothing in it can pass for a line from Inhouse. */
const line = (f: SavedNotes['facts'][number]) =>
  `- ${f.text.replace(/[\s\p{Cc}]+/gu, ' ').trim().replaceAll('[', '(').replaceAll(']', ')')} (${month.format(f.changedAtMs)})`

function render(shown: SavedNotes['facts'], hidden: number): string {
  const part = (title: string, scope: 'brand' | 'person') => {
    const lines = shown.filter(f => f.scope === scope).map(line)
    return lines.length === 0 ? [] : [title, ...lines]
  }
  return `[${[
    'Inhouse: saved notes as of now, in place of any earlier ones in this chat. Facts people told Inhouse, with when each last changed.',
    ...part('This person:', 'person'),
    ...part('The team:', 'brand'),
    ...(hidden === 0 ? [] : [hidden === 1 ? "1 more isn't shown: memory_search finds it." : `${hidden} more aren't shown: memory_search finds them.`]),
  ].join('\n')}]`
}

/** The notes in at most `max` characters, the facts that don't fit counted; null when not even that fits. */
export function notesText(notes: SavedNotes, max: number): string | null {
  if (notes.total === 0) {
    const none = `[Inhouse: nothing is saved yet about this brand${notes.person ? ' or this person' : ''}.]`
    return none.length <= max ? none : null
  }
  let shown: SavedNotes['facts'] = []
  let text = render(shown, notes.total)
  for (const f of notes.facts) {
    if (staysOut(f.text)) continue
    const next = render([...shown, f], notes.total - shown.length - 1)
    if (next.length > max) break
    shown = [...shown, f]
    text = next
  }
  return text.length <= max ? text : null
}

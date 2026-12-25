// The saved notes: the facts a task's agent is handed with its first message, so a rule nobody mentions is still used.
// They hold what the memory tools would answer the same reader and nothing more: the person's own active facts and the
// team's, and the team's alone in a routine's run or a chat others read (`othersRead`, as the tools ask it).
// What a tool answers is checked and a prompt isn't, so a fact holding what that check looks for (an id, an
// email, an order number), a phone or a card number stays out: it is counted, and `memory_search` finds it.
import { SYSTEM_MEMBER_ID } from '../../../db/ids.ts'
import { othersRead } from '../../../slack/shared.ts'
import { extractTokens } from '../../../../shared/taint/tokens.ts'
import { personalDataIn } from './personal-data.ts'
import { memoryStore } from './store.ts'
import type { CountingFact } from './store.ts'

export interface SavedNotes {
  /** Others read the chat. */
  shared: boolean
  /** The notes are one person's (their facts with the team's), not a routine's or a shared chat's. */
  person: boolean
  /** Every fact the reader may see; `facts` holds the first of them, in the order they are shown. */
  total: number
  facts: CountingFact[]
}

/** About 70 facts of normal length. */
export const NOTES_MAX_CHARS = 6000

/** Reads the facts for a turn: the person's own first (nothing in a request hints at a preference), latest change first. */
export function savedNotesOf(db: D1Database): (ownerId: string, chatId: string) => Promise<SavedNotes> {
  return async (ownerId, chatId) => {
    const shared = await othersRead(db, chatId)
    const person = !shared && ownerId !== SYSTEM_MEMBER_ID
    const all = await memoryStore({ db }).counting(person ? ownerId : null)
    return { shared, person, total: all.length, facts: [...all.filter(f => f.scope === 'person'), ...all.filter(f => f.scope === 'brand')] }
  }
}

/** A street address stays in: the check on a tool's answer doesn't look for one, and where returns go is what a team saves. */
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

/**
 * The notes in at most `max` characters, the facts that don't fit counted; null when not even that fits. The person's own
 * facts take at most half before the team's get their room, then what the team's leave.
 */
export function notesText(notes: SavedNotes, max: number): string | null {
  if (notes.total === 0) {
    const none = `[Inhouse: nothing is saved yet about this brand${notes.person ? ' or this person' : ''}.]`
    return none.length <= max ? none : null
  }
  let shown: SavedNotes['facts'] = []
  let text = render(shown, notes.total)
  /** Shows the facts that fit in `limit`, in order; gives those from the first that doesn't. */
  const add = (facts: SavedNotes['facts'], limit: number): SavedNotes['facts'] => {
    for (const [i, f] of facts.entries()) {
      if (staysOut(f.text)) continue
      const next = render([...shown, f], notes.total - shown.length - 1)
      if (next.length > limit) return facts.slice(i)
      shown = [...shown, f]
      text = next
    }
    return []
  }
  const own = add(notes.facts.filter(f => f.scope === 'person'), max / 2)
  add(notes.facts.filter(f => f.scope === 'brand'), max)
  add(own, max)
  return text.length <= max ? text : null
}

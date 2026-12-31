// A routine run, opened from its line in Last runs (route 175): what the run wrote, oldest first, and the words for
// "Ask about this", which starts the person's own chat with the report as its quote.
import type { MessagePart, RoutineRunOutcome, StoredMessage } from '../agent/types'
import { isRunReportId } from '../../shared/run-report-id'
import { turnLayout } from './chat/bubbles'

/** How the run ended, as the run's header says it: "Weekly numbers report · Today, 6:00 AM · Finished". */
export const RUN_OUTCOME: Record<RoutineRunOutcome, string> = { done: 'Finished', failed: 'Stopped before it finished', skipped: 'Skipped', running: 'Running' }

/**
 * The report in a page of the run's chat (newest first, as route 175 answers), oldest first. The prompt isn't shown: the
 * routine's panel has its instruction, for whoever may manage it. Neither are the notes the agent wrote while it worked: the texts a thread folds into its steps row
 * (`turnLayout`), when they are one line and no card follows. The page has no steps row to open, so what is left out here
 * is gone, and losing a finding is worse than showing a stray note: a longer text stays, and so does the line before a
 * card, which often holds what was found. A turn ends where its id does, not only at another row: one that carries on
 * after an answered question or a job's step comes with no row before it.
 */
export function reportParts(messages: readonly StoredMessage[]): { id: string; part: MessagePart; trace: string }[] {
  const turns: Extract<StoredMessage, { role: 'agent' }>[][] = [[]]
  for (const m of [...messages].sort((a, b) => a.pos - b.pos)) {
    if (m.role !== 'agent') turns.push([])
    else if (turns.at(-1)!.at(-1)?.turnId === m.turnId) turns.at(-1)!.push(m)
    else turns.push([m])
  }
  return turns.flatMap(ms => {
    const folded = new Set(turnLayout(ms).folded.map(m => m.id))
    const isNote = (m: (typeof ms)[number], next: MessagePart | undefined) =>
      folded.has(m.id) && m.part.type === 'text' && !m.part.text.trim().includes('\n') && next?.type !== 'ask' && next?.type !== 'question'
    return ms.filter((m, i) => !isNote(m, ms[i + 1]?.part)).map(m => ({ id: m.id, part: m.part, trace: m.trace }))
  })
}

/** The pages of a run's chat read so far, newest first, and the cursor for the next older page (null: none). */
export interface RunPages { messages: StoredMessage[]; next: string | null }

/**
 * The run's pages after its newest page was read again: that page as it is now, then whatever else was already read
 * (older pages), with the cursor those pages left. A message keeps one place by its id, so a report that stood in for a
 * run still going is replaced by the run's own when it ends. When the new page shares no message with what was read,
 * more than a page was written in between: joining them would leave a hole "Show earlier" can't fill, so the new page
 * and its cursor stand alone. The run's report (`chatId`'s) is on every newest page (`isRunReportId`), so it never counts as shared.
 */
export function withNewestPage(read: RunPages, newest: RunPages, chatId: string): RunPages {
  const ids = new Set(newest.messages.map(m => m.id))
  if (!read.messages.some(m => ids.has(m.id) && !isRunReportId(m.id, chatId))) return { messages: [...newest.messages], next: newest.next }
  return { messages: [...newest.messages, ...read.messages.filter(m => !ids.has(m.id))], next: read.next }
}

/** A send's quote is at most this long (the send contract's `quote`). */
export const QUOTE_MAX = 4000

/**
 * The report's words as a chat's quote: its text parts, oldest first, cut at a word with "…" when longer than the quote
 * may be. Empty when the run wrote no text.
 */
export function reportQuote(parts: readonly { part: MessagePart }[], max = QUOTE_MAX): string {
  const text = parts.flatMap(({ part }) => (part.type === 'text' && part.text.trim() ? [part.text.trim()] : [])).join('\n\n')
  if (text.length <= max) return text
  const cut = text.slice(0, max - 1)
  const space = cut.search(/\s\S*$/)
  return `${(space > 0 ? cut.slice(0, space) : cut).trimEnd()}…`
}

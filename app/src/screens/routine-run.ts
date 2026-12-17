// A routine run, opened from its line in Last runs (route 175): what the run wrote, oldest first, and the words for
// "Ask about this", which starts the person's own chat with the report as its quote.
import type { MessagePart, RoutineRunOutcome, StoredMessage } from '../agent/types'

/** How the run ended, as the run's header says it: "Weekly numbers report · Today, 6:00 AM · Finished". */
export const RUN_OUTCOME: Record<RoutineRunOutcome, string> = { done: 'Finished', failed: 'Stopped before it finished', skipped: 'Skipped', running: 'Running' }

/** The agent's parts of a page of the run's chat (newest first, as route 175 answers), oldest first. The prompt isn't shown: the routine's panel has it. */
export function reportParts(messages: readonly StoredMessage[]): { id: string; part: MessagePart; trace: string }[] {
  return [...messages].sort((a, b) => a.pos - b.pos).flatMap(m => (m.role === 'agent' ? [{ id: m.id, part: m.part, trace: m.trace }] : []))
}

/**
 * The run's messages after its newest page was read again: that page as it is now, then whatever else was already read
 * (older pages). A message keeps one place by its id, so a report that stood in for a run still going is replaced by the
 * run's own when it ends.
 */
export function withNewestPage(read: readonly StoredMessage[], newest: readonly StoredMessage[]): StoredMessage[] {
  const ids = new Set(newest.map(m => m.id))
  return [...newest, ...read.filter(m => !ids.has(m.id))]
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

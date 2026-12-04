// Chat bubbles, option B (U-02, Wasim's pick 2026-12-03; mockups in verify/stage1-build/chat-bubbles-mockups.html). While a
// turn is live every part draws in its own place, in order: each text part as a quiet note bubble, each card where it came.
// When the turn ends the last text part (with a table just before it) steps up into the answer card (the same element as
// the first of them, so it never moves), and the notes
// before it fold into the steps row ("4 updates · 9 steps"). With only one note nothing folds: a row that says "1 update"
// costs more than the bubble it hides. Cards stay where they came.
import type { ChatMessage } from '../../agent/types'
import type { TurnStep } from './view'

export type AgentMsg = Extract<ChatMessage, { role: 'agent' }>

/** How a finished turn draws: `lead` in order above the answer (its notes left out when `folded`), the answer card's parts, then the drafts. */
export interface TurnLayout {
  lead: AgentMsg[]
  /** The notes the steps row holds; empty when nothing folds. */
  folded: AgentMsg[]
  answer: AgentMsg[]
  drafts: AgentMsg[]
}

/** Notes fold only from two up (the mockup's rule). */
export const FOLD_FROM = 2

export function turnLayout(ms: readonly AgentMsg[]): TurnLayout {
  const last = ms.findLastIndex(m => m.part.type === 'text')
  // No text (an error, a card alone): everything in the card as before, drafts after it.
  if (last < 0) return { lead: [], folded: [], answer: ms.filter(m => m.part.type !== 'approval'), drafts: ms.filter(m => m.part.type === 'approval') }
  // A table just before the answer's words is the answer's own (its numbers, then what they mean): it opens the card.
  let first = last
  while (first > 0 && ms[first - 1].part.type === 'table') first--
  const lead = ms.slice(0, first)
  const tail = ms.slice(last + 1)
  const notes = lead.filter(m => m.part.type === 'text')
  return {
    lead,
    folded: notes.length >= FOLD_FROM ? notes : [],
    answer: [...ms.slice(first, last + 1), ...tail.filter(m => m.part.type !== 'approval')],
    drafts: tail.filter(m => m.part.type === 'approval'),
  }
}

/** The row's words for folded notes: "4 updates · 9 steps" (the step count left out until it is known, or when there were none). */
export function foldLabel(notes: number, steps: number | undefined): string {
  const u = `${notes} ${notes === 1 ? 'update' : 'updates'}`
  return steps ? `${u} · ${steps} ${steps === 1 ? 'step' : 'steps'}` : u
}

/**
 * The opened row: each note with the steps that followed it, in order. Steps before the first note come first with no note;
 * steps after the last folded note (the answer was being written) stay with that note.
 */
export function noteGroups(notes: readonly AgentMsg[], steps: readonly TurnStep[]): { note: AgentMsg | null; steps: TurnStep[] }[] {
  const groups: { note: AgentMsg | null; steps: TurnStep[] }[] = [{ note: null, steps: [] }, ...notes.map(note => ({ note, steps: [] as TurnStep[] }))]
  for (const s of steps) groups[Math.min(Math.max(0, s.after), notes.length)].steps.push(s)
  return groups.filter(g => g.note !== null || g.steps.length > 0)
}

/**
 * The thread's row keys (U-02): a question keeps the key it was first shown under (`rowKeyOf`, past the `local-…` rename), and
 * an answer turn is keyed by the question before it and how many turns came since, so the turn the person is waiting for has
 * its row from Send (`pendingTurnKey`) and keeps it when its first part arrives.
 */
export function turnKey(questionKey: string | null, n: number): string {
  return `turn:${questionKey ?? 'top'}:${n}`
}

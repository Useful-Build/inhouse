// Chat bubbles, option B (U-02, Wasim's pick 2026-12-03; mockups in verify/stage1-build/chat-bubbles-mockups.html). While a
// turn is live every part draws in its own place, in order: each text part in the answer card's look, each card where it
// came. When the turn ends the last text part (with a table just before it) becomes the answer card (the same element as
// the first of them, so it never moves), and the notes
// before it fold into the steps row ("Worked for 1m 28s": the answer card stands alone, and the
// row keeps the steps the note led to reachable). Cards stay where they came: a draft or an action card is never pulled into the answer
// card, and keeps its element from live to the end (`turnSlots`); a proposed team rule comes last (`rulesLast`). Once its question is answered or its approval settled, a
// card leaves the thread, live or ended, and its question and how it ended show as steps in the row (`cards`).
import type { ChatMessage } from '../../agent/types'
import type { LiveKind } from './status'
import type { ChatView, TurnStep } from './view'
import { CODE_RUN_TOOL_NAME } from '../../../shared/step-label'

export type AgentMsg = Extract<ChatMessage, { role: 'agent' }>

/**
 * Whether a part folds into the steps row: true for a question or an approval that has settled, false for every part that
 * stays, undefined for a card whose state isn't read yet (shown while live, left out of an ended turn until it is known,
 * so a reload never shows a card that then leaves).
 */
export type Folds = (m: AgentMsg) => boolean | undefined

/** A settled card in the steps row, after `after` of the row's notes (the notes folded before it). */
export interface FoldedCard { m: AgentMsg; after: number }

/** How a finished turn draws: `lead` in order above the answer (its notes left out when `folded`), the answer card's parts, then the drafts. */
export interface TurnLayout {
  lead: AgentMsg[]
  /** The notes the steps row holds; empty when nothing folds. */
  folded: AgentMsg[]
  answer: AgentMsg[]
  /** The cards after the answer that stand on their own (`ownCard`): drafts and actions, and a question when no words came. */
  drafts: AgentMsg[]
  /** The settled cards the steps row holds, in order. */
  cards: FoldedCard[]
}

/** A draft, an action card or a proposed team rule: a card of its own, never inside the answer card. */
export const ownCard = (m: AgentMsg): boolean => m.part.type === 'approval' || m.part.type === 'ask' || m.part.type === 'memory'

/** A proposed team rule's card. */
export const isRule = (m: AgentMsg): boolean => m.part.type === 'memory'

/**
 * The parts with the proposed rules last, live and ended: the agent proposes a rule before it writes its answer, and the
 * person reads what they asked for first.
 */
const rulesLast = (ms: readonly AgentMsg[]): AgentMsg[] => [...ms.filter(m => !isRule(m)), ...ms.filter(isRule)]

/** What asking a stopped answer again hides of `msgs`: all but the cards of its changes and proposed rules, which may still wait or go out. */
export const askedAgain = (msgs: readonly ChatMessage[]): string[] =>
  msgs.filter(m => !(m.role === 'agent' && (m.part.type === 'ask' || m.part.type === 'memory'))).map(m => m.id)

/** Nothing folds: every card stays where it came. */
const NONE: Folds = () => false

export function turnLayout(all: readonly AgentMsg[], folds: Folds = NONE): TurnLayout {
  const ms = rulesLast(all.filter(m => folds(m) === false))
  const at = (m: AgentMsg) => all.indexOf(m)
  const cardsAfter = (notes: readonly AgentMsg[]): FoldedCard[] =>
    all.filter(m => folds(m) === true).map(m => ({ m, after: notes.filter(n => at(n) < at(m)).length }))
  const last = ms.findLastIndex(m => m.part.type === 'text')
  // No text (an error, a card alone): everything in the card as before, drafts after it. A question stands on its own
  // there, as it did live: with no words to answer with, a card around it alone would show empty while the composer
  // asks it (the thread draws nothing for it then).
  if (last < 0) {
    const alone = (m: AgentMsg) => ownCard(m) || m.part.type === 'question'
    return { lead: [], folded: [], answer: ms.filter(m => !alone(m)), drafts: ms.filter(alone), cards: cardsAfter([]) }
  }
  // A table just before the answer's words is the answer's own (its numbers, then what they mean): it opens the card.
  let first = last
  while (first > 0 && ms[first - 1].part.type === 'table') first--
  const lead = ms.slice(0, first)
  const tail = ms.slice(last + 1)
  const notes = lead.filter(m => m.part.type === 'text')
  return {
    lead,
    folded: notes,
    answer: [...ms.slice(first, last + 1), ...tail.filter(m => !ownCard(m))],
    drafts: tail.filter(ownCard),
    cards: cardsAfter(notes),
  }
}

/**
 * A turn's row, in order, each item keyed by `key`: a text part as a note, any other part on its own, and once the turn has
 * ended (`layout`) the answer card, keyed by its first part. A part's key and kind never change between live and the end
 * unless it steps up into the answer card, so React keeps its element (and the card's state) across the turn's end.
 */
export type TurnSlot = { kind: 'note' | 'part'; key: string; m: AgentMsg } | { kind: 'answer'; key: string; ms: AgentMsg[] }

export function turnSlots(ms: readonly AgentMsg[], layout: TurnLayout | null, folds: Folds = NONE, inRow: readonly AgentMsg[] = []): TurnSlot[] {
  const one = (m: AgentMsg): TurnSlot => ({ kind: m.part.type === 'text' ? 'note' : 'part', key: m.id, m })
  // Live, a settled card leaves at once; one not read yet shows (its own loading look) until it is. A note the steps row
  // holds from the start (`rowNotesOf`) is drawn there instead.
  if (!layout) return rulesLast(ms).filter(m => folds(m) !== true && !inRow.includes(m)).map(one)
  const folded = new Set(layout.folded.map(m => m.id))
  return [
    ...layout.lead.filter(m => !folded.has(m.id)).map(one),
    ...(layout.answer.length > 0 ? [{ kind: 'answer' as const, key: layout.answer[0].id, ms: layout.answer }] : []),
    ...layout.drafts.map(one),
  ]
}

/**
 * Code mode's tools, as the SDK names them (one reads tools' types, the other runs a script). The words a
 * model writes just before one are about its code ("Plain JS, no type annotations."), not for the person, so they draw
 * in the steps row from the start, as every note does once the turn ends. A deliberate, narrow exception to option B,
 * where every other live note stays a bubble.
 */
const CODE_MODE_TOOLS: ReadonlySet<string> = new Set([CODE_RUN_TOOL_NAME, 'mcp__apps__code_describe'])

/**
 * A live turn's notes that draw in its steps row from the start: each text part whose next step (the first that came
 * after it, `TurnStep.after`) is a code mode call. With them, the turn's steps with each `after` counted in those notes,
 * as the row lists them (`noteGroups`). Only the live turn's (`trace`) text parts count, as `after` does: a turn resumed
 * after a question shares its block with the turn before it.
 */
export function rowNotesOf(ms: readonly AgentMsg[], steps: readonly TurnStep[], trace: string): { notes: AgentMsg[]; steps: TurnStep[] } {
  const texts = ms.filter(m => m.part.type === 'text' && m.trace === trace)
  const held = texts.map((_, i) => {
    const tool = steps.find(s => s.after === i + 1)?.tool
    return tool !== undefined && CODE_MODE_TOOLS.has(tool)
  })
  const notes = texts.filter((_, i) => held[i])
  return { notes, steps: notes.length === 0 ? [...steps] : steps.map(s => ({ ...s, after: held.slice(0, s.after).filter(Boolean).length })) }
}

/**
 * Whether a live turn's newest stored text part may be the answer: only while it is still the newest thing the run said.
 * A step after it, a block of live words after it, or a live state since (a tool call the model has started to write, or
 * its next model call) makes it a note. Notes now wear the answer card's look too (Chats.tsx `NOTE`), so this no longer
 * changes how the part looks; it keeps the two roles named apart.
 */
export function mayBeAnswer(v: Pick<ChatView, 'writing'> | undefined, live: LiveKind): boolean {
  return v?.writing === true && live === null
}

/** The answer's words for Copy, Reply and a report: the answer card's text, not the progress notes folded above it. */
export function answerText(ms: readonly AgentMsg[]): string {
  const words = (xs: readonly AgentMsg[]) => xs.flatMap(x => (x.part.type === 'text' ? [x.part.text] : [])).join('\n\n')
  return words(turnLayout(ms).answer) || words(ms)
}

/**
 * How long a finished turn worked: the sum of its runs' own lengths (a question's wait for its answer left out), each from
 * `read`: its stored steps summary, else its trace. Null ("Worked") while any run's is unread or unreadable: better no
 * number than one that leaves a run out.
 */
export function workedMsOf(traceIds: readonly string[], read: (id: string) => { durationMs: number } | null | undefined): number | null {
  // A message the client made itself has no turn (''), so no run to count.
  const runs = [...new Set(traceIds.filter(id => id !== ''))].map(read)
  if (runs.length === 0 || runs.some(t => t === null || t === undefined)) return null
  return runs.reduce((n, t) => n + t!.durationMs, 0)
}

/** The row's words for a finished turn: how long it worked ("Worked for 1m 28s"), or "Worked" until that is known. */
export function workedLabel(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return 'Worked'
  const s = Math.max(1, Math.round(ms / 1000))
  if (s < 60) return `Worked for ${s}s`
  if (s < 3600) return `Worked for ${Math.floor(s / 60)}m ${s % 60}s`
  return `Worked for ${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`
}

/** One part of the opened row: a note (none before the first), the steps that followed it, and the cards settled after it. */
export interface NoteGroup { note: AgentMsg | null; steps: TurnStep[]; cards: AgentMsg[] }

/**
 * The opened row: each note with the steps that followed it, then the cards that came after it, in order. Steps and cards
 * before the first note come first with no note; steps after the last folded note (the answer was being written) stay with
 * that note.
 */
export function noteGroups(notes: readonly AgentMsg[], steps: readonly TurnStep[], cards: readonly FoldedCard[] = []): NoteGroup[] {
  const groups: NoteGroup[] = [{ note: null, steps: [], cards: [] }, ...notes.map(note => ({ note, steps: [] as TurnStep[], cards: [] as AgentMsg[] }))]
  const at = (n: number) => groups[Math.min(Math.max(0, n), notes.length)]
  for (const s of steps) at(s.after).steps.push(s)
  for (const c of cards) at(c.after).cards.push(c.m)
  return groups.filter(g => g.note !== null || g.steps.length > 0 || g.cards.length > 0)
}

/**
 * The thread's row keys (U-02): a question keeps the key it was first shown under (`rowKeyOf`, past the `local-…` rename), and
 * an answer turn is keyed by the question before it and how many turns came since, so the turn the person is waiting for has
 * its row from Send (`pendingTurnKey`) and keeps it when its first part arrives.
 */
export function turnKey(questionKey: string | null, n: number): string {
  return `turn:${questionKey ?? 'top'}:${n}`
}

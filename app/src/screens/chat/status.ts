// The chat's status line (Wasim's pick 2026-12-03; its look, the "Quiet line", 2026-12-10). Its state always comes
// from the run, the newest word winning:
//   - Getting started: the server took the send (its answer, never a timer) and nothing of the turn has come yet;
//   - Thinking and Writing your answer: the run's live state (a model call open with no words yet, words being written);
//   - a step's label (its tool's logo beside it), the job's own line, or a notice that holds the turn back;
//   - nothing while the answer's own words show: live words take the line's place, and a stored part ends it until a later
//     step or state brings it back;
//   - a card that waits on the person says so under it ("Waiting for your OK", a question "Waiting for your answer"),
//     and the moment they answer the line carries on ("Sending your OK" while an approval goes out, then "Thinking", or
//     "Getting started" while the turn a question's answer resumes is on its way), so it never goes blank between the card
//     and what's next.
// A live state is newer than every stored event before it (state/live-words.ts drops it at the turn's next one), so it
// wins over a step's label until then. Never words the run didn't send (no placeholder of ours).
// A step's label stands until its call is answered (`step.ended`), or the turn's next step or part; with several at once,
// the newest still at work names the line. The image tools' result is on screen before its end is told, so its label ends
// with its pictures (`picturesIn`). An answer from before the server told a step's end keeps the newest step's label.
import { NOTICE } from '../../../shared/contract/chat-codes'
import type { LiveTurn } from '../../state/live-words'
import { placesOf } from './made-images'
import { NOTICE_TEXT } from './notes'
import { filesOfTurns, imageCallsOf, isImageStep } from './view'
import type { ChatView, LiveStep } from './view'

export const STARTING = 'Getting started'
export const THINKING = 'Thinking'
export const WRITING = 'Writing your answer'
export const WAITING_YOU = 'Waiting for your OK'
export const WAITING_OTHER = "Waiting for an admin's approval"
export const WAITING_ANSWER = 'Waiting for your answer'
export const SENDING = 'Sending your OK'

/**
 * What the line shows: live words in its place, or a state with its words. `held`: a notice holds the turn back.
 * `waiting`: a card waits on a person.
 */
export type StatusLook = { kind: 'words' } | { kind: 'starting' | 'thinking' | 'step' | 'writing' | 'held' | 'waiting'; text: string }

/**
 * What the chat's newest card says about the turn (card-fold.ts `cardWaitOf`, carry-on.ts): an action card waits on this
 * person or on someone else, or is going out, or was answered; a question waits on this person (`answer`); or an answer
 * here resumes the chat (`carrying`).
 */
export type CardWait = 'you' | 'other' | 'sending' | 'carrying' | 'answer'

/** What the chat's live words say about the line: their text is on screen, or the live state, or nothing of this turn. */
export type LiveKind = 'words' | 'writing' | 'thinking' | null

/** The kind of this turn's live words (another turn's, or a turn that is over, say nothing). A string, so a screen can follow it without following each batch of words (`useLiveSelect`). */
export function liveKind(v: ChatView | undefined, live: LiveTurn | undefined): LiveKind {
  if (live === undefined || live.over || v?.live !== live.turnId) return null
  if (live.blocks.some(b => b.text.length > 0)) return 'words'
  return live.state === 'writing' || live.state === 'thinking' ? live.state : null
}

/**
 * The live blocks with words on screen in this turn, as their block numbers joined by commas, or null: a string, so the
 * thread redraws when a block starts or is stored, never for each batch of words (`useLiveSelect`).
 */
export function liveBlocks(v: ChatView | undefined, live: LiveTurn | undefined): string | null {
  if (live === undefined || live.over || v?.live !== live.turnId) return null
  const shown = live.blocks.filter(b => b.text.length > 0)
  return shown.length === 0 ? null : shown.map(b => b.block).join(',')
}

/**
 * Whether the turn's pictures are all in: every image call of the turn that wasn't refused has said its places, and each
 * place has its picture or its reason. From the pictures' own state (the tiles', `placesOf`): they are on screen before
 * their step's end is told.
 */
function picturesIn(v: ChatView): boolean {
  const turn = new Set([v.live!])
  const calls = imageCallsOf(v, new Map(), turn)
  // A call says its places a moment after its step: until each has, one is still to come. A call that made nothing is a
  // failed step (the tool refuses), so it counts on neither side, and the call that tries again is still waited for.
  if (calls.filter(c => c.notMade.length < c.count).length < v.liveSteps.filter(s => isImageStep(s) && !s.failed).length) return false
  return placesOf(filesOfTurns(v, undefined, turn), calls).every(p => p.state !== 'waiting')
}

/**
 * The live turn's steps still at work, oldest first: not one whose call was answered (`ended`). From stored events only:
 * the Thinking of the model's next call is a live state, sent only while a tab follows the run and never kept, so a chat
 * opened mid-answer would say a finished step's words through that whole call.
 * None while the newest is an image step whose pictures are in and whose end isn't told yet: an older step may be over
 * with no end told either (the demo, an answer from before ends were stored), so it doesn't get the line back.
 */
export function runningSteps(v: ChatView | undefined): LiveStep[] {
  if (v?.live == null) return []
  const open = v.liveSteps.filter(s => !s.ended)
  const last = open.at(-1)
  return last !== undefined && isImageStep(last) && picturesIn(v) ? [] : open
}

/**
 * The status line, or null when none shows. `answering`: the open chat is answering (store `openAnswering`). `live`: the
 * kind of the chat's live words (`liveKind`). `acked`: the server has taken the chat's send (its run is known). `card`:
 * what the newest card says (null when the newest thing isn't a card).
 */
export function statusLine(answering: boolean, v: ChatView | undefined, live: LiveKind, acked: boolean, card: CardWait | null = null): StatusLook | null {
  // A question ends its turn: the chat waits on the person, then on the turn their answer resumes.
  if (!answering) return card === 'answer' ? { kind: 'waiting', text: WAITING_ANSWER } : card === 'carrying' ? { kind: 'starting', text: STARTING } : null
  if (live === 'words') return { kind: 'words' }
  if (live === 'writing') return { kind: 'writing', text: WRITING }
  if (live === 'thinking') return { kind: 'thinking', text: THINKING }
  if (v?.writing) return card === null || card === 'answer' ? null : cardLook(card)
  // With every step over, what holds the turn back says so, else the model is on to what's next. The job's own line comes
  // before any step.
  const step = runningSteps(v).at(-1)
  const over = step === undefined && v !== undefined && v.liveSteps.length > 0
  if (v?.thinking && !over) return { kind: 'step', text: step?.label ?? v.thinking }
  if (v?.budgetWait) return { kind: 'held', text: NOTICE_TEXT[NOTICE.budgetBusy] }
  if (v?.notice?.code === NOTICE.poolBusy) return { kind: 'held', text: v.notice.text }
  if (over) return { kind: 'thinking', text: THINKING }
  return acked ? { kind: 'starting', text: STARTING } : null
}

/** The line under an action card in a live turn. */
function cardLook(card: Exclude<CardWait, 'answer'>): StatusLook {
  if (card === 'you') return { kind: 'waiting', text: WAITING_YOU }
  if (card === 'other') return { kind: 'waiting', text: WAITING_OTHER }
  return card === 'sending' ? { kind: 'thinking', text: SENDING } : { kind: 'thinking', text: THINKING }
}

/** Whether a turn with helpers shows their rows in this line's place: the run's own state, not a wait, a notice or the answer's words. */
export const helpersTurn = (l: StatusLook | null): boolean => l !== null && (l.kind === 'thinking' || l.kind === 'step' || l.kind === 'writing')

/** The line's words ('' when it shows none, or shows the answer's own words). */
export const statusWords = (l: StatusLook | null): string => (l === null || l.kind === 'words' ? '' : l.text)

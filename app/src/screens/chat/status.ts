// The chat's status line (U-01, Wasim's pick 2026-12-03; its look, the "Quiet line", 2026-12-10). Its state always comes
// from the run, the newest word winning:
//   - Starting: the server took the send (its answer, never a timer) and nothing of the turn has come yet;
//   - Thinking and Writing: the run's live state (a model call open with no words yet, words being written);
//   - a step's label (its tool's logo beside it), the job's own line, or a notice that holds the turn back;
//   - nothing while the answer's own words show: live words take the line's place, and a stored part ends it until a later
//     step or state brings it back.
// A live state is newer than every stored event before it (state/live-words.ts drops it at the turn's next one), so it
// wins over a step's label until then. Never words the run didn't send (W6: no placeholder of ours).
import { NOTICE } from '../../../shared/contract/chat-codes'
import type { LiveTurn } from '../../state/live-words'
import { NOTICE_TEXT } from './notes'
import type { ChatView } from './view'

export const STARTING = 'Starting'
export const THINKING = 'Thinking'
export const WRITING = 'Writing'

/** What the line shows: live words in its place, or a state with its words. `held`: a notice holds the turn back. */
export type StatusLook = { kind: 'words' } | { kind: 'starting' | 'thinking' | 'step' | 'writing' | 'held'; text: string }

/**
 * The status line, or null when none shows. `answering`: the open chat is answering (store `openAnswering`). `live`: the
 * chat's live words. `acked`: the server has taken the chat's send (its run is known).
 */
export function statusLine(answering: boolean, v: ChatView | undefined, live: LiveTurn | undefined, acked: boolean): StatusLook | null {
  if (!answering) return null
  const own = live !== undefined && !live.over && v?.live === live.turnId ? live : undefined
  if (own?.blocks.some(b => b.text.length > 0)) return { kind: 'words' }
  if (own?.state === 'writing') return { kind: 'writing', text: WRITING }
  if (own?.state === 'thinking') return { kind: 'thinking', text: THINKING }
  if (v?.writing) return null
  if (v?.thinking) return { kind: 'step', text: v.thinking }
  if (v?.budgetWait) return { kind: 'held', text: NOTICE_TEXT[NOTICE.budgetBusy] }
  if (v?.notice?.code === NOTICE.poolBusy) return { kind: 'held', text: v.notice.text }
  return acked ? { kind: 'starting', text: STARTING } : null
}

/** The line's words ('' when it shows none, or shows the answer's own words). */
export const statusWords = (l: StatusLook | null): string => (l === null || l.kind === 'words' ? '' : l.text)

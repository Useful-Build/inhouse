// The working line's clock: how long the person's task has run, from their message until its last turn ends. Kept for
// the open chat through every step, card, answer and the turn a card's answer resumes, and across the line's own
// remounts (a state change, a pending row taking its turn's place). It never counts back.
//
// A task is named by the person's turn it answers (its anchor): the newest turn they wrote at or before the one running.
// While a send is on its way the anchor isn't known yet (null), and the clock it started carries on once it is. A task
// first seen with its anchor known (a reload, the chat first opened mid-task) counts from that turn's time; one seen
// here before (the chat opened again after another) carries its clock on; one that follows another seen here (the next
// queued message) starts as it is seen. While the chat waits on the person's answer to a
// question (its turn over), a clock already running carries on, and none starts: a chat opened on a question asked days
// ago shows no clock.
import type { ChatView } from './view'

/** The task's anchor and that turn's time. `keep`: the chat waits on the person, so only a running clock carries on. */
export interface TaskAnchor { anchor: string | null; at: number | null; keep?: true }
/** A chat's clock. `ended`: its task stopped (no turn and no card). */
interface Clock { anchor: string | null; start: number; ended?: true }
/**
 * Each chat's clock, kept while another chat is open: coming back to a task seen here carries its clock on rather than
 * counting from its message's time (the demo's are hours before this tab's clock). An ended clock is kept so the same
 * task back, a frame later (the person's answer to a question, before the turn it resumes is known), carries it on too.
 */
const clocks = new Map<string, Clock>()

/**
 * The person's turn the chat's task answers: the newest turn they wrote (no `source`) at or before the turn running or
 * starting, or the turn their newest send started (`asked`) before the view knows it. With none running (a question waits
 * on them), the newest one they wrote.
 */
export function taskAnchorOf(v: ChatView | undefined, asked: string | null): TaskAnchor {
  const ids = v === undefined ? [] : Object.keys(v.turns)
  const current = v?.live ?? v?.starting ?? asked
  if (current !== null && !ids.includes(current)) return { anchor: current, at: null }
  const upTo = current === null ? ids.length : ids.indexOf(current) + 1
  for (let i = upTo - 1; i >= 0; i--) {
    const t = v!.turns[ids[i]!]!
    if (t.source === undefined) return { anchor: t.turnId, at: t.at.ms }
  }
  return { anchor: current, at: null }
}

/** When open chat `chatId`'s task started (ms since the epoch), or null with no task (`task` null), which ends its clock. */
export function taskStart(chatId: string, task: TaskAnchor | null, now = Date.now()): number | null {
  const had = clocks.get(chatId) ?? null
  const set = (c: Clock | null): void => {
    if (c === null) clocks.delete(chatId)
    else clocks.set(chatId, c)
  }
  if (task === null) {
    set(had !== null && had.anchor !== null ? { ...had, ended: true } : null)
    return null
  }
  if (had?.ended) {
    if (had.anchor !== task.anchor) set(null)
    else if (task.keep) return null
    else {
      set({ anchor: had.anchor, start: had.start })
      return had.start
    }
  } else if (had !== null && (had.anchor === null || task.anchor === null || had.anchor === task.anchor)) {
    if (had.anchor === null && task.anchor !== null) set({ ...had, anchor: task.anchor })
    return had.start
  }
  if (task.keep) {
    set(null)
    return null
  }
  const start = had === null && task.at !== null ? Math.min(task.at, now) : now
  set({ anchor: task.anchor, start })
  return start
}

/** A running task's time (lib/format.ts, shared with the helper rows outside Today's first load). */
export { elapsedText } from '../../lib/format'

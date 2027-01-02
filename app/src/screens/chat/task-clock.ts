// The working line's clock: how long the person's task has run, from their message until its last turn ends. Kept for
// the open chat through every step, card, answer and the turn a card's answer resumes, and across the line's own
// remounts (a state change, a pending row taking its turn's place). It never counts back.
//
// A task is named by the person's turn it answers (its anchor): the newest turn they wrote at or before the one running.
// While a send is on its way the anchor isn't known yet (null), and the clock it started carries on once it is. A task
// first seen with its anchor known (a reload, the chat first opened mid-task) counts from their message's time on the
// frames' clock, never from the browser's own clock against the server's, so a browser clock ahead of or behind the
// server's (the demo's is a different day) shows the same time. One seen here before (the chat opened again after
// another) carries its clock on; one that follows another seen here (the next queued message) starts as it is seen.
// While the chat waits on the person's answer to a question (its turn over), a clock already running carries on, and
// none starts: a chat opened on a question asked days ago shows no clock.
import type { FrameClock } from '../../state/frame-clock'
import type { ChatView } from './view'

/** The task's anchor and that turn's time. `keep`: the chat waits on the person, so only a running clock carries on. */
export interface TaskAnchor { anchor: string | null; at: number | null; keep?: true }
/**
 * A chat's clock. `start` is on the frames' clock when `onFrames`; else it is on the caller's `now` clock, a task that
 * started before any frame gave the clocks' gap. `ended`: its task stopped (no turn and no card).
 */
interface Clock { anchor: string | null; start: number; onFrames?: true; ended?: true }
/**
 * Each chat's clock, kept while another chat is open: coming back to a task seen here carries its clock on rather than
 * counting from its message's time (the demo's are hours before this tab's clock). An ended clock is kept so the same
 * task back, a frame later (the person's answer to a question, before the turn it resumes is known), carries it on too.
 */
const clocks = new Map<string, Clock>()

/** A deleted task keeps no clock: brought back by Undo, it counts from its message's time again. */
export const forgetTaskClock = (chatId: string): void => { clocks.delete(chatId) }

/**
 * The person's turn the chat's task answers: the newest turn they wrote (no `source`) at or before the turn running or
 * starting, or the turn their newest send started (`asked`) before the view knows it. With none running (a question waits
 * on them), the newest one they wrote. `sending`: a send is on its way and its turn has no name yet, so with none running
 * the task is that one's, never the one that ended before it.
 */
export function taskAnchorOf(v: ChatView | undefined, asked: string | null, sending = false): TaskAnchor {
  const ids = v === undefined ? [] : Object.keys(v.turns)
  const running = v?.live ?? v?.starting ?? null
  if (running === null && sending) return { anchor: null, at: null }
  const current = running ?? asked
  if (current !== null && !ids.includes(current)) return { anchor: current, at: null }
  const upTo = current === null ? ids.length : ids.indexOf(current) + 1
  for (let i = upTo - 1; i >= 0; i--) {
    const t = v!.turns[ids[i]!]!
    if (t.source === undefined) return { anchor: t.turnId, at: t.at.ms }
  }
  return { anchor: current, at: null }
}

/**
 * When open chat `chatId`'s task started (ms since the epoch), or null with no task (`task` null), which ends its clock.
 * `clock`, when given, is the frames' clock: an anchor's `at` is on it, so the start is mapped back onto the caller's
 * `now` clock. A task first seen with its anchor known before any frame gave that clock's gap waits (null) for one.
 * Without `clock` the anchor's time is taken on `now`'s own clock.
 */
export function taskStart(chatId: string, task: TaskAnchor | null, now = Date.now(), clock?: FrameClock): number | null {
  const had = clocks.get(chatId) ?? null
  const set = (c: Clock | null): void => {
    if (c === null) clocks.delete(chatId)
    else clocks.set(chatId, c)
  }
  const framesNow = clock !== undefined && clock.known() ? clock.at(now) : null
  /**
   * The start in the caller's `now` clock; a local start moves onto the frames' clock once the task's own turn is on it.
   * Until then the only frames may be another task's, replayed: that clock is behind by their age, and so would the start be.
   */
  const displayOf = (c: Clock): number | null => {
    if (!c.onFrames) {
      if (framesNow === null || task?.at === null) return c.start
      set({ ...c, start: framesNow - (now - c.start), onFrames: true })
      return c.start
    }
    return framesNow === null ? null : now - (framesNow - c.start)
  }
  if (task === null) {
    set(had !== null && had.anchor !== null ? { ...had, ended: true } : null)
    return null
  }
  if (had?.ended) {
    if (had.anchor !== task.anchor) set(null)
    else if (task.keep) return null
    else {
      const again: Clock = { anchor: had.anchor, start: had.start, ...(had.onFrames ? { onFrames: true as const } : {}) }
      set(again)
      return displayOf(again)
    }
  } else if (had !== null && (had.anchor === null || task.anchor === null || had.anchor === task.anchor)) {
    let cur = had
    if (had.anchor === null && task.anchor !== null) {
      cur = { ...had, anchor: task.anchor }
      set(cur)
    }
    return displayOf(cur)
  }
  if (task.keep) {
    set(null)
    return null
  }
  // A task first seen with its anchor known counts from that turn's time, never from later than now; anything else
  // starts as it is seen.
  if (clock === undefined) {
    const start = had === null && task.at !== null ? Math.min(task.at, now) : now
    set({ anchor: task.anchor, start })
    return start
  }
  if (framesNow === null || task.at === null) {
    if (had === null && task.at !== null) {
      set({ anchor: task.anchor, start: task.at, onFrames: true })
      return null
    }
    set({ anchor: task.anchor, start: now })
    return now
  }
  const start = had === null && task.at !== null ? Math.min(task.at, framesNow) : framesNow
  set({ anchor: task.anchor, start, onFrames: true })
  return now - (framesNow - start)
}

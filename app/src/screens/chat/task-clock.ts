// The working line's clock: how long the person's task has run, from their message until its last turn ends. Kept for
// the open chat through every step, card, answer and the turn a card's answer resumes, and across the line's own
// remounts (a state change, a pending row taking its turn's place). It never counts back.
//
// A task is named by the person's turn it answers (its anchor): the newest turn they wrote at or before the one running.
// While a send is on its way the anchor isn't known yet (null), and the clock it started carries on once it is. A task
// first seen with its anchor known (a reload, the chat opened mid-task) counts from that turn's time; one that follows
// another seen here (the next queued message) starts as it is seen. While the chat waits on the person's answer to a
// question (its turn over), a clock already running carries on, and none starts: a chat opened on a question asked days
// ago shows no clock.
import type { ChatView } from './view'

/** The task's anchor and that turn's time. `keep`: the chat waits on the person, so only a running clock carries on. */
export interface TaskAnchor { anchor: string | null; at: number | null; keep?: true }
/**
 * The open chat's clock. `ended`: its task stopped (no turn and no card): kept so the same task back, a frame later (the
 * person's answer to a question, before the turn it resumes is known), carries the clock on instead of counting again.
 */
let clock: { chatId: string; anchor: string | null; start: number; ended?: true } | null = null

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

/**
 * When open chat `chatId`'s task started (ms since the epoch), or null with no task (`task` null), which ends its clock.
 * Another chat's clock ends as this one is asked for.
 */
export function taskStart(chatId: string, task: TaskAnchor | null, now = Date.now()): number | null {
  const had = clock?.chatId === chatId ? clock : null
  if (task === null) {
    clock = had !== null && had.anchor !== null ? { ...had, ended: true } : null
    return null
  }
  if (had?.ended) {
    if (had.anchor !== task.anchor) clock = null
    else if (task.keep) return null
    else {
      clock = { chatId, anchor: had.anchor, start: had.start }
      return had.start
    }
  } else if (had !== null && (had.anchor === null || task.anchor === null || had.anchor === task.anchor)) {
    if (had.anchor === null && task.anchor !== null) clock = { ...had, anchor: task.anchor }
    return had.start
  }
  if (task.keep) {
    clock = null
    return null
  }
  const start = had === null && task.at !== null ? Math.min(task.at, now) : now
  clock = { chatId, anchor: task.anchor, start }
  return start
}

/** "12s", "1m 5s", "1h 2m": a running task's time, whole seconds. */
export function elapsedText(ms: number): string {
  const s = Math.floor(ms / 1000)
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`
}

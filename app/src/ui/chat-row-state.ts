// What a task's row in the sidebar or See all shows besides its title.
import type { Instant } from '../agent/types'

/** One lap of the edge light, in ms: `--animate-edge-light` in index.css runs for the same time. */
export const EDGE_LAP_MS = 4400

/**
 * Where a working row's edge light is in its lap when it first paints, as a negative `animation-delay`. Taken from the
 * task id, so a row keeps its place across redraws and two working rows rarely move in step.
 */
export function edgeLightDelay(id: string): string {
  let h = 0
  for (let i = 0; i < id.length; i++) h = (Math.imul(h, 31) + id.charCodeAt(i)) >>> 0
  return `${-(h % EDGE_LAP_MS)}ms`
}

/** The one mark a row shows, by priority: something waits on the person, the turn works, a finished turn not read yet. */
export type RowMark = 'needs-you' | 'working' | 'unread' | null

/** What a screen reader hears for each mark (the row's hidden description). */
export const ROW_MARK_WORDS: Record<Exclude<RowMark, null>, string> = {
  'needs-you': 'Needs you',
  working: 'Working now',
  unread: 'Finished, not read yet',
}

export function rowMark({ needsYou, running, unread }: { needsYou: boolean; running: boolean; unread: boolean }): RowMark {
  if (needsYou) return 'needs-you'
  if (running) return 'working'
  return unread ? 'unread' : null
}

/**
 * Whether a task has an answer the person hasn't read, by the times the server keeps: its last activity (its last turn's
 * end) came after they last opened it, on any device, or they never opened it. The task open now never has: it's being
 * read. A turn still working shows its own mark first (`rowMark`).
 */
export function notRead(c: { at: Instant; openedAt: Instant | null }, open: boolean): boolean {
  return !open && (c.openedAt === null || c.at.ms > c.openedAt.ms)
}

/**
 * The tasks finished and not read yet, after one change: a task whose turn stopped working while it wasn't open joins
 * them, and the open task leaves them (opening a task reads it). `was` and `now` are the tasks working before and after.
 */
export function settleUnread(unread: ReadonlySet<string>, was: ReadonlySet<string>, now: ReadonlySet<string>, open: string | null): ReadonlySet<string> {
  const ended = [...was].filter(id => !now.has(id) && id !== open && !unread.has(id))
  if (!ended.length && (open === null || !unread.has(open))) return unread
  const next = new Set([...unread, ...ended])
  if (open !== null) next.delete(open)
  return next
}

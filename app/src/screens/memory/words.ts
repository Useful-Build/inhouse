// What the Memory page says about a remembered line. Pure, so it is tested without a browser.
import type { MemoryLine } from '../../agent/types'
import { fmtDay, fmtDayWord, msOf } from '../../lib/format'
import { firstName } from '../../state/derive'
import { display } from '../../state/display'

/** What the server writes after the name of whoever said it, and in place of a name for a routine's own. */
const TOLD = / told your Inhouse agent( in a (task|chat))?$/
const ROUTINE = 'Your Inhouse agent saved this during a routine'
const FORMER = 'A former member'

/** "today", else the day with no weekday, "Nov 9": a memory is kept for months, so the date is what helps. */
const dayOf = (at: NonNullable<MemoryLine['at']>, now: number): string => {
  const near = fmtDayWord(at, now, display())
  return near === 'today' ? near : fmtDay(at, display())
}
/** Who said it: a first name, or "You" for the person's own. A source that names nobody stays whole. */
const saidBy = (source: string, own: boolean): string => {
  if (source === ROUTINE) return 'From a routine'
  if (!TOLD.test(source)) return source
  if (own) return 'You'
  const name = source.replace(TOLD, '')
  return name === FORMER ? name : firstName(name)
}

/** Who proposed what waits, and when: "Sam, in a task on Nov 4". */
export const proposedBy = (l: MemoryLine, now: number): string => {
  const who = saidBy(l.source, false)
  if (!TOLD.test(l.source)) return l.at ? `${who}, ${dayOf(l.at, now)}` : who
  const day = l.at && dayOf(l.at, now)
  return `${who}, in a task${day === undefined ? '' : day === 'today' ? ' today' : ` on ${day}`}`
}
/** Who said a remembered line, and when: "Sam, Nov 4". `own`: it's the reader's own memory. */
export const memoryBy = (l: MemoryLine, now: number, own: boolean): string => saidBy(l.source, own) + (l.at ? `, ${dayOf(l.at, now)}` : '')

/** The words an approved line had before, as a sentence of their own, and who approved the change. */
export const previousWords = (p: NonNullable<MemoryLine['previous']>, now: number): { was: string; approved: string } => ({
  was: `Before: ${p.text}${/[.!?…]["')]?$/.test(p.text) ? '' : '.'}`,
  approved: `Approved by ${p.approvedBy === FORMER ? 'a former member' : firstName(p.approvedBy)}, ${dayOf(p.at, now)}`,
})

/** Newest first. A line with no time goes last, in the order it came. */
export const newestFirst = (lines: MemoryLine[]): MemoryLine[] => {
  const when = (l: MemoryLine) => (l.at ? msOf(l.at) : 0)
  return [...lines].sort((a, b) => when(b) - when(a))
}

export interface WaitingWords {
  kind: 'Change' | 'New' | 'Forget'
  /** What a button's name says it acts on. */
  about: string
  approve: string
  reject: string
  /** The question before a rejection. */
  ask: { title: string; text: string }
}
/** What waits on a team rule: a new rule, new words for one that counts now, or a request to retire one. */
export function waitingWords(l: MemoryLine): WaitingWords {
  if (l.retiring === true) return { kind: 'Forget', about: l.text, approve: 'Forget it', reject: 'Keep it', ask: { title: 'Keep this rule?', text: 'Your Inhouse agent will go on using it.' } }
  if (l.proposed !== undefined) return { kind: 'Change', about: `Change to: ${l.proposed}`, approve: 'Approve', reject: 'Reject', ask: { title: 'Reject this change?', text: 'The rule stays as it is now.' } }
  return { kind: 'New', about: l.text, approve: 'Approve', reject: 'Reject', ask: { title: 'Reject this rule?', text: "Your Inhouse agent won't use it." } }
}

/** A run of words both have (`same`), only the old ones (`old`) or only the new (`new`). */
export interface DiffPart { kind: 'same' | 'old' | 'new'; text: string }
/** The most places a change may touch, and the least of the new words it must keep, to read as one marked sentence. */
const MAX_PLACES = 2
const MIN_KEPT = 0.5
/**
 * A change as one sentence with its old and new words marked, or null when it wouldn't read well or would hide something
 * (a changed space or line break): the page then shows both texts whole.
 */
export function wordDiff(was: string, now: string): DiffPart[] | null {
  const a = was.split(' '), b = now.split(' ')
  if ([...a, ...b].some(w => w === '' || /\s/.test(w))) return null
  // common[i][j]: how many words a[i..] and b[j..] share, in order.
  const common = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0))
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) common[i][j] = a[i] === b[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1])
  if (was === now || common[0][0] < b.length * MIN_KEPT) return null
  const parts: DiffPart[] = []
  const add = (kind: DiffPart['kind'], word: string) => {
    const last = parts.at(-1)
    if (last?.kind === kind) last.text += ` ${word}`
    else parts.push({ kind, text: word })
  }
  for (let i = 0, j = 0; i < a.length || j < b.length;) {
    if (i < a.length && j < b.length && a[i] === b[j]) { add('same', a[i++]); j++ }
    // Old words before the new ones in each place.
    else if (i < a.length && (j === b.length || common[i + 1][j] >= common[i][j + 1])) add('old', a[i++])
    else add('new', b[j++])
  }
  const places = parts.filter((p, i) => p.kind !== 'same' && (i === 0 || parts[i - 1].kind === 'same')).length
  return places <= MAX_PLACES ? parts : null
}

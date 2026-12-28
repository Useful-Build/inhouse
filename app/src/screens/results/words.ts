// Results' words and periods, pure: every number the page says is the length or sum of a list it can open, so what it
// says and what it proves can't differ.
import type { ResultsAnswer, ResultsChange, ResultsFix, ResultsFound } from '../../../shared/contract/results'
import type { Display } from '../../lib/format'
import { calendarOf, fmtCount, fmtDay, fmtMonth } from '../../lib/format'

const DAY = 86_400_000
const pad = (n: number) => String(n).padStart(2, '0')
/** A calendar date is noon UTC on that day, read in UTC: no zone moves it. */
const noon = (date: string) => Date.parse(`${date}T12:00:00Z`)
const plus = (date: string, days: number) => new Date(noon(date) + days * DAY).toISOString().slice(0, 10)
const utc = (d: Display): Display => ({ ...d, timeZone: 'UTC' })
/** "Oct 3" of a calendar date. */
export const dayOf = (date: string, d: Display): string => fmtDay(noon(date), utc(d))
const dateOf = (now: number, d: Display) => { const c = calendarOf(now, d); return `${c.year}-${pad(c.month)}-${pad(c.day)}` }

export const monthOf = (now: number, d: Display): string => dateOf(now, d).slice(0, 7)
/** The week `back` weeks before a date's, by its Monday. */
export const weekBefore = (date: string, back: number): string => `week-${plus(date, -((new Date(noon(date)).getUTCDay() + 6) % 7) - 7 * back)}`
export const weekOf = (now: number, d: Display, back: number): string => weekBefore(dateOf(now, d), back)
const isWeek = (period: string) => period.startsWith('week-')

/** The period `by` steps away: months from a month, weeks from a week. */
export function stepPeriod(period: string, by: 1 | -1): string {
  if (isWeek(period)) return `week-${plus(period.slice('week-'.length), 7 * by)}`
  const [y, m] = period.split('-').map(Number) as [number, number]
  return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7)
}
/** "Oct 2026", or a week's days: "Nov 9 to Nov 15". */
export function periodLabel(period: string, d: Display): string {
  if (!isWeek(period)) return fmtMonth(noon(`${period}-01`), utc(d), true)
  const from = period.slice('week-'.length)
  return `${dayOf(from, d)} to ${dayOf(plus(from, 6), d)}`
}
/** Whether there's a period before or after this one with anything to show. */
export function hasStep(period: string, by: 1 | -1, firstMonth: string | null, now: number, d: Display): boolean {
  const next = stepPeriod(period, by)
  if (by === 1) return isWeek(next) ? next <= weekOf(now, d, 0) : next <= monthOf(now, d)
  if (firstMonth === null) return false
  return isWeek(next) ? plus(next.slice('week-'.length), 6).slice(0, 7) >= firstMonth : next >= firstMonth
}

/** What a number on the page opens to. */
export type Proof = 'found' | 'approved' | 'done' | 'held' | { money: string }
const isHeld = (f: ResultsFix) => f.state === 'held'
/** Fixes whose 7 days are over: they held, came back, or can't be told. One the team's rule left out isn't judged, so it isn't counted. */
export const settled = (r: ResultsAnswer): ResultsFix[] => r.fixes.filter(f => f.state !== 'soon' && !f.leftOut)
export const heldOf = (r: ResultsAnswer): ResultsFix[] => r.fixes.filter(isHeld)
export const moneyKey = (m: { what: string; currency: string }) => `${m.what} ${m.currency}`

const s = (n: number, one: string, many = `${one}s`) => (n === 1 ? one : many)
/** A piece of the sentence: plain words, or a number that opens its records. */
export type Piece = string | { proof: Proof; text: string }

/** The page's one sentence. `me`: "You approved" only when every yes was this person's. */
export function sentence(r: ResultsAnswer, me: string, d: Display): Piece[] {
  const n = (k: number) => fmtCount(k, d)
  if (r.checks === 0 && r.found.length === 0 && r.changes.approved === 0 && r.fixes.length === 0) return ['No checks ran in this time, so there is nothing to show.']
  const out: Piece[] = r.found.length === 0
    ? [`I ran ${n(r.checks)} ${s(r.checks, 'check')} and found no new problems.`]
    : ['I found ', { proof: 'found', text: `${n(r.found.length)} ${s(r.found.length, 'problem')}` }, '.']
  const { approved, done } = r.changes
  if (approved > 0) {
    const who = r.changes.rows.every(c => c.by === me) ? 'You' : 'Your team'
    out.push(` ${who} approved `, { proof: 'approved', text: `${n(approved)} ${s(approved, 'change')}` }, ' and ')
    out.push(done === 0 ? 'none went through yet.' : { proof: 'done', text: done === approved && done > 1 ? `all ${n(done)} went through` : `${n(done)} went through` })
    if (done > 0) out.push('.')
  }
  const over = settled(r).length
  if (over > 0) {
    const held = heldOf(r).length
    const text = `${n(held)} of ${n(over)} ${s(over, 'fix', 'fixes')} had held`
    out.push(' A week later, ', held === 0 ? text : { proof: 'held', text }, '.')
  }
  return out
}

/** The fixes that didn't hold or can't be told yet, the ones to look at first. */
export const others = (r: ResultsAnswer): ResultsFix[] => {
  const order = { back: 0, unknown: 1, soon: 2, held: 3 }
  return r.fixes.filter(f => !isHeld(f)).sort((a, b) => order[a.state] - order[b.state])
}
/** What became of a fix, and since when. */
export function fixLine(f: ResultsFix, d: Display): { state: string; line: string } {
  const fixed = `Fixed ${fmtDay(f.closedAt, d)}.`
  switch (f.state) {
    case 'held': return { state: 'Held.', line: `${fixed} Not found again by ${fmtDay(f.dueAt, d)}.` }
    case 'back': return { state: 'Came back.', line: `${fixed} A later check found it again.` }
    case 'soon': return { state: 'Too early to say.', line: `${fixed} The first check after ${fmtDay(f.dueAt, d)} will tell.` }
    case 'unknown': return f.leftOut ? { state: 'Left out by your rule.', line: `${fixed} A rule left some of these out of later checks, so they can't tell if it held.` } : { state: "Can't tell.", line: `${fixed} No check could read this 7 days later.` }
  }
}
export function foundLine(f: ResultsFound, d: Display): string {
  const seen = f.first === f.last ? `Found ${dayOf(f.first, d)}.` : `Found ${dayOf(f.first, d)}, last seen ${dayOf(f.last, d)}.`
  return `${f.name}. ${seen}${f.open ? ' Still there.' : ''}`
}
/** When it was approved, by whom, and what became of it. */
export function changeLine(c: ResultsChange, by: string, d: Display): string {
  const parts = ([['done', 'went through'], ['notDone', "didn't happen"], ['unclear', 'to check'], ['open', 'on the way']] as const).filter(([k]) => c[k] > 0)
  const became = c.approved === 1 ? { done: 'It went through.', notDone: "It didn't happen.", unclear: "It isn't clear if it went through.", open: "It's on its way." }[parts[0]![0]]
    : parts.length === 1 && c.done > 0 ? `All ${fmtCount(c.done, d)} went through.` : `${parts.map(([k, words]) => `${fmtCount(c[k], d)} ${words}`).join(', ')}.`
  return `Approved ${fmtDay(c.at, d)} by ${by}. ${became}`
}
export const MONEY_WORDS = {
  refunds: { label: 'Refunds that went out', one: 'refund', many: 'refunds' },
  purchase_orders: { label: 'Purchase orders made', one: 'purchase order', many: 'purchase orders' },
} as const

/**
 * Monday's line on Today: last week, and how the fixes of the week before held. Null: nothing to say. It shares the date's
 * row, so it's short; Results says who approved what.
 */
export function mondayLine(last: ResultsAnswer, before: ResultsAnswer, d: Display): string | null {
  if (last.checks === 0 || (last.found.length === 0 && last.changes.approved === 0 && settled(before).length === 0)) return null
  const n = (k: number) => fmtCount(k, d)
  const { done } = last.changes
  const over = settled(before).length
  return `Last week: ${[
    last.found.length === 0 ? 'no new problems' : `${n(last.found.length)} ${s(last.found.length, 'problem')} found`,
    ...(done > 0 ? [`${n(done)} ${s(done, 'change')} made`] : []),
    ...(over > 0 ? [`${n(heldOf(before).length)} of ${n(over)} earlier ${s(over, 'fix', 'fixes')} held`] : []),
  ].join(', ')}.`
}

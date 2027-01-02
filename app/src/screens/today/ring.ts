// The ring's maths (Today on a computer): the cards stand on a cylinder, the front one facing the person, the others at
// their shortest way round from it, so the cards before the front one are on the left. Numbers from the approved board.
// The cylinder's radius, and how much wider apart a narrow window sets the cards, are index.css's (--ring-radius and
// --ring-spread on `[data-today-ring]`): the page's width decides them there, with nothing to measure.
// Then the figures over them: what each card leads with, and the money they put at stake together.
import type { Money, Problem } from '../../agent/types'
import { fmtMoney, hasAmount, type Display } from '../../lib/format'

/** Degrees between two cards round the ring. */
export const STEP = 40
/** The most cards a side card's extra turn in a narrow window is counted over (`spreadOf`). */
const SPREAD_OVER = 4
/** Degrees the ring turns per px dragged. */
export const DRAG_DEG_PER_PX = 0.18
/** px the pointer moves before a press becomes a drag (less is a click). */
export const DRAG_SLOP = 6
/** How far round a side card is drawn, in its veil's opacity: none at the front, up to 0.6 at 110°. */
export const VEIL_MAX = 0.6
const VEIL_AT = 110

/** `i` wrapped into 0..n-1. */
export const wrap = (i: number, n: number): number => ((i % n) + n) % n

/**
 * Card `i`'s place from the front card `front` among `n`: its shortest circular offset, from -(n-1)/2 to n/2 (an even
 * ring's card straight behind takes the positive side, as the board does).
 */
export function offsetOf(i: number, front: number, n: number): number {
  const d = wrap(i - front, n)
  return d > n / 2 ? d - n : d
}

/**
 * The angle a card turns to: the one equal to `target` (mod 360) nearest the angle it stood at last, so a card that
 * wraps round goes the back way and never sweeps across the front. A card seen for the first time takes `target`.
 */
export function nearestAngle(target: number, last: number | undefined): number {
  return last === undefined ? target : target + 360 * Math.round((last - target) / 360)
}

/**
 * How many times a card `x` places from the front (a part of one mid-drag) takes the narrow window's extra turn
 * (--ring-spread). A smaller ring needs its cards wider apart, or they'd cut through each other: the front card and the two
 * either side of it take it in full. The cards behind them, which nobody sees, give it back, so a full day's ring never
 * brings its last card round to the front.
 */
export const spreadOf = (x: number): number => Math.sign(x) * Math.max(0, Math.min(Math.abs(x), SPREAD_OVER - Math.abs(x))) || 0

/** How much darker Handled today's side cards are: those cards are behind the person already. */
export const HANDLED_VEIL = 0.12

/** A side card's veil (in the page's colour, never opacity on the card: that flattens the 3D scene). `extra` darkens the side cards only. */
export const veilOf = (angle: number, extra = 0): number => Math.min(VEIL_MAX, (Math.abs(angle) / VEIL_AT) * VEIL_MAX + extra)

/** How many cards a drag of `dragDeg` turns the ring on release: the nearest whole step. */
export const snapOf = (dragDeg: number): number => Math.round(-dragDeg / STEP) || 0

type Lead = Pick<Problem, 'headline' | 'cost'>

/** The money a card leads with, which is the money the header adds up; null when it leads with a count, or with nothing. */
const leadMoney = (p: Lead): Money | null => (p.headline !== null && p.headline?.figure === undefined && hasAmount(p.cost) ? p.cost : null)

/** What a card leads with: its money, or the figure its check counted, with the words after it. Null: the card shows nothing there. */
export function leadOf(p: Lead, d: Display): { figure: string; words: string } | null {
  const money = leadMoney(p)
  if (money) return { figure: fmtMoney(money, d, { cents: 'always' }), words: p.headline?.words ?? 'at stake' }
  return p.headline?.figure === undefined ? null : { figure: p.headline.figure, words: p.headline.words }
}

/**
 * The money cards put at stake: the sum of what they lead with, in the first such card's currency, and a note that says
 * how many of the cards it covers ("at stake in 5 of 6", plain "at stake" when it covers them all). Money on a card that
 * leads with something else is left out, so a person can check the sum against the cards. Cards priced in another
 * currency are never added in, so the note counts them apart. Null when no card leads with money.
 */
export function stakeOf(cards: readonly Lead[]): { total: Money; note: string } | null {
  const priced = cards.map(leadMoney).filter(m => m !== null)
  const currency = priced[0]?.currency
  if (currency === undefined) return null
  const same = priced.filter(m => m.currency === currency)
  const other = priced.length - same.length
  return {
    total: { minor: same.reduce((t, m) => t + m.minor, 0), currency },
    note: `at stake${same.length === cards.length ? '' : ` in ${same.length} of ${cards.length}`}${other === 0 ? '' : `, plus ${other} in another currency`}`,
  }
}

/**
 * The header's money: what the live cards put at stake, and with every card handled, nothing left of what they had. Null
 * when no card leads with money, or did.
 */
export function headerStake(live: readonly Lead[], handled: readonly Lead[]): { total: Money; note: string } | null {
  if (live.length > 0) return stakeOf(live)
  const had = stakeOf(handled)
  return had && { total: { minor: 0, currency: had.total.currency }, note: 'nothing left at stake' }
}

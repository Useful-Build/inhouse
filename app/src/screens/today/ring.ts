// The ring's maths (Today on a computer): the cards stand on a cylinder, the front one facing the person, the others at
// their shortest way round from it, so the cards before the front one are on the left. Numbers from the approved board.
import type { Money } from '../../agent/types'
import { hasAmount } from '../../lib/format'

/** Degrees between two cards round the ring. */
export const STEP = 40
/** The cylinder's radius, px. */
export const RADIUS = 590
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

/** How much darker Handled today's side cards are: those cards are behind the person already. */
export const HANDLED_VEIL = 0.12

/** A side card's veil (in the page's colour, never opacity on the card: that flattens the 3D scene). `extra` darkens the side cards only. */
export const veilOf = (angle: number, extra = 0): number => Math.min(VEIL_MAX, (Math.abs(angle) / VEIL_AT) * VEIL_MAX + extra)

/** How many cards a drag of `dragDeg` turns the ring on release: the nearest whole step. */
export const snapOf = (dragDeg: number): number => Math.round(-dragDeg / STEP) || 0

/**
 * The money the live cards put at stake: the sum of the amounts in the first priced card's currency; cards with no
 * amount are `unpriced`, and cards priced in another currency `otherCurrency` (never added into the sum).
 */
export function stakeOf(costs: readonly Money[]): { total: Money | null; unpriced: number; otherCurrency: number } {
  const priced = costs.filter(hasAmount)
  const currency = priced[0]?.currency
  const same = priced.filter(m => m.currency === currency)
  return {
    total: currency === undefined ? null : { minor: same.reduce((t, m) => t + m.minor, 0), currency },
    unpriced: costs.length - priced.length,
    otherCurrency: priced.length - same.length,
  }
}

/**
 * The note under the money: "at stake", ", plus 1 not priced" when a card has no amount. With no card priced the money
 * reads "Not priced", so the note only counts the cards ("1 card with no amount").
 */
export function stakeNote(s: { total: Money | null; unpriced: number; otherCurrency: number }): string {
  if (s.total === null) return `${s.unpriced} ${s.unpriced === 1 ? 'card' : 'cards'} with no amount`
  const plus = [s.unpriced ? `${s.unpriced} not priced` : '', s.otherCurrency ? `${s.otherCurrency} in another currency` : ''].filter(Boolean)
  return `at stake${plus.map(p => `, plus ${p}`).join('')}`
}

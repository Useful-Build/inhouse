// A Today card's big number, from the kinds table's fixed words. Apart from shared/today-cards.ts, which Today loads first:
// this one needs the whole table (every kind's rule, question and label), and the page only reads the finished headline.
// No npm import may be reached from here, types included: the hub's tests use it, and where only the hub's packages are
// installed a file outside app/hub can't resolve any.
import { PROBLEM_KINDS } from './contract/today-kinds.ts'
import type { KindHeadline, PercentHeadline, ProblemKey } from './contract/today-kinds.ts'

/** The measure a percent belongs to: the one the check named, or by its range on an item from before it named one. */
export const percentOf = (h: Extract<KindHeadline, { of: 'percent' }>, v: number, measure?: string | null): PercentHeadline | undefined =>
  [h, ...(h.or ?? [])].find(r => v >= r.min && v <= r.max && (r.measure === undefined || measure === undefined || r.measure === measure))

/**
 * The number the check counted for a card of `key`, as the card may show it: a whole count, or a percent as finely as
 * its tool allows, that the kind's own rule allows. The range is held before rounding: 1.96% is not "over 2%". Null for
 * anything else, and for a kind that leads with money.
 */
export function headlineNumber(key: ProblemKey, v: unknown, measure?: string | null): number | null {
  const h = PROBLEM_KINDS[key].headline
  if (h.of === 'money' || typeof v !== 'number') return null
  if (h.of === 'count') return v >= h.min && v <= (h.max ?? Infinity) && Number.isSafeInteger(v) ? v : null
  const range = percentOf(h, v, measure)
  if (range === undefined) return null
  const unit = 10 ** range.decimals
  return Math.round(v * unit) / unit
}

/**
 * What a card leads with (`ProblemSchema.headline`). `number` is the item's own: undefined on an item from before the
 * check gave one, whose money is only known to be "at stake", so it takes no kind's words. Null: the check gave a counted
 * kind no number it can show, so the card leads with nothing.
 */
export function headlineOf(key: ProblemKey, number: number | null | undefined, measure?: string | null): { figure?: string; words: string } | null | undefined {
  if (number === undefined) return undefined
  const h = PROBLEM_KINDS[key].headline
  if (h.of === 'money') return { words: h.words }
  const n = headlineNumber(key, number, measure)
  if (n === null || number === null) return null
  return h.of === 'percent' ? { figure: `${n}%`, words: percentOf(h, number, measure)!.words } : { figure: String(n).replace(/\B(?=(\d{3})+$)/g, ','), words: h.words[n === 1 ? 0 : 1] }
}

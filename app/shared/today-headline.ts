// A Today card's big number, from the kinds table's fixed words. Apart from shared/today-cards.ts, which Today loads first:
// this one needs the whole table (every kind's rule, question and label), and the page only reads the finished headline.
import type { ProblemHeadline } from './contract/problem.ts'
import { PROBLEM_KINDS } from './contract/today-kinds.ts'
import type { ProblemKey } from './contract/today-kinds.ts'

/**
 * The number the check counted for a card of `key`, as the card may show it: a whole count, or a percent to one decimal,
 * that the kind's own rule allows. Null for anything else, and for a kind that leads with money.
 */
export function headlineNumber(key: ProblemKey, v: unknown): number | null {
  const h = PROBLEM_KINDS[key].headline
  if (h.of === 'money' || typeof v !== 'number') return null
  const n = h.of === 'percent' ? Math.round(v * 10) / 10 : v
  if (h.of === 'count' && !Number.isSafeInteger(n)) return null
  return n >= h.min && n <= (h.max ?? Infinity) ? n : null
}

/**
 * What a card leads with (`ProblemSchema.headline`). `number` is the item's own: undefined on an item from before the
 * check gave one, whose money is only known to be "at stake", so it takes no kind's words.
 */
export function headlineOf(key: ProblemKey, number: number | null | undefined): ProblemHeadline | undefined {
  if (number === undefined) return undefined
  const h = PROBLEM_KINDS[key].headline
  if (h.of === 'money') return { words: h.words }
  const n = headlineNumber(key, number)
  if (n === null) return undefined
  return h.of === 'percent' ? { figure: `${n}%`, words: h.words } : { figure: String(n).replace(/\B(?=(\d{3})+$)/g, ','), words: h.words[n === 1 ? 0 : 1] }
}

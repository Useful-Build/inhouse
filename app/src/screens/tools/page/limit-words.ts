// A Shopify change's limits as its row says them: one short line under the name, and each one named behind the arrow. The
// numbers and units are the server's (CeilingRow); Settings > Actions and limits says the same ones in full sentences.
import type { CeilingRow } from '../../../agent/types'
import { fmtCount } from '../../../lib/format'
import { display } from '../../../state/display'
import { amount } from '../../settings/ceiling-words'

/** "Up to 100 orders at a time", "One order at a time", "Up to $500 each". */
export function shortLimit(r: CeilingRow): string {
  if (r.measure.kind === 'money') return `Up to ${amount(r, r.unitsMax)} each`
  const words = r.measure.label.split(' ')
  if (r.unitsMax > 1) return `Up to ${fmtCount(r.unitsMax, display())} ${words.at(-1)} at a time`
  return words.length > 1 ? 'One at a time' : `One ${amount(r, 1).replace(/^\S+ /, '')} at a time`
}

/** Every limit that applies, each under its own name. A refund's one limit is its largest. */
export function limitFacts(r: CeilingRow): { label: string; value: string }[] {
  if (r.measure.kind === 'money' && !r.applies.perDay && !r.applies.batch) return [{ label: 'Largest refund', value: amount(r, r.unitsMax) }]
  return [
    ...(r.applies.perDay ? [{ label: 'Without asking, once you allow it', value: `Up to ${amount(r, r.perDayMax)} a day` }] : []),
    { label: 'In one action', value: `Up to ${amount(r, r.unitsMax)}` },
    ...(r.applies.batch ? [{ label: 'In one batch', value: `More than ${fmtCount(r.bulkThreshold, display())} always asks, up to ${fmtCount(r.batchMax, display())}` }] : []),
  ]
}

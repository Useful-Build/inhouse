import { describe, expect, test } from 'vitest'
import { z } from 'zod'
import { TodayAnswerSchema } from '../../shared/contract/today.ts'
import { reorderCard, reorderOf } from '../../shared/reorder.ts'
import { WORDS } from '../stock/words.ts'
import { toProblem } from './problem.ts'

// The keys a reorder line and its sum had before a line could say `days`, pinned: a tab opened before a deploy still
// holds Today's answer to exactly these, so this list must not follow the current schema.
const strict = (keys: string[], over: z.ZodRawShape = {}) => z.strictObject({ ...Object.fromEntries(keys.map(k => [k, z.unknown()])), ...over })
const OPEN_TAB_LINE = strict(['variantId', 'sku', 'title', 'supplier', 'deliveryDays', 'minOrder', 'packSize', 'unitCost', 'sold', 'available', 'onWay', 'daysLeft', 'runOut', 'orderBy', 'need', 'quantity', 'cost', 'missing', 'overdue', 'paceLow'])
// That reader drops a key it doesn't know on the card itself, never one inside the sum.
const OPEN_TAB_CARD = z.object({ reorder: strict(['today', 'readAt', 'soldDays', 'coverDays', 'total'], { lines: z.array(OPEN_TAB_LINE) }).optional() })

describe('an item to reorder that could sell on only some of the days', () => {
  const today = '2026-11-16'
  const supply = { supplier: 'Kestrel Supply', deliveryDays: 14, minOrder: 1, packSize: 1, unitCost: null }
  const plan = reorderOf(today, [{ variantId: 'v', sku: 'CAP-1', title: 'Cap', stock: { sold: 20, available: 10, incoming: 0, ordered: 0, days: 4 }, supply, readAtMs: 1000 }])!
  const problem = toProblem({
    id: `p_${'a'.padEnd(22, 'x')}`, key: 'low-stock', sev: 'amber', area: 'Stock', since: null, foundAt: { iso: new Date(1000).toISOString(), ms: 1000 }, routineRun: 'run', ...reorderCard(plan.reorder, WORDS), reorder: plan.reorder,
  }, 'USD', 1000, 1000, today)
  const answer = TodayAnswerSchema.parse({ items: [problem], aside: {}, newAt: {}, check: { lastAt: null, nextAt: null }, summary: null, handled: [], previous: [], progress: null, receipt: null, skippedTool: null, picks: null })

  test('a tab opened before the deploy still reads the card, with its words counted over those days', () => {
    expect(OPEN_TAB_CARD.safeParse(answer.items[0]).error).toBeUndefined()
    expect(answer.items[0]).toMatchObject({ title: 'Cap runs out Nov 18', sub: 'Kestrel Supply takes 14 days to deliver, so an order placed today lands 12 days after it runs out.', facts: [{ value: 'Nov 4, passed' }, { value: '210 units' }, {}] })
  })
})

// A Shopify change's limits in its row's short words. Ways they could mislead: one item reads as a plural or as "Up to 1";
// a two-word unit is cut to a half that means something else for one item; money reads as a count; a limit that doesn't
// apply is named.
import { expect, test } from 'vitest'
import type { CeilingRow } from '../../../agent/types'
import { limitFacts, shortLimit } from './limit-words'

const row = (label: string, unitsMax: number, over: Partial<CeilingRow> = {}): CeilingRow => ({
  operation: 'shopify.order.tag_add', title: 'Add tags to orders', description: '', tool: 'Shopify', measure: { kind: 'count', label }, applies: { perDay: true, batch: true },
  guardrails: [], approverKind: 'person', enabled: true, perDayMax: 1000, unitsMax, bulkThreshold: 5, batchMax: 500, ...over,
}) as CeilingRow
const REFUND = row('', 50_000, { measure: { kind: 'money', currency: 'USD' }, applies: { perDay: false, batch: false } } as Partial<CeilingRow>)

test('the line under a change is how much goes in one action', () => {
  expect(shortLimit(row('orders', 100))).toBe('Up to 100 orders at a time')
  expect(shortLimit(row('orders', 1))).toBe('One order at a time')
  expect(shortLimit(row('stock units', 500))).toBe('Up to 500 units at a time')
  expect(shortLimit(row('draft orders', 1))).toBe('One at a time')
  expect(shortLimit(REFUND)).toBe('Up to $500 each')
})

test('behind the arrow each limit that applies has its name, and no other', () => {
  expect(limitFacts(row('stock units', 500))).toEqual([
    { label: 'Without asking, once you allow it', value: 'Up to 1,000 stock units a day' }, { label: 'In one action', value: 'Up to 500 stock units' }, { label: 'In one batch', value: 'More than 5 always asks, up to 500' },
  ])
  expect(limitFacts(row('products', 1, { applies: { perDay: false, batch: false } }))).toEqual([{ label: 'In one action', value: 'Up to 1 product' }])
  expect(limitFacts(REFUND)).toEqual([{ label: 'Largest refund', value: '$500' }])
})

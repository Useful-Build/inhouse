// S-51: a notes column wraps, a number stays on one line. Ways it fails: a sentence-long cell makes the table one very
// wide row to scroll; an amount breaks over two lines.
import { describe, expect, test } from 'vitest'
import { numberLike } from './table-cells'

describe('numberLike (which table cells keep one line)', () => {
  test.each(['$1,204.50', '42', '-3.5%', '12 kg', '2026-11-20', '€99', '3 × 4', '(12)'])('%s is a number: one line', t => expect(numberLike(t)).toBe(true))
  test.each(['Waiting on the supplier to confirm the restock date', 'Order 1042 is late', 'SKU-RIDGE-30L', '', 'n/a'])('%s is text: it wraps', t => expect(numberLike(t)).toBe(false))
})

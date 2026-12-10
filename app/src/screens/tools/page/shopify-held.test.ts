import { describe, expect, test } from 'vitest'
import { heldOf } from './levels'

// A change row shows Shopify's own state when no change can run: never the Admin's switch under a paused or missing Shopify.
describe('heldOf', () => {
  test.each([
    ['On', null],
    ['Paused', 'Paused'],
    ['Not yet', 'Not yet'],
    ['Off', 'Off'],
    ['anything else', 'Off'],
  ])('a read tag of %s holds a change as %s', (tag, held) => { expect(heldOf(tag)).toBe(held) })
})

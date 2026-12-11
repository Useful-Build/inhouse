// The brand's home region (shared/home-region.ts). Ways it can fail, written down first:
//  1. the seam asks for the object without the hint (or with another region), so a new brand's object lands wherever
//     its first caller ran;
//  2. the seam answers some other object than the one named.
// That every reach goes through the seam is build-support/home-region-reach.test.ts.
import { describe, expect, it } from 'vitest'
import { HOME_REGION, homeObject } from './home-region.ts'

describe('homeObject', () => {
  it('asks the namespace for the named object with the home region as its location hint, and answers that stub', () => {
    const asked: unknown[][] = []
    const stub = { name: 'the stub' }
    const namespace = { getByName: (...args: unknown[]) => (asked.push(args), stub) }
    expect(homeObject(namespace, 'brand')).toBe(stub)
    expect(asked).toEqual([['brand', { locationHint: 'enam' }]])
    expect(HOME_REGION).toBe('enam')
  })
})

// The drawn-figure cache (S-02b round 1). Ways it could break, written first: it counts figures, not their size, so a
// few dozen big figures hold hundreds of megabytes; it drops the newest instead of the oldest; a figure drawn again is
// counted twice; one figure bigger than the whole budget evicts itself and is never kept.
import { describe, expect, it } from 'vitest'
import { FIGURE_CACHE_CHARS, figureCache } from './figure-cache'

describe('the figure cache', () => {
  it('holds figures by size: big ones push the oldest out, and it never holds more than its budget', () => {
    const cache = figureCache()
    const big = 'x'.repeat(2_000_000)
    for (let i = 0; i < 40; i++) cache.set(`k${i}`, big)
    expect(cache.size.chars).toBeLessThanOrEqual(FIGURE_CACHE_CHARS)
    expect(cache.size.figures).toBe(4)
    expect(cache.get('k39')).toBe(big)
    expect(cache.get('k35')).toBeUndefined()
  })

  it('keeps many small figures, counts one drawn again once, and keeps a figure bigger than the budget alone', () => {
    const cache = figureCache(100)
    for (let i = 0; i < 10; i++) cache.set(`k${i}`, 'x'.repeat(10))
    expect(cache.size).toEqual({ figures: 10, chars: 100 })
    cache.set('k9', 'y'.repeat(10))
    expect(cache.size).toEqual({ figures: 10, chars: 100 })
    expect(cache.get('k0')).toBe('x'.repeat(10))
    cache.set('huge', 'z'.repeat(150))
    expect(cache.size).toEqual({ figures: 1, chars: 150 })
    expect(cache.get('huge')).toBe('z'.repeat(150))
  })
})

// The drawn-figure cache (S-02b round 1). Ways it could break, written first: it counts figures, not their size, so a
// few dozen big figures hold hundreds of megabytes; it drops the newest instead of the oldest; a figure drawn again is
// counted twice; one figure bigger than the whole budget evicts itself and is never kept.
import { describe, expect, it, vi } from 'vitest'
import { FIGURE_CACHE_CHARS, FIGURE_SIZES_KEY, figureCache, figureHash, figureSizes } from './figure-cache'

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

describe("the tab's figure sizes", () => {
  const memory = () => {
    const kept = new Map<string, string>()
    return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v) }, kept }
  }
  const SOURCE = '1|light|flowchart LR\n  Secret[Margins by supplier] --> B'

  it('a reload (a new page on the same storage) still knows a size; the storage holds a hash and two numbers, never the source', () => {
    const storage = memory()
    figureSizes(storage).set(SOURCE, { w: 640, h: 300 })
    expect(figureSizes(storage).get(SOURCE)).toEqual({ w: 640, h: 300 })
    const raw = storage.kept.get(FIGURE_SIZES_KEY) ?? ''
    expect(raw).toBe(JSON.stringify([[figureHash(SOURCE), 640, 300]]))
    expect(raw).not.toContain('flowchart')
    expect(raw).not.toContain('Margins')
    expect(figureSizes(storage).get('1|dark|flowchart LR')).toBeUndefined()
  })

  it('keeps at most its count, the oldest out first, and takes a figure drawn again at its newest size', () => {
    const storage = memory()
    const sizes = figureSizes(storage, 3)
    for (let i = 0; i < 5; i++) sizes.set(`k${i}`, { w: 100 + i, h: 50 })
    sizes.set('k4', { w: 999, h: 10 })
    const again = figureSizes(storage, 3)
    expect(['k0', 'k1'].map(k => again.get(k))).toEqual([undefined, undefined])
    expect(again.get('k2')).toEqual({ w: 102, h: 50 })
    expect(again.get('k4')).toEqual({ w: 999, h: 10 })
  })

  it('a figure drawn again at the same size is the newest: the least recently drawn goes first', () => {
    const storage = memory()
    const sizes = figureSizes(storage, 3)
    for (let i = 0; i < 3; i++) sizes.set(`k${i}`, { w: 100 + i, h: 50 })
    sizes.set('k0', { w: 100, h: 50 })
    sizes.set('k3', { w: 103, h: 50 })
    const again = figureSizes(storage, 3)
    expect(again.get('k0')).toEqual({ w: 100, h: 50 })
    expect(again.get('k1')).toBeUndefined()
  })

  it('starts over from a storage it cannot read, and keeps sizes for the page when it cannot write', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const broken = { getItem: () => '{not json', setItem: () => { throw new Error('quota') } }
    const sizes = figureSizes(broken)
    sizes.set('k', { w: 10, h: 20 })
    expect(sizes.get('k')).toEqual({ w: 10, h: 20 })
    // Entries that aren't a hash and two positive numbers are left out.
    const odd = memory()
    odd.setItem(FIGURE_SIZES_KEY, JSON.stringify([['a', 1, 2], ['b', -1, 2], ['c', '1', 2], 'x']))
    expect(figureSizes(odd).get('a')).toBeUndefined()
    expect(warn).toHaveBeenCalledTimes(2)
    warn.mockRestore()
  })
})


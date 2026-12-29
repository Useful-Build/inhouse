// @vitest-environment jsdom
// Highlighted code, and the tab's cache of it. Ways it could break, written first:
//  - code shown again (a chat opened again) is plain in its first frame and coloured a moment later;
//  - the cache grows without end (hundreds of blocks, or a few huge code files), drops the newest or the most recently
//    shown instead of the least recently used, or counts a block set again twice;
//  - one language's lines are shown for the same text in another, or the lines of other code;
//  - code still being written (`on` false) shows colours.
import { createElement } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Token } from '@/lib/highlight'

const fake = vi.hoisted(() => ({ highlight: vi.fn() }))
vi.mock('@/lib/highlight', () => ({ highlight: fake.highlight }))
const { TOKEN_CACHE_BLOCKS, tokenCache, useHighlight } = await import('./use-highlight')
// Loaded before the tests: code that first loads while one runs can arrive after it has looked.
await vi.importActual('@/lib/highlight')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const lines = (tag: string): Token[][] => [[{ text: tag, kind: 'keyword' }]]

describe('tokenCache', () => {
  it('holds at most its blocks, the least recently used out first', () => {
    const cache = tokenCache(3, 1_000)
    cache.set('a', 'sql', lines('a'))
    cache.set('b', 'sql', lines('b'))
    cache.set('c', 'sql', lines('c'))
    // Reading `a` makes it the most recently used: `b` goes when `d` comes.
    expect(cache.get('a', 'sql')).toEqual(lines('a'))
    cache.set('d', 'sql', lines('d'))
    expect(cache.size.blocks).toBe(3)
    expect(cache.get('b', 'sql')).toBeUndefined()
    expect(cache.get('a', 'sql')).toEqual(lines('a'))
    expect(cache.get('d', 'sql')).toEqual(lines('d'))
  })

  it('holds at most its characters of code, counts a block set again once, and keeps one bigger than the budget alone', () => {
    const cache = tokenCache(100, 10)
    cache.set('12345', 'sql', lines('x'))
    cache.set('12345', 'sql', lines('y'))
    expect(cache.size).toEqual({ blocks: 1, chars: 5 })
    expect(cache.get('12345', 'sql')).toEqual(lines('y'))
    cache.set('678901', 'sql', lines('z'))
    expect(cache.size).toEqual({ blocks: 1, chars: 6 })
    cache.set('x'.repeat(50), 'sql', lines('big'))
    expect(cache.size).toEqual({ blocks: 1, chars: 50 })
    expect(cache.get('x'.repeat(50), 'sql')).toEqual(lines('big'))
  })

  it('keeps each language apart', () => {
    const cache = tokenCache()
    cache.set('x = 1', 'python', lines('py'))
    expect(cache.get('x = 1', 'toml')).toBeUndefined()
    expect(cache.get('x = 1', 'python')).toEqual(lines('py'))
  })

  it('never holds more than its block budget, whatever is set', () => {
    const cache = tokenCache()
    for (let i = 0; i < TOKEN_CACHE_BLOCKS * 3; i++) cache.set(`select ${i}`, 'sql', lines(String(i)))
    expect(cache.size.blocks).toBe(TOKEN_CACHE_BLOCKS)
    expect(cache.get(`select ${TOKEN_CACHE_BLOCKS * 3 - 1}`, 'sql')).toBeDefined()
    expect(cache.get('select 0', 'sql')).toBeUndefined()
  })
})

describe('useHighlight', () => {
  let host: HTMLDivElement
  let root: ReturnType<typeof createRoot>
  const seen: (Token[][] | null)[] = []
  function Probe({ code, on = true }: { code: string; on?: boolean }) {
    const got = useHighlight(code, 'sql', on)
    seen.push(got)
    return null
  }
  beforeEach(() => {
    fake.highlight.mockReset()
    seen.length = 0
    host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  })
  afterEach(() => { act(() => root.unmount()); host.remove() })
  const settle = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve() })

  it('code highlighted before in this tab is coloured from its first render, without highlighting it again', async () => {
    fake.highlight.mockResolvedValue(lines('first'))
    await act(async () => root.render(createElement(Probe, { code: 'select 1' })))
    await settle()
    expect(seen[0]).toBeNull()
    expect(seen.at(-1)).toEqual(lines('first'))
    act(() => root.unmount())
    root = createRoot(host)
    seen.length = 0
    // The first render alone, before any effect.
    act(() => { root.render(createElement(Probe, { code: 'select 1' })) })
    expect(seen[0]).toEqual(lines('first'))
    await settle()
    expect(fake.highlight).toHaveBeenCalledTimes(1)
  })

  it('never shows the lines of other code, and shows none while the code is still being written', async () => {
    fake.highlight.mockResolvedValue(lines('two'))
    await act(async () => root.render(createElement(Probe, { code: 'select 2' })))
    await settle()
    seen.length = 0
    let land: (l: Token[][]) => void = () => {}
    fake.highlight.mockReturnValueOnce(new Promise<Token[][]>(r => { land = r }))
    await act(async () => root.render(createElement(Probe, { code: 'select 3' })))
    expect(seen.at(-1)).toBeNull()
    await act(async () => { land(lines('three')) })
    await settle()
    expect(seen.at(-1)).toEqual(lines('three'))
    await act(async () => root.render(createElement(Probe, { code: 'select 2', on: false })))
    expect(seen.at(-1)).toBeNull()
  })
})

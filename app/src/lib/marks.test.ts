import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The module keeps what each mark waits for, so every test starts from a fresh copy of it and an empty mark buffer.
const load = async () => { vi.resetModules(); return import('./marks.ts') }
const names = () => performance.getEntriesByType('mark').map(m => m.name).filter(n => n.startsWith('ih:'))
/** A frame, then the task after it. */
const paint = () => vi.advanceTimersByTimeAsync(0)

beforeEach(() => {
  performance.clearMarks()
  vi.useFakeTimers({ toFake: ['setTimeout'] })
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => { cb(); return 0 })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('the browser speed marks', () => {
  it('sets each mark once per action, in the order its signs come, and never holds more than one entry per name', async () => {
    const m = await load()
    m.begin('send', ['send-ack', 'first-frame'], 'c1')
    m.reached('first-frame', 'c1')
    m.reached('send-ack', 'c1')
    m.reached('send-ack', 'c1')
    expect(names()).toEqual(['ih:send', 'ih:first-frame', 'ih:send-ack'])
    // The next action clears the family: the old entries are gone, not stacked.
    m.begin('send', ['send-ack', 'first-frame'], 'c1')
    expect(names()).toEqual(['ih:send'])
  })

  it('ignores a sign from another chat and a sign no action waits for', async () => {
    const m = await load()
    m.begin('send', ['send-ack'], 'c1')
    m.reached('send-ack', 'c2')
    m.reached('send-ack')
    m.reached('first-frame', 'c1')
    expect(names()).toEqual(['ih:send'])
    m.reached('send-ack', 'c1')
    expect(names()).toEqual(['ih:send', 'ih:send-ack'])
  })

  it('sets a painted mark after the paint, the first sign only, or the newest one when asked for the latest', async () => {
    const m = await load()
    m.begin('send', ['first-words', 'last-word'], 'c1')
    m.painted('first-words', 'c1')
    m.painted('last-word', 'c1', true)
    expect(names()).toEqual(['ih:send'])
    await paint()
    expect(names()).toEqual(['ih:send', 'ih:first-words', 'ih:last-word'])
    const firstWordsAt = performance.getEntriesByName('ih:first-words')[0]!.startTime
    const lastWordAt = performance.getEntriesByName('ih:last-word')[0]!.startTime
    m.painted('first-words', 'c1')
    m.painted('last-word', 'c1', true)
    await paint()
    expect(performance.getEntriesByName('ih:first-words').map(e => e.startTime)).toEqual([firstWordsAt])
    // The latest sign replaces the entry: one per name, the newer time.
    const lastWord = performance.getEntriesByName('ih:last-word')
    expect(lastWord).toHaveLength(1)
    expect(lastWord[0]!.startTime).toBeGreaterThanOrEqual(lastWordAt)
  })

  it('drops a painted mark for an action that a newer one replaced before the paint', async () => {
    const m = await load()
    m.begin('chat-open', ['chat-painted'])
    m.painted('chat-painted')
    m.begin('chat-open', ['chat-painted'])
    await paint()
    expect(names()).toEqual(['ih:chat-open'])
  })

  it('waits for the two load marks from the start and sets each once', async () => {
    const m = await load()
    m.painted('app-shell')
    m.painted('app-ready')
    await paint()
    m.painted('app-shell')
    await paint()
    expect(names()).toEqual(['ih:app-shell', 'ih:app-ready'])
  })
})

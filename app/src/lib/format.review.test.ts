// A test for each code fix that fails without it. The format check's probes are in
// format.check.test.ts; the call sites' helpers are what format.golden.test.ts now calls.
import { afterEach, describe, expect, test, vi } from 'vitest'

// The mock reads and writes localStorage: one in memory, with each write counted.
const store = new Map<string, string>()
const writes: string[] = []
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { writes.push(k); store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})
const { MockAgent } = await import('../agent/mock')
await (await import('../agent/testing/warm-engine')).warmMockEngine()
const { DEMO_START } = await import('../agent/demo-clock')
const F = await import('./format')
const { display } = await import('../state/display')
const d = display()
const STATE_KEY = 'inhouse.demo.v2'

afterEach(() => {
  vi.useRealTimers()
  store.clear()
  writes.length = 0
})

describe('item 4: a duration under a second is never grouped', () => {
  test('999.6 ms rounds to "1000ms", not "1,000ms"', () => {
    expect(F.fmtDuration(999.6, d)).toBe('1000ms')
    expect(F.fmtDuration(820, d)).toBe('820ms')
  })
})

describe('item 6: a state saved before C1 is saved back converted once, on load', () => {
  test('a state saved in the current shape is not written again on load', async () => {
    const agent = new MockAgent()
    await agent.runRoutine('routine-morning-check')
    writes.length = 0
    new MockAgent()
    expect(writes.filter(k => k === STATE_KEY)).toEqual([])
  })
})

describe('item 7: what the agent did, its note and Activity\'s "by" are sentences built from instants', () => {
  test('fmtProse writes each time in the display zone and refuses a token with no time', () => {
    const at = F.instantOf(DEMO_START.getTime())
    expect(F.fmtProse({ text: 'Paused at {at:time}. New date: {at:weekday}', times: { at } }, d)).toBe(`Paused at ${F.fmtTime(at, d)}. New date: ${F.fmtWeekday(at, d)}`)
    expect(() => F.fmtProse({ text: 'Paused at {at:time}', times: {} }, d)).toThrow()
    expect(() => F.fmtProse({ text: 'Paused at {at}', times: { at } }, d)).toThrow()
  })
})

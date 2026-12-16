// The demo's helpers after a reload (mock-helpers.ts, mock.ts `traceOf`), as the server keeps them with the trace
// (runs-read.ts). Ways it could fail: a reopened task's steps summary leaves its helpers out, so the steps row says
// "Worked" without them; its trace has no helper names or kinds, so the opened row has no helper rows; a helper that
// didn't finish reads as done.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { MockAgent } from './mock'

let storage: Map<string, string>
beforeEach(() => {
  storage = new Map()
  vi.useFakeTimers()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => { storage.set(k, v) },
    removeItem: (k: string) => { storage.delete(k) },
  })
  vi.stubGlobal('window', { addEventListener: () => {} })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** A fresh load of the app on the saved storage (the first load has none). */
async function load() {
  const saved = new Map(storage)
  vi.resetModules()
  storage = saved
  await import('../state/store')
  const { agent } = await import('./index')
  await import('../screens/chat/run')
  const mock = agent as unknown as MockAgent
  await mock.preload()
  return mock
}

describe("a reopened task keeps its helpers", () => {
  test('its steps summary counts them and its trace names each, with how it ended, after a reload too', async () => {
    const first = await load()
    await first.createChat({ id: 'help-reload', title: 'Refunds' })
    await first.send('help-reload', { clientTurnKey: 'help-reload-key-01', text: 'Use helpers to find why refunds are up', model: 'sonnet' })
    await vi.advanceTimersByTimeAsync(60_000)

    // The chat read as a tab that didn't see the turn reads it (route 24): the steps summary counts the helpers.
    const answer = (await first.getChat('help-reload')).messages.find(m => m.role === 'agent' && m.part.type === 'text' && m.part.text.startsWith('Refunds are up'))
    if (answer?.role !== 'agent') throw new Error('the answer is missing')
    expect(answer.steps?.helpers).toEqual({
      count: 3, failed: 1,
      crew: [{ tool: 'mcp__apps__shopify_orders_search', end: 'done' }, { tool: 'mcp__apps__klaviyo_flows_search', end: 'failed' }, { tool: 'Bash', end: 'done' }],
    })
    // The demo keeps a run's steps across a reload (its chat lives in memory only): the trace still names its helpers.
    const again = await load()
    const trace = (await again.getTrace(answer.trace))!
    const helpers = trace.steps.flatMap(s => (s.helper === undefined ? [] : [s.helper]))
    expect(helpers.map(h => [h.name, h.work, h.ended?.outcome])).toEqual([
      ['Read refund reasons', 'reading', 'done'],
      ['Pull Klaviyo flows', 'reading', 'failed'],
      ['Compare last 4 weeks', 'files', 'done'],
    ])
    expect(helpers.map(h => h.ended?.summary ?? null)).toEqual([
      'Refunds are mostly sizing, led by the Trail Shell Jacket in M and L.', null, null,
    ])
    expect(helpers.map(h => trace.steps.filter(s => s.by === h.id).map(s => s.detail))).toEqual([
      ['mcp__apps__shopify_orders_search', 'mcp__inhouse__history_search'], ['mcp__apps__klaviyo_flows_search'], ['Bash', 'Read', 'Write'],
    ])
    for (const s of trace.steps) {
      if (s.helper?.ended === undefined) continue
      expect(s.helper.ended.ms).toBeGreaterThanOrEqual(s.startMs)
      expect(s.helper.ended.ms).toBeLessThanOrEqual(trace.durationMs)
    }
  })

  test('a stopped helper turn reopens as stopped, with its helpers', async () => {
    const first = await load()
    await first.createChat({ id: 'help-stop', title: 'Refunds' })
    const sent = await first.send('help-stop', { clientTurnKey: 'help-stop-key-01', text: 'Use helpers to find why refunds are up', model: 'sonnet' })
    await vi.advanceTimersByTimeAsync(4_000)
    await first.stop(sent.turnId)
    await vi.advanceTimersByTimeAsync(100)

    const page = await first.getChat('help-stop')
    const answer = page.messages.find(m => m.role === 'agent')
    if (answer?.role !== 'agent') throw new Error('the note is missing')
    expect(answer.steps?.outcome).toBe('stopped')
    expect(answer.steps?.helpers?.count).toBeGreaterThan(0)

    const again = await load()
    const trace = (await again.getTrace(answer.trace))!
    expect(trace.outcome).toBe('stopped')
    expect(trace.steps.some(s => s.helper !== undefined)).toBe(true)
  })
})

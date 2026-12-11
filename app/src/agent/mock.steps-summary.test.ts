// Demo parity for route 24's steps summaries: each stored answer the demo's chat page sends carries its turn's summary,
// the same function of the same trace as the server's (shared/steps-summary.ts), so a demo chat's steps rows are final in
// its first frame too. One the demo has no trace for carries none (the client reads its trace, as on the server).
import { describe, expect, it, vi } from 'vitest'
import { stepsSummaryOf } from '../../shared/steps-summary'
import { stepsShown } from '../screens/chat/step-data'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})
const { MockAgent } = await import('./mock')

describe('the demo chat page', () => {
  it("carries each stored answer's steps summary, from the trace its row opens to", async () => {
    const a = new MockAgent()
    const page = await a.getChat('order-tags')
    const answers = page.messages.flatMap(m => (m.role === 'agent' ? [m] : []))
    expect(answers.length).toBeGreaterThan(0)
    for (const m of answers) {
      const trace = await a.getTrace(m.trace)
      expect(m.steps, m.id).toEqual(trace === null ? undefined : stepsSummaryOf(trace))
      // The count is what the opened row lists, so the row the summary showed is the row the trace fills.
      if (trace !== null) expect(m.steps?.count, m.id).toBe(stepsShown(a.read(), trace, undefined).n)
    }
    expect(answers.some(m => m.steps !== undefined && m.steps.count > 0), 'some answer has steps').toBe(true)
  })
})

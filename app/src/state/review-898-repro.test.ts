// Review repro for PR 898 at 84570c5c. Drop into app/src/state/ and run:
//   npx vitest run --project node src/state/review-898-repro.test.ts
// All three fail at 84570c5c.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { MockAgent } from '../agent/mock'
import { AgentError } from '../agent/types'
import type { RunFrame } from '../agent/types'
import type { ChatEvent } from '../../shared/contract/runs'

let storage: Map<string, string>
beforeEach(() => {
  storage = new Map()
  vi.useFakeTimers()
  vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => { storage.set(k, v) }, removeItem: (k: string) => { storage.delete(k) } })
  vi.stubGlobal('window', { addEventListener: () => {} })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

async function load() {
  vi.resetModules()
  const store = await import('./store')
  const { agent } = await import('../agent')
  await import('../screens/chat/run')
  await (agent as unknown as MockAgent).preload()
  return { store, mock: agent as unknown as MockAgent, ui: () => store.useUi.getState() }
}
const settle = () => vi.advanceTimersByTimeAsync(0)
const RUN = 'r_Rrrrrrrrrrrrrrrrrrrrrr'
const T = 't_Aaaaaaaaaaaaaaaaaaaaaa'
const T2 = 't_Bbbbbbbbbbbbbbbbbbbbbb'
const AT = { iso: '2026-11-20T10:00:00.000Z', ms: Date.UTC(2026, 10, 20, 10, 0, 0) }

/** One answered turn whose run has not finished yet (the runner is still releasing it). */
async function endedTurn() {
  const l = await load()
  let onFrame: ((f: RunFrame) => void) | null = null
  vi.spyOn(l.mock, 'attach').mockImplementation((_runId, f) => { onFrame = f; return () => {} })
  const send = vi.spyOn(l.mock, 'send')
  send.mockResolvedValueOnce({ runId: RUN, turnId: T, messageId: `${T}.u`, position: 'starting' })
  let seq = 0
  const frame = (event: ChatEvent) => onFrame!({ runId: RUN, seq: ++seq, at: AT, event } as RunFrame)
  void l.ui().ask('First question')
  await settle()
  frame({ type: 'run.started', runId: RUN, chatId: l.ui().chatId as string })
  frame({ type: 'turn.queued', turnId: T, messageId: `${T}.u`, text: 'First question', attachments: [], priority: 'next', by: 'm_sam' })
  frame({ type: 'turn.started', turnId: T, model: 'sonnet' })
  frame({ type: 'part', turnId: T, messageId: `${T}.0`, part: { type: 'text', text: 'Two.' }, model: 'sonnet', at: AT })
  frame({ type: 'turn.finished', turnId: T, outcome: 'done' })
  expect(l.store.openAnswering(l.ui()), 'turn ended, run still releasing').toBe(false)
  return { l, send, frame }
}

describe('a send into a run that is only ending', () => {
  test('the send fails after run.finished landed: nothing is answering any more (blocking 3)', async () => {
    const { l, send, frame } = await endedTurn()
    let reject!: (e: unknown) => void
    send.mockReturnValueOnce(new Promise((_, rej) => { reject = rej }))
    void l.ui().ask('Second question')
    await settle()
    frame({ type: 'run.finished', runId: RUN, turns: 1, durationMs: 1, cost: { minor: 0, currency: 'USD' } })
    reject(new AgentError('offline', 'The connection dropped.'))
    await settle()
    // Fails: the run is left as { runId: null, sends: 0 }, so "Thinking…" and Stop stay for good.
    expect(l.store.openAnswering(l.ui())).toBe(false)
  })

  test("the run's own turn.queued arrives before the send answers: the question never shows twice (non-blocking)", async () => {
    const { l, send, frame } = await endedTurn()
    let resolve!: (v: unknown) => void
    send.mockReturnValueOnce(new Promise(res => { resolve = res }) as never)
    void l.ui().ask('Second question')
    await settle()
    frame({ type: 'turn.queued', turnId: T2, messageId: `${T2}.u`, text: 'Second question', attachments: [], priority: 'next', by: 'm_sam' })
    const shown = () => l.ui().extras.filter(m => m.role === 'user').map(m => m.text)
    // Fails: ['First question', 'Second question', 'Second question'] until the send answers.
    expect(shown()).toEqual(['First question', 'Second question'])
    resolve({ runId: RUN, turnId: T2, messageId: `${T2}.u`, position: 'starting' })
    await settle()
    expect(shown()).toEqual(['First question', 'Second question'])
  })
})

test('demo, Loading scenario: a brand admin still has the chat controls (blocking 1)', async () => {
  const { agent } = await import('../agent')
  const { canNow } = await import('./can')
  const mock = agent as unknown as MockAgent
  expect(canNow('chat'), 'Normal').toBe(true)
  mock.setDemo({ ...(mock as unknown as { demo: Parameters<MockAgent['setDemo']>[0] }).demo, scenario: 'Loading' })
  // Fails: me() is null while the demo loads, so the gate reads "not a brand person".
  expect(canNow('chat'), 'Loading').toBe(true)
})

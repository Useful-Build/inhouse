import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const reportError = vi.fn()
vi.mock('../report-error', () => ({ reportError: (...a: unknown[]) => reportError(...a) }))

import { ATTACH_WITHIN_MS, attachSeen, expectAttach } from './store-live'

// A fresh run id per test: a followed run is remembered for the life of the module.
let n = 0
let RUN = { runId: 'r_0', chatId: 'c_1' }
let OTHER = { runId: 'r_0b', chatId: 'c_2' }

beforeEach(() => {
  vi.useFakeTimers(); reportError.mockClear()
  n += 1
  RUN = { runId: `r_${n}`, chatId: 'c_1' }
  OTHER = { runId: `r_${n}b`, chatId: 'c_2' }
})
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers() })

describe('a run started for the open chat', () => {
  it('is reported when nothing follows it within 10 s', () => {
    expectAttach(RUN, id => id === 'c_1')
    vi.advanceTimersByTime(ATTACH_WITHIN_MS - 1)
    expect(reportError).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(reportError).toHaveBeenCalledTimes(1)
    expect(reportError.mock.calls[0]![0]).toBe('no-attach')
  })

  it('is not reported when the store follows it in time, even if the run is over by then', () => {
    expectAttach(RUN, () => true)
    vi.advanceTimersByTime(3_000)
    attachSeen(RUN.runId)
    vi.advanceTimersByTime(ATTACH_WITHIN_MS)
    expect(reportError).not.toHaveBeenCalled()
  })

  it('is not reported for a chat that is not open when the time is up', () => {
    let open = true
    expectAttach(RUN, () => open)
    open = false
    vi.advanceTimersByTime(ATTACH_WITHIN_MS)
    expect(reportError).not.toHaveBeenCalled()
  })

  it('waits once for a notice seen twice', () => {
    expectAttach(RUN, () => true)
    vi.advanceTimersByTime(4_000)
    expectAttach(RUN, () => true)
    vi.advanceTimersByTime(ATTACH_WITHIN_MS * 2)
    expect(reportError).toHaveBeenCalledTimes(1)
  })

  it('waits for each run on its own', () => {
    expectAttach(RUN, () => true)
    expectAttach(OTHER, () => true)
    attachSeen(OTHER.runId)
    vi.advanceTimersByTime(ATTACH_WITHIN_MS)
    expect(reportError).toHaveBeenCalledTimes(1)
  })

  it('is not reported when the store followed it before the notice came (the sending tab\'s own answer is first)', () => {
    attachSeen(RUN.runId)
    expectAttach(RUN, () => true)
    vi.advanceTimersByTime(ATTACH_WITHIN_MS)
    expect(reportError).not.toHaveBeenCalled()
  })

  it('names the run in the report, so a second miss is not taken for the first', () => {
    expectAttach(RUN, () => true)
    expectAttach(OTHER, () => true)
    vi.advanceTimersByTime(ATTACH_WITHIN_MS)
    const messages = reportError.mock.calls.map(c => (c[1] as Error).message)
    expect(messages).toEqual([expect.stringContaining(RUN.runId), expect.stringContaining(OTHER.runId)])
  })

  it('remembers only the last 50 followed runs', () => {
    attachSeen(RUN.runId)
    for (let i = 0; i < 50; i++) attachSeen(`${RUN.runId}-x${i}`)
    expectAttach(RUN, () => true)
    vi.advanceTimersByTime(ATTACH_WITHIN_MS)
    expect(reportError).toHaveBeenCalledTimes(1)
  })
})

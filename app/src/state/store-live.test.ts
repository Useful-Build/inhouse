import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const reportError = vi.fn()
vi.mock('../report-error', () => ({ reportError: (...a: unknown[]) => reportError(...a) }))

import { ATTACH_WITHIN_MS, attachSeen, expectAttach } from './store-live'

const RUN = { runId: 'r_1', chatId: 'c_1' }

beforeEach(() => { vi.useFakeTimers(); reportError.mockClear() })
afterEach(() => { attachSeen(RUN.runId); attachSeen('r_2'); vi.useRealTimers() })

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
    expectAttach({ runId: 'r_2', chatId: 'c_2' }, () => true)
    attachSeen('r_2')
    vi.advanceTimersByTime(ATTACH_WITHIN_MS)
    expect(reportError).toHaveBeenCalledTimes(1)
  })
})

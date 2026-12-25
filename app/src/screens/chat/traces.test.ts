// `traceOf` asks the agent for a trace once per id. A message the client made itself (the refusal shown when a send is
// refused, e.g. while the agent is paused) has the empty id, and asking for it sent `GET /api/traces/` (404 and a console error).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

beforeEach(() => {
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => { storage.set(k, v) }, removeItem: (k: string) => { storage.delete(k) } })
  vi.stubGlobal('window', { addEventListener: () => {} })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

async function load() {
  vi.resetModules()
  const { agent } = await import('../../agent')
  const { loadTrace, traceOf, traceFailed, retryTrace, RUNNING_REREAD_MS } = await import('./traces')
  return { agent, loadTrace, traceOf, traceFailed, retryTrace, RUNNING_REREAD_MS }
}

describe('traceOf', () => {
  it('never asks the agent for the empty id, and says there are no steps', async () => {
    const { agent, traceOf } = await load()
    const ask = vi.spyOn(agent, 'getTrace')
    expect(traceOf('')).toBeNull()
    expect(traceOf('')).toBeNull()
    expect(ask).not.toHaveBeenCalled()
  })
  it('asks once for a real id', async () => {
    const { agent, traceOf } = await load()
    const ask = vi.spyOn(agent, 'getTrace').mockResolvedValue(null)
    expect(traceOf('t_AAAAAAAAAAAAAAAAAAAAAA')).toBeUndefined()
    expect(traceOf('t_AAAAAAAAAAAAAAAAAAAAAA')).toBeUndefined()
    expect(ask).toHaveBeenCalledTimes(1)
    expect(ask).toHaveBeenCalledWith('t_AAAAAAAAAAAAAAAAAAAAAA')
  })
  it('a read that failed is not kept for good (U-04): it shows no steps, says it failed, and Retry asks again', async () => {
    const { agent, traceOf, traceFailed, retryTrace } = await load()
    const id = 't_BBBBBBBBBBBBBBBBBBBBBB'
    const trace = { id, title: '', durationMs: 1, cost: { minor: 0, currency: 'USD' }, tokens: '', steps: [] }
    const ask = vi.spyOn(agent, 'getTrace').mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(trace)
    expect(traceOf(id)).toBeUndefined()
    await vi.waitFor(() => expect(traceFailed(id)).toBe(true))
    expect(traceOf(id)).toBeNull()
    expect(ask).toHaveBeenCalledTimes(1)
    retryTrace(id)
    expect(traceFailed(id)).toBe(false)
    expect(traceOf(id)).toBeUndefined()
    await vi.waitFor(() => expect(traceOf(id)).toEqual(trace))
    expect(ask).toHaveBeenCalledTimes(2)
  })
  it('traceOf(id, false) never asks; loadTrace asks once, and again after a failed read', async () => {
    const { agent, loadTrace, traceOf } = await load()
    const id = 't_PPPPPPPPPPPPPPPPPPPPPP'
    const trace = { id, title: '', durationMs: 1, cost: { minor: 0, currency: 'USD' }, tokens: '', steps: [] }
    const ask = vi.spyOn(agent, 'getTrace').mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(trace)
    expect(traceOf(id, false)).toBeUndefined()
    expect(ask).not.toHaveBeenCalled()
    await expect(loadTrace(id)).rejects.toThrow('could not read the steps')
    expect(traceOf(id, false)).toBeNull()
    await Promise.all([loadTrace(id), loadTrace(id)])
    expect(traceOf(id, false)).toEqual(trace)
    expect(ask).toHaveBeenCalledTimes(2)
    await loadTrace(id)
    expect(ask).toHaveBeenCalledTimes(2)
  })
  it('a trace read mid-run is read again when next asked for, and only then while no page shows one', async () => {
    const { agent, traceOf, RUNNING_REREAD_MS } = await load()
    const id = 't_RRRRRRRRRRRRRRRRRRRRRR'
    const at = (durationMs: number) => ({ id, title: '', durationMs, cost: { minor: 0, currency: 'USD' as const }, tokens: '', steps: [] })
    vi.useFakeTimers()
    try {
      const ask = vi.spyOn(agent, 'getTrace').mockResolvedValueOnce({ ...at(1), running: true }).mockResolvedValue(at(2))
      traceOf(id)
      await vi.advanceTimersByTimeAsync(3 * RUNNING_REREAD_MS)
      expect(ask).toHaveBeenCalledTimes(1)
      expect(traceOf(id)).toMatchObject({ durationMs: 1 })
      await vi.advanceTimersByTimeAsync(0)
      expect(traceOf(id)).toMatchObject({ durationMs: 2 })
      expect(ask).toHaveBeenCalledTimes(2)
    } finally { vi.useRealTimers() }
  })
  it('a running trace whose reads fail is read again after a longer wait each time, up to a minute, never given up, and at the usual pace once one works', async () => {
    const { agent, traceOf, RUNNING_REREAD_MS } = await load()
    const id = 't_SSSSSSSSSSSSSSSSSSSSSS'
    const running = { id, title: '', durationMs: 1, cost: { minor: 0, currency: 'USD' as const }, tokens: '', steps: [], running: true as const }
    vi.useFakeTimers()
    try {
      const ask = vi.spyOn(agent, 'getTrace').mockResolvedValueOnce(running).mockRejectedValue(new Error('offline'))
      // How long after the last read the next one goes out, asked as an open sheet asks: every time it draws.
      const wait = async () => {
        const n = ask.mock.calls.length
        let ms = 0
        while (ask.mock.calls.length === n && ms < 120_000) { await vi.advanceTimersByTimeAsync(1000); ms += 1000; traceOf(id) }
        await vi.advanceTimersByTimeAsync(0)
        return ms
      }
      traceOf(id)
      await vi.advanceTimersByTimeAsync(0)
      const waits: number[] = []
      for (let i = 0; i < 6; i++) waits.push(await wait())
      expect(waits).toEqual([RUNNING_REREAD_MS, 10_000, 20_000, 40_000, 60_000, 60_000])
      expect(traceOf(id)).toMatchObject({ running: true })
      ask.mockResolvedValue(running)
      await wait()
      expect(await wait()).toBe(RUNNING_REREAD_MS)
    } finally { vi.useRealTimers() }
  })
})

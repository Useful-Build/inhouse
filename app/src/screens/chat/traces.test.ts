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
  const { loadTrace, peekTrace, traceOf, traceFailed, retryTrace } = await import('./traces')
  return { agent, loadTrace, peekTrace, traceOf, traceFailed, retryTrace }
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
  it('peekTrace never asks; loadTrace asks once, and again after a failed read', async () => {
    const { agent, loadTrace, peekTrace } = await load()
    const id = 't_PPPPPPPPPPPPPPPPPPPPPP'
    const trace = { id, title: '', durationMs: 1, cost: { minor: 0, currency: 'USD' }, tokens: '', steps: [] }
    const ask = vi.spyOn(agent, 'getTrace').mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(trace)
    expect(peekTrace(id)).toBeUndefined()
    expect(ask).not.toHaveBeenCalled()
    expect(await loadTrace(id)).toBe(false)
    expect(peekTrace(id)).toBeNull()
    const [again, twice] = await Promise.all([loadTrace(id), loadTrace(id)])
    expect([again, twice]).toEqual([true, true])
    expect(peekTrace(id)).toEqual(trace)
    expect(ask).toHaveBeenCalledTimes(2)
    expect(await loadTrace(id)).toBe(true)
    expect(ask).toHaveBeenCalledTimes(2)
  })
})

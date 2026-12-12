// The demo's dictation answers as the product's route does for a bad clip, and with one sample sentence for a good one.
import { describe, expect, it, vi } from 'vitest'
import { DICTATION_SAMPLE_RATE, encodeWav } from '../../shared/dictation/wav'
import { AgentError } from './types'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})
const { MockAgent } = await import('./mock')
await (await import('./testing/warm-engine')).warmMockEngine()
const { DEMO_DICTATION } = await import('./demo-dictation')
const clip = (s: number) => new Blob([encodeWav(new Float32Array(Math.round(s * DICTATION_SAMPLE_RATE)))])

describe('MockAgent.dictate', () => {
  it('answers the sample sentence for a good clip', async () => {
    vi.useFakeTimers()
    const p = new MockAgent().dictate(clip(1))
    await vi.advanceTimersByTimeAsync(2000)
    expect(await p).toBe(DEMO_DICTATION)
    vi.useRealTimers()
  })
  it('refuses a too-short tap, a clip over a minute and bytes that are not the WAV format, with the product\'s reasons', async () => {
    const reason = async (b: Blob) => { try { await new MockAgent().dictate(b) } catch (e) { return e instanceof AgentError ? e.reason : 'other' } return 'resolved' }
    expect(await reason(clip(0.1))).toBe('empty')
    expect(await reason(clip(61))).toBe('too_long')
    expect(await reason(new Blob(['not audio, long enough to have a header of forty four bytes....']))).toBe('bad_type')
  })
})

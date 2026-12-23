import fc from 'fast-check'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runs } from '../../../shared/testing/prop-runs'
import { GRACE_MS, PROBE_MAX_MS, Reach } from './reach'

type Step = 'failed' | 'answered' | 'drop' | 'open' | 'retry' | { wait: number }
const step: fc.Arbitrary<Step> = fc.oneof(
  fc.constantFrom('failed' as const, 'answered' as const, 'drop' as const, 'open' as const, 'retry' as const),
  fc.record({ wait: fc.integer({ min: 0, max: GRACE_MS * 2 }) }),
)

describe('whether the page can reach Inhouse', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('says offline only after a whole grace unreachable, never once back, and reads again once per gap', async () => {
    await fc.assert(fc.asyncProperty(fc.array(step, { maxLength: 40 }), async steps => {
      vi.clearAllTimers()
      let returns = 0
      // The server stays unreachable for the probes, so only the steps bring it back.
      const reach: Reach = new Reach({ probe: async () => { reach.failed() }, onChange: () => {}, onReturn: () => { returns++ } })
      let unanswered = false
      let dropped = false
      let missed = false
      let downFor = 0
      let due = 0
      for (const s of steps) {
        if (typeof s === 'object') {
          await vi.advanceTimersByTimeAsync(s.wait)
          if (unanswered || dropped) downFor += s.wait
          if (downFor >= GRACE_MS) missed = true
        } else if (s === 'failed') { reach.failed(); unanswered = true }
        else if (s === 'answered') { reach.answered(); unanswered = false }
        else if (s === 'drop') { reach.socketDropped(); dropped = missed = true }
        else if (s === 'open') { reach.socketOpened(); dropped = unanswered = false }
        else reach.retry()
        if (!unanswered && !dropped) {
          downFor = 0
          if (missed) { due++; missed = false }
        }
        expect(reach.offline).toBe(downFor >= GRACE_MS)
        expect(returns).toBe(due)
      }
      reach.socketOpened()
      expect(reach.offline).toBe(false)
      expect(returns).toBe(due + (missed ? 1 : 0))
    }), { numRuns: runs('default') })
  })

  it('keeps asking while requests go unanswered and stops at the first answer', async () => {
    let asked = 0
    let up = false
    const reach: Reach = new Reach({ probe: async () => { asked++; if (up) reach.answered(); else reach.failed() }, onChange: () => {}, onReturn: () => {} })
    reach.failed()
    await vi.advanceTimersByTimeAsync(PROBE_MAX_MS * 3)
    expect(asked).toBeGreaterThan(2)
    expect(reach.offline).toBe(true)
    up = true
    await vi.advanceTimersByTimeAsync(PROBE_MAX_MS)
    expect(reach.offline).toBe(false)
    const after = asked
    await vi.advanceTimersByTimeAsync(PROBE_MAX_MS * 3)
    expect(asked).toBe(after)
  })
})

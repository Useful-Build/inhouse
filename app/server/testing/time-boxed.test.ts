// checkTimeBoxed: when the box ends, the case fast-check cut short is awaited before the check
// returns, so nothing from it runs into the next test, and a failure it ends with fails the check. The case here waits
// on a gate only the test opens, so the second case is still running when the 50 ms box ends.
import { fc } from '@fast-check/vitest'
import { describe, expect, it, vi } from 'vitest'
import { checkTimeBoxed } from './time-boxed.ts'

/** A property whose first case passes at once and whose later cases wait on the gate, then answer `holds`. */
function gated(holds: boolean) {
  const seen = { started: 0, finished: 0 }
  let open!: () => void
  const gate = new Promise<void>(resolve => { open = resolve })
  const property = fc.asyncProperty(fc.integer(), async () => {
    seen.started++
    if (seen.started === 1) { seen.finished++; return true }
    await gate
    seen.finished++
    return holds
  })
  return { property, seen, open }
}

describe('checkTimeBoxed when the box ends mid-case', () => {
  it('returns only after the case still running has finished, so no case outlives its test', async () => {
    const { property, seen, open } = gated(true)
    let ended = false
    let settled = false
    const check = checkTimeBoxed('gated', property, { numRuns: 5, floor: 0, budgetMs: 50, onBoxEnd: () => { ended = true } }).finally(() => { settled = true })
    await vi.waitFor(() => expect(ended).toBe(true))
    expect(seen).toEqual({ started: 2, finished: 1 })
    // Let every queued callback run: the check is still waiting on the case.
    for (let i = 0; i < 20; i++) await Promise.resolve()
    expect(settled, 'the check returned with a case still running').toBe(false)
    open()
    await expect(check).resolves.toBe(1)
    expect(seen).toEqual({ started: 2, finished: 2 })
  })

  it('fails when the case still running when the box ended fails', async () => {
    const { property, open } = gated(false)
    let ended = false
    const check = checkTimeBoxed('gated', property, { numRuns: 5, floor: 0, budgetMs: 50, onBoxEnd: () => { ended = true } })
    await vi.waitFor(() => expect(ended).toBe(true))
    open()
    await expect(check).rejects.toThrow('gated: the case running when the box ended failed')
  })

  it('the control: with room in the box every run finishes and none is left over', async () => {
    let finished = 0
    const runs = await checkTimeBoxed('roomy', fc.asyncProperty(fc.integer(), async () => { finished++; return true }), { numRuns: 7, floor: 7, budgetMs: 60_000 })
    expect(runs).toBe(7)
    expect(finished).toBe(7)
  })

  it('runs the examples first, inside the count', async () => {
    const seen: number[] = []
    await checkTimeBoxed('examples', fc.asyncProperty(fc.constant(0), async n => { seen.push(n); return true }), { numRuns: 4, floor: 4, budgetMs: 60_000, examples: [[11], [12]] })
    expect(seen).toEqual([11, 12, 0, 0])
  })
})

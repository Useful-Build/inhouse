// The write-safety gate's random M3 properties: every M3 step, and a script's proposals. The harness, and what the gate
// proves, are in write-safety/test-support.ts; the fixed examples and the M2 properties are in write-safety.property.test.ts.
import { fc } from '@fast-check/vitest'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { runs as tierRuns } from '../../shared/testing/prop-runs.ts'
import { M3_FLOOR, M3_FLOOR_RUNS, PER_DAY_MAX, W, addPaths, allow, askFor, atLeast, m3StepArb, noPaths, runSequence, scriptStep, useHub, writeSafetyFile } from './write-safety/test-support.ts'
import type { Step } from './write-safety/test-support.ts'

writeSafetyFile('server/outbox/write-safety.m3.property.test.ts')

describe('the write-safety gate (M3-W): every operation, batches, admin cards, limits, item crashes, throttles and restores', () => {
  beforeAll(async () => {
    await useHub()
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })
  afterAll(() => vi.restoreAllMocks())

  it('holds W1 to W9 over random sequences of every M3 step', async () => {
    const totals = { effects: 0, items: 0, m3: 0 }
    const reached = noPaths()
    const runs = tierRuns('write-safety.m3')
    // Most runs start with "Always allow" for the first member's tags and stock, so runs under a grant, a grant's largest
    // call and its day are common; a third of the worlds cap the tags at 1 or 2 a day.
    const seeds: Step[][] = [[], [...allow(0, 'shop')], [...allow(0, 'shop'), ...allow(0, 'restock')], [...allow(0, 'restock'), ...allow(2, 'draft'), askFor(0, 'shop', 'many')]]
    await fc.assert(fc.asyncProperty(fc.constantFrom(0, 1, 2, 2, 3), PER_DAY_MAX, fc.array(m3StepArb, { minLength: 30, maxLength: 80 }), async (seed, perDayMax, steps) => {
      const out = await runSequence([...seeds[seed]!, ...steps], { ceiling: true, perDayMax, m3: true })
      totals.effects += out.effects
      totals.items += out.itemEffects
      totals.m3 += out.m3Effects
      addPaths(reached, out.paths)
      expect(out.problems).toEqual([])
    }), { numRuns: runs })
    console.info(`M3-W main: ${JSON.stringify({ ...totals, ...reached })} over ${runs} runs`)
    atLeast(totals.effects, M3_FLOOR.effects, M3_FLOOR_RUNS, runs, `writes (${JSON.stringify(totals)})`)
    atLeast(totals.items, M3_FLOOR.items, M3_FLOOR_RUNS, runs, `item writes (${JSON.stringify(totals)})`)
    atLeast(totals.m3, M3_FLOOR.m3, M3_FLOOR_RUNS, runs, `M3 operations' writes (${JSON.stringify(totals)})`)
  }, 600_000)

  it('holds W1 to W11 when a script proposes: its kinds collected, crashes part way and replays, then answered and sent', async () => {
    // Stage 1 M4-K3 (N48): script steps among the steps that answer, drive and send what they made.
    const totals = { effects: 0, items: 0 }
    const runs = tierRuns('write-safety.scripts')
    const steps = fc.oneof(
      W(4, scriptStep),
      W(3, m3StepArb.filter(s => ['drive', 'answer', 'tick', 'dispatch', 'sweep', 'revoke', 'flip', 'ceiling', 'fault', 'resolve', 'undo', 'conn'].includes(s.k))),
    )
    await fc.assert(fc.asyncProperty(fc.boolean(), fc.array(steps, { minLength: 15, maxLength: 50 }), async (granted, rest) => {
      const out = await runSequence([...(granted ? allow(0, 'shop') : []), ...rest], { ceiling: true, perDayMax: 50, m3: true })
      totals.effects += out.effects
      totals.items += out.itemEffects
      expect(out.problems).toEqual([])
    }), { numRuns: runs })
    console.info(`M4-K3 scripts: ${JSON.stringify(totals)} over ${runs} runs`)
    expect(totals.items, `item writes over ${runs} runs: ${JSON.stringify(totals)}`).toBeGreaterThan(0)
  }, 600_000)
})

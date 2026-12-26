// The write-safety gate's random batch send path and its rare paths. The harness, and what the gate proves, are in
// write-safety/test-support.ts; the fixed examples and the M2 properties are in write-safety.property.test.ts.
import { fc } from '@fast-check/vitest'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { runs as tierRuns } from '../../shared/testing/prop-runs.ts'
import type { WriteFault } from '../../test/upstreams/shopify/write/server.ts'
import { M3_SEND_FLOOR, M3_SEND_FLOOR_RUNS, PER_DAY_MAX, RARE_FLOOR, RARE_FLOOR_RUNS, SEND, STALE_TICK, W, addPaths, allow, answer, askFor, atLeast, batchSendPrefix, idx, m3StepArb, noPaths, runSequence, target, useHub, writeSafetyFile } from './write-safety/test-support.ts'
import type { BindingFault, Disturb, Op, SendOpts, SlackFault, Step } from './write-safety/test-support.ts'

writeSafetyFile('server/outbox/write-safety.batch-send.property.test.ts')

describe('the write-safety gate (M3-W): every operation, batches, admin cards, limits, item crashes, throttles and restores', () => {
  beforeAll(async () => {
    await useHub()
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })
  afterAll(() => vi.restoreAllMocks())

  it('holds W1 to W9 on the batch send path: item crashes, throttles, restores, rules changing mid-batch, every fault', async () => {
    const sendPath = m3StepArb.filter(s => ['tick', 'dispatch', 'sweep', 'flip', 'late', 'resolve', 'fault', 'undo', 'revoke', 'role', 'account', 'ceiling', 'restore', 'confirm', 'drive', 'answer', 'conn', 'stop'].includes(s.k))
    const totals = { effects: 0, items: 0 }
    const reached = noPaths()
    const runs = tierRuns('write-safety.batch-send')
    await fc.assert(fc.asyncProperty(PER_DAY_MAX, fc.array(sendPath, { minLength: 5, maxLength: 30 }), async (perDayMax, tail) => {
      const out = await runSequence([...batchSendPrefix, ...tail], { ceiling: true, perDayMax, m3: true })
      totals.effects += out.effects
      totals.items += out.itemEffects
      addPaths(reached, out.paths)
      expect(out.problems).toEqual([])
    }), { numRuns: runs })
    console.info(`M3-W send path: ${JSON.stringify({ ...totals, ...reached })} over ${runs} runs`)
    atLeast(totals.effects, M3_SEND_FLOOR.effects, M3_SEND_FLOOR_RUNS, runs, `writes (${JSON.stringify(totals)})`)
    atLeast(totals.items, M3_SEND_FLOOR.items, M3_SEND_FLOOR_RUNS, runs, `item writes (${JSON.stringify(totals)})`)
  }, 600_000)

  it('#597: the rare paths: items sent under a grant, a restore while an item is out, a crash before an item\'s result is stored', async () => {
    // A grant-backed batch approved at its request and an exact bulk card approved in full, both due; then only the steps
    // around their sends, with a crash before a stored result and a restore inside a call drawn often.
    const prefix: Step[] = [
      ...allow(0, 'shop'),
      { k: 'tick', ms: 11_000, alarm: SEND },
      askFor(0, 'shop', 'few'),
      askFor(0, 'shop', 'many'),
      { ...answer('own', 'approve'), newest: true } as Step,
      { k: 'tick', ms: 11_000, alarm: false },
    ]
    const rareSend: fc.Arbitrary<SendOpts> = fc.record({
      crash: fc.constant(null), flipAt: fc.constant(0), latePermit: fc.constant(false), binding: fc.constantFrom<BindingFault>('ok', 'ok', 'ok', 'hang'),
      inCall: fc.constantFrom<Disturb>('none', 'restore', 'restore', 'restore', 'revoke', 'flip'), inCallAt: fc.integer({ min: 1, max: 4 }), crashOnResult: fc.constantFrom(false, true, true),
    })
    const rare: fc.Arbitrary<Step> = fc.oneof(
      W(5, fc.record({ k: fc.constant('tick' as const), ms: fc.constantFrom(0, 1_500, STALE_TICK), alarm: rareSend })),
      W(3, fc.tuple(fc.record({ k: fc.constant('dispatch' as const), i: idx }), rareSend).map(([a, b]) => ({ ...a, ...b }))),
      W(2, fc.record({ k: fc.constant('sweep' as const), passes: fc.constantFrom<1 | 2>(1, 2) })),
      W(2, fc.record({ k: fc.constant('resolve' as const), i: idx, by: target, outcome: fc.constantFrom('sent' as const, 'failed' as const) })),
      W(1, fc.constant({ k: 'confirm' as const })),
      W(1, fc.record({ k: fc.constant('flip' as const), hookFails: fc.boolean(), pulse: fc.constantFrom(true, false) })),
      W(1, fc.constant({ k: 'late' as const })),
      W(1, fc.record({ k: fc.constant('fault' as const), target: fc.constant<Op>('shop'), shop: fc.constantFrom<WriteFault>('succeed', 'succeed', 'refuse', 'timeout', 'throttle'), slack: fc.constant<SlackFault>('succeed') })),
    )
    const reached = noPaths()
    let effects = 0
    const runs = tierRuns('write-safety.rare')
    await fc.assert(fc.asyncProperty(fc.array(rare, { minLength: 3, maxLength: 15 }), async tail => {
      const out = await runSequence([...prefix, ...tail], { ceiling: true, m3: true })
      effects += out.effects
      addPaths(reached, out.paths)
      expect(out.problems).toEqual([])
    }), { numRuns: runs })
    console.info(`M3-W rare paths: ${JSON.stringify({ effects, ...reached })} over ${runs} runs`)
    atLeast(reached.grantItemCalls, RARE_FLOOR.grantItemCalls, RARE_FLOOR_RUNS, runs, `item calls under a grant (${JSON.stringify(reached)})`)
    atLeast(reached.restoreInItemCall, RARE_FLOOR.restoreInItemCall, RARE_FLOOR_RUNS, runs, `restores inside an item's call (${JSON.stringify(reached)})`)
    atLeast(reached.crashBeforeItemResult, RARE_FLOOR.crashBeforeItemResult, RARE_FLOOR_RUNS, runs, `crashes before an item's result (${JSON.stringify(reached)})`)
  }, 600_000)
})

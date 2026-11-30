// The `clock` op (Stage 1 M5-F): steps the brand's clock so no test waits in real time. Body `{ op: 'clock', action, ... }`:
// - `get`: the reading. `set`: `{ atMs }` freezes the clock there. `advance`: `{ byMs }` moves it on (from its frozen
//   reading, or from real time when none is set, and freezes it there). `clear`: back to real time.
// - Every answer is `{ nowMs, frozen, realMs }`: what the brand's clock says now, whether a test froze it, and the real clock.
// What reads it is server code that takes the brand's time from `testClockNow` (`@test-controls`, server/ops/test-controls.ts),
// the proactive tick's `nowMs` first. The reading is a row in D1, so the Worker and the BrandAgent see the same one; a row
// older than an hour of real time is ignored (TEST_CLOCK_TTL_MS). The hook's `reset` clears it.
import { z } from 'zod'
import { clearTestClock, readTestClock, setTestClock, TEST_CLOCK_MAX_MS } from '@test-controls'
import { defineFakesOp, ok } from './registry.ts'

const MAX_ADVANCE_MS = 366 * 24 * 3_600_000

const ClockSchema = z.discriminatedUnion('action', [
  z.strictObject({ op: z.literal('clock'), action: z.literal('get') }),
  z.strictObject({ op: z.literal('clock'), action: z.literal('set'), atMs: z.number().int().min(0).max(TEST_CLOCK_MAX_MS) }),
  z.strictObject({ op: z.literal('clock'), action: z.literal('advance'), byMs: z.number().int().min(0).max(MAX_ADVANCE_MS) }),
  z.strictObject({ op: z.literal('clock'), action: z.literal('clear') }),
])

export const clockOp = defineFakesOp({
  name: 'clock',
  schema: ClockSchema,
  async run(op, env) {
    const realMs = Date.now()
    const current = await readTestClock(env.DB, realMs)
    let now = current?.atMs
    if (op.action === 'set') now = (await setTestClock(env.DB, op.atMs, realMs)).atMs
    else if (op.action === 'advance') {
      const to = (current?.atMs ?? realMs) + op.byMs
      if (to > TEST_CLOCK_MAX_MS) return { status: 400, body: { error: { code: 'invalid', detail: 'byMs' } } }
      now = (await setTestClock(env.DB, to, realMs)).atMs
    } else if (op.action === 'clear') {
      await clearTestClock(env.DB)
      now = undefined
    }
    return ok({ nowMs: now ?? realMs, frozen: now !== undefined, realMs })
  },
  async reset(env) {
    await clearTestClock(env.DB)
  },
})

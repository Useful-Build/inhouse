// The Langfuse delete job across many days. Whatever the turns' times (ties, the exact cutoff), the call size and which
// days Langfuse refuses: no run ever sends the id of a turn that started within the last
// 90 days or before the first run's floor, and every turn between the floor and 90 days back is sent once the days with
// accepted deletes have caught up.
import { fc } from '@fast-check/vitest'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { runs } from '../../shared/testing/prop-runs.ts'
import { cursorOf, cutoffMs, deleteExpiredTraces } from './retention.ts'
import { traceIdOf } from './langfuse.ts'
import type { Cursor } from './retention.ts'

const DAY = 86_400_000
const START = Date.UTC(2027, 0, 1)
const DAYS = 12
const db = env.DB

// Times on both sides of every run's cutoff, a few exactly on one, some sharing a millisecond.
const turnAt = fc.oneof(
  fc.integer({ min: START - 120 * DAY, max: START + DAYS * DAY }),
  fc.integer({ min: 0, max: DAYS - 1 }).map(d => cutoffMs(START + d * DAY)),
  fc.constant(START - 95 * DAY),
)
const scenario = fc.record({
  turns: fc.uniqueArray(fc.record({ id: fc.stringMatching(/^t_[a-z0-9]{1,6}$/), at: turnAt }), { selector: t => t.id, maxLength: 40 }),
  limit: fc.integer({ min: 1, max: 6 }),
  // Per day: does Langfuse accept the delete?
  accepted: fc.array(fc.boolean(), { minLength: DAYS, maxLength: DAYS }),
})

describe('Langfuse retention across days', () => {
  it('never sends a turn newer than 90 days, and sends every older one eventually', async () => {
    await fc.assert(fc.asyncProperty(scenario, async ({ turns, limit, accepted }) => {
      await db.prepare('DELETE FROM usage_turns').run()
      await db.prepare("INSERT OR IGNORE INTO usage_months (month, cap_micro) VALUES ('2027-01', 0)").run()
      if (turns.length) {
        await db.batch(turns.map(t => db.prepare(`INSERT INTO usage_turns (turn_id, run_id, chat_id, member_id, model, month, reserved_micro, created_at_ms)
          VALUES (?, 'r', 'c', 'm', 'claude-sonnet-5-5', '2027-01', 0, ?)`).bind(t.id, t.at)))
      }
      const atOf = new Map(await Promise.all(turns.map(async t => [await traceIdOf(t.id), t.at] as const)))
      const sentOk = new Set<string>()
      const floor = cutoffMs(START)
      // The cursor travels as the task's payload does: JSON in and out.
      let payload: unknown = null
      const day = async (nowMs: number, ok: boolean) => {
        const fetch = async (_url: string, init: RequestInit) => {
          const ids = (JSON.parse(String(init.body)) as { traceIds: string[] }).traceIds
          expect(ids.length).toBeLessThanOrEqual(limit)
          for (const id of ids) {
            const at = atOf.get(id)
            expect(at, id).toBeDefined()
            expect(at!, id).toBeLessThan(cutoffMs(nowMs))
            expect(at!, id).toBeGreaterThanOrEqual(floor)
            if (ok) sentOk.add(id)
          }
          return new Response(null, { status: ok ? 200 : 429 })
        }
        const out = await deleteExpiredTraces({ key: 'k', nowMs, db, after: cursorOf(payload), fetch, limit })
        if (out.kind === 'done' && out.next !== null) payload = JSON.parse(JSON.stringify(out.next)) as Cursor
      }
      for (let d = 0; d < DAYS; d++) await day(START + d * DAY, accepted[d])
      // Catch up after the last day: enough accepted runs to cover every turn at `limit` a run.
      const end = START + DAYS * DAY
      for (let i = 0; i <= Math.ceil(turns.length / limit); i++) await day(end, true)
      const due = [...atOf].filter(([, at]) => at >= floor && at < cutoffMs(end)).map(([id]) => id)
      expect(due.filter(id => !sentOk.has(id))).toEqual([])
    }), { numRuns: runs('default') })
  })
})

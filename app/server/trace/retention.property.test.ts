// The one thing the Langfuse delete job must never do: delete a trace that started within the last 90 days. Whatever
// Langfuse answers (its own `toStartTime` filter ignored, rows out of order, duplicates, odd time strings), every id
// the run sends to the delete call has a start strictly before the cutoff, and no call ever carries more than the cap.
import { fc } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { runs } from '../../shared/testing/prop-runs.ts'
import { MAX_DELETE_IDS, MAX_PAGES, cutoffMs, deleteExpiredTraces } from './retention.ts'

const DAY = 86_400_000
const NOW_MIN = Date.UTC(2026, 0, 1)
const NOW_MAX = Date.UTC(2030, 0, 1)

const startTime = fc.oneof(
  // Times on both sides of any cutoff in range, including exactly on it (filled in per run below).
  fc.integer({ min: NOW_MIN - 200 * DAY, max: NOW_MAX }).map(ms => new Date(ms).toISOString()),
  fc.constantFrom('', 'not a date', '2026-13-45T99:00:00Z'),
)
const row = fc.record({ traceId: fc.string({ minLength: 0, maxLength: 6 }), startTime, onCutoff: fc.boolean() })
const pages = fc.array(fc.array(row, { maxLength: 30 }), { minLength: 1, maxLength: MAX_PAGES + 2 })

describe('Langfuse retention: never newer than 90 days', () => {
  it('deletes only traces that started before the cutoff', async () => {
    await fc.assert(fc.asyncProperty(fc.integer({ min: NOW_MIN, max: NOW_MAX }), pages, async (nowMs, ps) => {
      const cutoff = cutoffMs(nowMs)
      const starts = new Map<string, number[]>()
      const answers = ps.map((p, i) => {
        const data = p.map(r => ({ traceId: r.traceId, startTime: r.onCutoff ? new Date(cutoff).toISOString() : r.startTime }))
        for (const d of data) starts.set(d.traceId, [...(starts.get(d.traceId) ?? []), Date.parse(d.startTime)])
        return { data, meta: i < ps.length - 1 ? { cursor: `c${i}` } : {} }
      })
      let listed = 0
      const deletes: string[][] = []
      const fetch = async (_url: string, init: RequestInit) => {
        if (init.method === 'DELETE') {
          deletes.push((JSON.parse(String(init.body)) as { traceIds: string[] }).traceIds)
          return new Response('{"message":"ok"}')
        }
        return new Response(JSON.stringify(answers[listed++]))
      }
      await deleteExpiredTraces({ key: 'k', nowMs, fetch })
      expect(listed).toBeLessThanOrEqual(MAX_PAGES)
      expect(deletes.length).toBeLessThanOrEqual(1)
      for (const ids of deletes) {
        expect(ids.length).toBeLessThanOrEqual(MAX_DELETE_IDS)
        expect(new Set(ids).size).toBe(ids.length)
        // An id is sent only when a row Langfuse answered for it started before the cutoff (a trace has one root).
        for (const id of ids) expect(starts.get(id)?.some(s => Number.isFinite(s) && s < cutoff), id).toBe(true)
      }
    }), { numRuns: runs('default') })
  })
})

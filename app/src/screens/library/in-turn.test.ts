// The gallery's queue for costly previews. Ways it could break, written down first: more than the limit run at once (a
// page of PDFs downloads together); a job that ends, or fails, doesn't hand its place on, so the rest wait for ever; a
// card that left before its turn still runs its job; a job that never settles (a read that hangs) keeps its place.
import { fc, test as prop } from '@fast-check/vitest'
import { describe, expect, test, vi } from 'vitest'
import { turns } from './in-turn'

const DEADLINE_MS = 30_000

/** A job that runs until `end` is called, failing when asked. */
function held(log: { now: number; most: number }) {
  let end!: (fail: boolean) => void
  const done = new Promise<boolean>(r => { end = r })
  return {
    end,
    job: async () => {
      log.now++
      log.most = Math.max(log.most, log.now)
      try { if (await done) throw new Error('failed') } finally { log.now-- }
    },
  }
}

describe('the gallery\'s preview queue', () => {
  prop.prop([fc.integer({ min: 1, max: 3 }), fc.array(fc.record({ fail: fc.boolean(), leave: fc.boolean() }), { maxLength: 12 })])(
    'never runs more than the limit, hands each place on when a job ends or fails, and skips a job whose card left',
    async (atOnce, plan) => {
      const inTurn = turns(atOnce, DEADLINE_MS)
      const log = { now: 0, most: 0 }
      const jobs = plan.map(p => ({ ...p, ...held(log), ctl: new AbortController(), ran: false }))
      const settled = jobs.map(j => inTurn(() => { j.ran = true; return j.job() }, j.ctl.signal).then(() => 'ok', () => 'no'))
      // The cards that leave do so before any job ends: those still waiting must never start.
      const waitingAtLeave = jobs.map((_, i) => i >= atOnce)
      for (const j of jobs) if (j.leave) j.ctl.abort()
      for (const j of jobs) { await Promise.resolve(); j.end(j.fail) }
      await Promise.all(settled)
      expect(log.most).toBeLessThanOrEqual(atOnce)
      jobs.forEach((j, i) => { if (j.leave && waitingAtLeave[i]) expect(j.ran, `job ${i} left while waiting`).toBe(false) })
      expect(jobs.filter(j => !j.ran).every(j => j.leave)).toBe(true)
    })

  test('a job asked for after its card left never runs', async () => {
    const ctl = new AbortController()
    ctl.abort(new Error('gone'))
    let ran = false
    await expect(turns(2, DEADLINE_MS)(async () => { ran = true }, ctl.signal)).rejects.toThrow('gone')
    expect(ran).toBe(false)
  })

  test('two jobs that never settle give their places back at the deadline, and the next job runs', async () => {
    vi.useFakeTimers()
    try {
      const inTurn = turns(2, DEADLINE_MS)
      const never = () => new Promise<never>(() => {})
      // Each stalled job's failure is read as it happens, so it is never an unhandled rejection.
      const stalled = [inTurn(never, new AbortController().signal), inTurn(never, new AbortController().signal)]
        .map(job => job.then(() => 'drawn', (e: unknown) => (e as Error).message))
      let ran = false
      const next = inTurn(async () => { ran = true; return 'drawn' }, new AbortController().signal)
      await vi.advanceTimersByTimeAsync(DEADLINE_MS - 1)
      expect(ran).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      expect(await Promise.all(stalled)).toEqual(["A preview didn't finish in 30 s.", "A preview didn't finish in 30 s."])
      await expect(next).resolves.toBe('drawn')
      expect(ran).toBe(true)
    } finally { vi.useRealTimers() }
  })
})

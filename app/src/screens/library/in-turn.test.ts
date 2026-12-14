// The gallery's queue for costly previews. Ways it could break, written down first: more than the limit run at once (a
// page of PDFs downloads together); a job that ends, or fails, doesn't hand its place on, so the rest wait for ever; a
// card that left before its turn still runs its job.
import { fc, test as prop } from '@fast-check/vitest'
import { describe, expect, test } from 'vitest'
import { turns } from './in-turn'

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
      const inTurn = turns(atOnce)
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
    await expect(turns(2)(async () => { ran = true }, ctl.signal)).rejects.toThrow('gone')
    expect(ran).toBe(false)
  })
})

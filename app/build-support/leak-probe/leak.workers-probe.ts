// The Workers-pool twin of leak.probe.ts for build-support/unhandled-errors.test.ts (CH-25, round 1 Sonnet M3): work the
// first test leaves behind throws while the file still runs, in the `server` project (workerd). Collected only when
// INHOUSE_LEAK_PROBE=1 (vitest.config.ts), never in the suite itself.
import { expect, it } from 'vitest'

it('leaves a timer behind that throws', () => {
  setTimeout(() => { throw new Error('planted leak') }, 5)
  expect(true).toBe(true)
})

it('is still running when it throws', async () => {
  await new Promise(r => setTimeout(r, 50))
})

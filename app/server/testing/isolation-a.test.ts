// One of two files that write the same row names (server/testing/isolation-probe.ts); its twin is isolation-b.test.ts.
import { it } from 'vitest'
import { probeIsolation } from './isolation-probe.ts'

it('finds none of isolation-b.test.ts\'s rows, whichever file ran first, then writes its own', async () => {
  await probeIsolation('isolation-a')
})

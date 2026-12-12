// The `node` project's setup file (vitest.config.ts): before a test file ends, await every demo engine load a MockAgent
// started in the background and nothing awaited. Importing the agent anywhere in a file's graph (a store, a screen)
// makes one, so a per-file warm-up misses most of them; this covers every file and costs nothing where none started.
// Keyed by the symbol, not an import: importing the mock here would load it into every test file.
import { afterAll } from 'vitest'

afterAll(async () => {
  const loads = (globalThis as Record<symbol, Set<Promise<unknown>> | undefined>)[Symbol.for('inhouse.mock.backgroundLoads')]
  if (loads) await Promise.allSettled([...loads])
})

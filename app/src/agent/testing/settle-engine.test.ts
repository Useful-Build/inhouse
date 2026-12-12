// The registry settle-engine.ts awaits: a MockAgent's background engine load is in it from the constructor on, and
// leaves it once settled. Both sides name it by the same symbol key, so this pins that they still agree.
import { expect, test } from 'vitest'
import { MockAgent } from '../mock'

const loads = () => (globalThis as Record<symbol, Set<Promise<unknown>> | undefined>)[Symbol.for('inhouse.mock.backgroundLoads')]

test('a new MockAgent registers its engine load where the setup file awaits it, and the load leaves once settled', async () => {
  new MockAgent()
  const pending = [...(loads() ?? [])]
  expect(pending.length).toBeGreaterThan(0)
  await Promise.allSettled(pending)
  for (const p of pending) expect(loads()!.has(p)).toBe(false)
})

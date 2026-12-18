import { expect } from 'vitest'
// An eval grader's timing helper, which went past its budget once under the full parallel suite.
export const fast = (fn: () => unknown, ms = 2_000) => {
  const t0 = performance.now()
  fn()
  expect(performance.now() - t0).toBeLessThan(ms)
}

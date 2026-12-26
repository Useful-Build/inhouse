// The `pool-retry` due task: expires turns queued 60 s and hands queued turns back to the BrandAgent while a
// slot is free; reschedules itself while the queue isn't empty. Idempotent by task id: a pass with nothing to do
// changes nothing.
import type { TaskHandler } from '../brand-agent/scheduler.ts'

export const poolRetry: TaskHandler = async (task, ctx) => {
  await ctx.ports.pool.retryQueue(task)
  return { done: true }
}

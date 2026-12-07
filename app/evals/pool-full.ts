// A turn the eval runner pool had no container for (the product cancels it `pool_full` after 60 s in its placement queue) never
// started, so it says nothing about the model: the harness retries it once and, if it hits again, counts it as not run.
import type { ChatResult } from './types.ts'

/** The end cause the product target names it (targets/product.ts `endCause`). */
export const POOL_FULL_FAILURE = 'cancel:pool_full'

/** Wait before the retry: the placement queue already waited 60 s, so the pool needs time to drain, not a hot loop. */
export const POOL_FULL_RETRY_MS = 30_000

export const isPoolFull = (r: Pick<ChatResult, 'runOk' | 'failure'> | null | undefined): boolean => r != null && !r.runOk && r.failure === POOL_FULL_FAILURE

export const sleep = (ms: number): Promise<void> => (ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve())

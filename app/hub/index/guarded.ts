// The hub gateways' one guard: a throw is `internal` to the caller and one log line, never its text.
import { flushTestLogs } from '../signin/signin'
import { safeError } from '../../server/safe-error'
import type { CallerScope, HubResult } from './contract'
import { err } from './errors'
import { log } from './log'
import { CallerScopeSchema } from './schemas'

export const scopeFields = (scope: CallerScope) =>
  scope.kind === 'run' ? { runId: scope.runId, requestId: scope.requestId } : { requestId: scope.requestId }

/** `fn`'s answer; a throw is `internal`, logged by name under the caller's request id when its scope parses. */
export async function guarded<T>(env: Env, fn: () => Promise<HubResult<T>>, scope?: unknown): Promise<HubResult<T>> {
  try {
    return await fn()
  } catch (e) {
    const parsed = CallerScopeSchema.safeParse(scope)
    log('hub_internal', { code: 'internal', outcome: safeError(e), ...(parsed.success ? scopeFields(parsed.data) : {}) })
    return err('internal')
  } finally {
    await flushTestLogs(env)
  }
}

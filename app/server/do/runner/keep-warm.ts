// App open's half of keeping the first runner warm (the alarm and the start are runner.ts's). Called from `GET /api/me`
// and never awaited by it: a slow or failed warm costs the page nothing, and a failure is logged by name only.
import { homeObject } from '../../../shared/home-region.ts'
import { safeError } from '../../safe-error.ts'
import { runnerKeepWarm } from '../../speed-switches.ts'
import { KEEP_WARM_RUNNER } from './runner.ts'

export interface WarmContext {
  env: Pick<Env, 'RUNNER' | 'RUNNER_KEEP_WARM'>
  ctx: Pick<ExecutionContext, 'waitUntil'>
}

/** Asks the first runner to be up, except on `off`. A setting that isn't a known mode is logged here, never a 500 for the page. */
export function warmOnOpen({ env, ctx }: WarmContext): void {
  ctx.waitUntil(
    (async () => {
      if (runnerKeepWarm(env.RUNNER_KEEP_WARM) === 'off') return
      await homeObject(env.RUNNER, KEEP_WARM_RUNNER).keepWarm()
    })().catch((err: unknown) => console.error({ event: 'keep_warm_on_open_failed', error: safeError(err) })),
  )
}

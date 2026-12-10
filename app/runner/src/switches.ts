// The speed switches the runner reads (`RUNNER_SWITCH_ENV`, shared/protocol): the Worker sets each on every container
// start, `1` on and `0` off. Unset is on, every switch's default (a container started without them: a test, a local
// run). Any other value is a config error, never a quiet default.
import { RUNNER_SWITCH_ENV } from '../../shared/protocol/index.ts'

export function runnerSwitch(env: NodeJS.ProcessEnv, name: keyof typeof RUNNER_SWITCH_ENV): boolean {
  const value = env[RUNNER_SWITCH_ENV[name]]
  if (value === undefined || value === '1') return true
  if (value === '0') return false
  throw new Error(`${RUNNER_SWITCH_ENV[name]} must be 1 or 0`)
}

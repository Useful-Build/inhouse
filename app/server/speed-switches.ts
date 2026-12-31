// The speed milestone's switches, all in one place so one package can be turned off with a one-line change while the
// rest ships. Every switch is on by default. Packages read a switch here and never define one of their own.
//
// Some switches act inside the container: the runner reads them from its environment, under the names in
// `RUNNER_SWITCH_ENV` (shared/protocol, because the runner's image carries none of `server/`). The Runner object sets
// them on every container start (`runnerSwitchEnv`), so the container always runs with the Worker's switches.
import { RUNNER_SWITCH_ENV } from '../shared/protocol/index.ts'

export type SpeedSwitch =
  | 'STREAM_LIVE'
  | 'START_PARALLEL'
  | 'ADMIT_ONE_CALL'
  | 'AUDIT_BACKGROUND'
  | 'HUB_TURN_CACHE'
  | 'SESSION_KEEP'
  | 'SESSION_PRESTART'
  | 'STORE_DELTA_CHECK'

export const SPEED_SWITCHES: Readonly<Record<SpeedSwitch, boolean>> = {
  /** Live words and the real status line, sent before the stored parts. */
  STREAM_LIVE: true,
  /** The start chain's independent steps run side by side. */
  START_PARALLEL: true,
  /** One check before each model call instead of several. */
  ADMIT_ONE_CALL: true,
  /** A tool call's audit entry is written without the call waiting for it. */
  AUDIT_BACKGROUND: true,
  /** The tool hub's lists are kept for the turn. */
  HUB_TURN_CACHE: true,
  /** The session process is kept alive between messages. */
  SESSION_KEEP: true,
  /** The next session process is started ahead of the message. */
  SESSION_PRESTART: true,
  /** A turn's checkpoint reads only the stored parts the turn wrote, and a load reads its parts side by side. */
  STORE_DELTA_CHECK: true,
}

/** The container's environment for the switches the runner reads: `1` on, `0` off. */
export function runnerSwitchEnv(switches: Readonly<Record<SpeedSwitch, boolean>> = SPEED_SWITCHES): Record<string, string> {
  return Object.fromEntries(
    (Object.keys(RUNNER_SWITCH_ENV) as (keyof typeof RUNNER_SWITCH_ENV)[]).map(k => [RUNNER_SWITCH_ENV[k], switches[k] ? '1' : '0']),
  )
}

/** The Worker setting (a var) that keeps a brand's container warm, and its values. */
export const RUNNER_KEEP_WARM_VAR = 'RUNNER_KEEP_WARM'
export const RUNNER_KEEP_WARM_MODES = ['always', 'on-open', 'off'] as const
export type RunnerKeepWarm = (typeof RUNNER_KEEP_WARM_MODES)[number]
export const RUNNER_KEEP_WARM_DEFAULT: RunnerKeepWarm = 'always'

/** The setting's value: unset is the default; anything but a known mode is a config error, never a quiet default. */
export function runnerKeepWarm(value: string | undefined): RunnerKeepWarm {
  if (value === undefined || value === '') return RUNNER_KEEP_WARM_DEFAULT
  if ((RUNNER_KEEP_WARM_MODES as readonly string[]).includes(value)) return value as RunnerKeepWarm
  throw new Error(`${RUNNER_KEEP_WARM_VAR} must be one of ${RUNNER_KEEP_WARM_MODES.join(', ')}`)
}

/**
 * The tool hub marks each connected app's main search tools as loaded up front (server/egress/hub-preload.ts), so a tool
 * turn skips the model call that tool search costs. On: the fleet's eval run on main and the house check judge it against
 * the committed baselines (first words on a tool turn, model calls per tool turn, tokens per turn, tool choice); turning it
 * off again is this one-line change. Reads only: the `apps` server lists nothing else, and no permission, approval or
 * egress check reads it.
 */
export const HUB_PRELOAD_READS: boolean = true

/**
 * Which builds send a new chat's list of connected tools in the top-level `system`, where the prompt cache shares it
 * between chats (server/egress/tool-list.ts): `off` none, `eval` the eval deployment only, `on` every build. Read once
 * per chat session, as it starts, and kept with it (`chat_state.tool_list_session`): a change here reaches new chats
 * only, and a chat under way keeps the form it started with, since the API refuses a request whose earlier part changed.
 * `off`, so the paid evals grade the form brands are sent; `eval` is for the runs that decide on `on`.
 * `on` needs those paid evals first, and a live release that already has this code, so a rollback still knows the form.
 */
export type ToolListCache = 'off' | 'eval' | 'on'
export const TOOL_LIST_CACHE: ToolListCache = 'off'
export const toolListCacheOn = (evalBuild: boolean, mode: ToolListCache = TOOL_LIST_CACHE): boolean => mode === 'on' || (mode === 'eval' && evalBuild)

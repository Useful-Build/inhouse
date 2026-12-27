// The speed milestone's timing on the Worker-runner wire (`SPEED_VERSION` in index.ts, which gates every use): the
// container's marks and tool times on a run's terminal event, and the entrypoint's own marks on `GET /boot`. Numbers and
// tool_use ids only, never content.
import { z } from 'zod'

const TimingMs = z.int().nonnegative()
const Count = z.int().nonnegative()
/**
 * The container's marks (`SPEED_VERSION`), each the milliseconds from the moment the root runner took the run's
 * `POST /runs` to the moment the run reached it; a mark the run never reached is absent. The root's own: `spare_wait`
 * (the run waited for the chat's spare still being set up, `SESSION_PRESTART`, until here; absent when it didn't), `user` (the
 * session user allocated, the run admitted), `skills_write` (the brand's skills written), `spawn` (the session process
 * up and listening). The session's: `restore` (the chat's files brought in), `sdk_init` (the CLI's handshake answered,
 * or its init message when the run has no tool servers),
 * `mcp_ready` (the tool servers connected, the prompt goes in), `first_request` (`mcp_ready` plus the SDK's
 * `time_to_request_ms`), `first_delta` (the first streamed delta of the main agent), `first_text` (its first whole text
 * block), `result` (the SDK's result), `save` (the files saved and the store's checkpoint taken), `end` (the terminal
 * event sent).
 */
export const ContainerMarks = z.strictObject({
  spare_wait: TimingMs.optional(),
  user: TimingMs.optional(),
  skills_write: TimingMs.optional(),
  spawn: TimingMs.optional(),
  restore: TimingMs.optional(),
  sdk_init: TimingMs.optional(),
  mcp_ready: TimingMs.optional(),
  first_request: TimingMs.optional(),
  first_delta: TimingMs.optional(),
  first_text: TimingMs.optional(),
  result: TimingMs.optional(),
  save: TimingMs.optional(),
  end: TimingMs.optional(),
})
export type ContainerMarks = z.infer<typeof ContainerMarks>
/** The most tool calls one run's timing names; past it the rest go untimed. */
export const TIMING_TOOLS_MAX = 100
/**
 * What the session's last line to the root was (`SessionExit.last_kind`): 0 none, 1 `ready`, 2 `query_started`, 3 a live
 * frame, 4 an event, 5 an audit entry, 6 `idle` (a kept process waiting for its next run), 7 a line the root could not read.
 */
export const SESSION_LINE_KINDS = ['none', 'ready', 'query_started', 'live', 'event', 'audit', 'idle', 'unreadable'] as const
/**
 * How a session process ended when it sent no terminal event (`SPEED_VERSION`), from the root's side: numbers only, never
 * what it wrote. `code` and `signal` (its number) as Node reported the exit; `exit_ms` and `channel_closed_ms` when the
 * process exited and when its channel to the root (fd 3) closed, `killed_ms` when the root first killed its group before
 * it exited (a channel that closes first is killed at once, so a session exiting on its own can read as signal 9 then),
 * `last_line_ms` when its last line came, each in ms since this run's `POST /runs` (null: it never happened); `lines` how
 * many lines it sent in this run (a kept process: since its run message) and `last_kind` what the last one was
 * (`SESSION_LINE_KINDS`); the byte counts of its stderr and stdout; and the container's memory (`/proc/meminfo`) at its end,
 * null where it can't be read.
 */
export const SessionExit = z.strictObject({
  code: z.int().nullable(),
  signal: Count.nullable(),
  exit_ms: TimingMs.nullable(),
  channel_closed_ms: TimingMs.nullable(),
  killed_ms: TimingMs.nullable(),
  last_line_ms: TimingMs.nullable(),
  lines: Count,
  last_kind: z.int().min(0).max(SESSION_LINE_KINDS.length - 1),
  stderr_bytes: Count,
  stdout_bytes: Count,
  mem_available_bytes: Count.nullable(),
  mem_total_bytes: Count.nullable(),
})
export type SessionExit = z.infer<typeof SessionExit>
/** The run's MCP servers (runner/src/session/mcp-servers.ts) and the statuses one can be left in when it isn't connected. */
export const MCP_SERVER_NAMES = ['inhouse', 'apps', 'actions'] as const
export const MCP_DOWN_STATUSES = ['failed', 'needs-auth', 'pending', 'disabled', 'missing'] as const
/**
 * The run's tools check gave up (`SPEED_VERSION`): `at` (ms since `POST /runs`) when it did, and each server still not
 * connected after its reconnect, with its status then. Fixed names and codes only; a status outside them reads `missing`.
 */
export const McpDown = z.strictObject({
  at: TimingMs,
  servers: z.array(z.strictObject({ server: z.enum(MCP_SERVER_NAMES), status: z.enum(MCP_DOWN_STATUSES) })).min(1).max(MCP_SERVER_NAMES.length),
})
export type McpDown = z.infer<typeof McpDown>
/** The SDK's result subtypes (`SDKResultMessage`); one outside them reads `other`. */
export const SDK_RESULT_KINDS = ['success', 'error_during_execution', 'error_max_turns', 'error_max_budget_usd', 'error_max_structured_output_retries', 'other'] as const
/** The SDK's API error kinds (`SDKAssistantMessageError`); one outside them reads `other`. */
export const SDK_ERROR_KINDS = [
  'authentication_failed', 'oauth_org_not_allowed', 'account_on_hold', 'verification_required', 'billing_error', 'rate_limit', 'overloaded',
  'invalid_request', 'model_not_found', 'server_error', 'unknown', 'max_output_tokens', 'cloud_credential_error', 'other',
] as const
/** Retries and API errors kept per run: far more than a turn that ends well has; past it they are counted only. */
export const SDK_END_MAX = 16
/**
 * The spend gate's own limits a query can end on, as the `error.details.error_code` of its answer: the task's input was
 * over what one call may carry, or the call waited too long for the turn's budget. An upstream's code never gets this far
 * (egress/http.ts drops it), so one of these always means our limit, not the model service.
 */
export const OWN_LIMITS = ['input_too_long', 'budget_wait'] as const
export type OwnLimit = (typeof OWN_LIMITS)[number]
const SdkError = z.strictObject({ at: TimingMs, status: Count.nullable(), error: z.enum(SDK_ERROR_KINDS) })
/**
 * How the SDK ended the run's query (`SPEED_VERSION`), fixed codes and numbers only: its result's kind, `is_error`, the
 * API status it ended on, `own_limit` when our own gate gave that status at one of its limits (only from a Worker that
 * says so, which also reads it), and its turn count (absent when no result came); each API retry it made (`api_retry`) and each
 * assistant message that carried an API error, with when (ms since `POST /runs`) and the HTTP status (null: none came).
 * `retries_n` and `errors_n` count every one, past the kept `SDK_END_MAX`.
 */
export const SdkEnd = z.strictObject({
  result: z.enum(SDK_RESULT_KINDS).optional(),
  is_error: z.boolean().optional(),
  api_status: Count.nullable().optional(),
  own_limit: z.enum(OWN_LIMITS).optional(),
  num_turns: Count.optional(),
  retries: z.array(SdkError).max(SDK_END_MAX),
  retries_n: Count,
  errors: z.array(SdkError).max(SDK_END_MAX),
  errors_n: Count,
})
export type SdkEnd = z.infer<typeof SdkEnd>
/** The session store's calls (runner/src/store/adapter.ts), and how a run's checkpoint ended. */
export const STORE_OPS = ['append', 'load', 'list'] as const
export const CHECKPOINT_ENDS = ['ok', 'failed', 'cut', 'skipped'] as const
const PerOp = z.strictObject({ append: Count, load: Count, list: Count })
/**
 * The run's session store calls (`SPEED_VERSION`), numbers and codes only: how many of each, the slowest of each (ms),
 * each one that failed with when, how long it took and its HTTP status (null: no answer came), the SDK's own
 * `mirror_error` messages (a batch it gave up on), and how the checkpoint ended (absent: the run never reached it).
 */
export const StoreCalls = z.strictObject({
  n: PerOp,
  slowest_ms: PerOp,
  failed: z.array(z.strictObject({ op: z.enum(STORE_OPS), at: TimingMs, ms: TimingMs, status: Count.nullable() })).max(SDK_END_MAX),
  failed_n: Count,
  mirror_errors: Count,
  checkpoint: z.enum(CHECKPOINT_ENDS).optional(),
})
export type StoreCalls = z.infer<typeof StoreCalls>
/** Why a chat's kept process was ended before a turn for its tool lists (`tools_removed`), so the turn started fresh. */
export const KEPT_FRESH_WHYS = ['tool_removed', 'tool_changed', 'list_unread', 'no_baseline'] as const
export type KeptFreshWhy = (typeof KEPT_FRESH_WHYS)[number]

/**
 * `GET /boot` (`SPEED_VERSION`, with the protocol header): how the container's own start went, from the image's
 * entrypoint on. `ca_wait_ms`: the entrypoint's wait for the intercept certificate and its trust-store update;
 * `node_start_ms`: from there until the root's code ran; `listen_ms`: from there until the API listened. Null when the
 * entrypoint didn't stamp its times (a run outside the image).
 */
export const BootMarks = z.strictObject({ ca_wait_ms: TimingMs.nullable(), node_start_ms: TimingMs.nullable(), listen_ms: TimingMs.nullable() })
export type BootMarks = z.infer<typeof BootMarks>
/**
 * A container's first run carries how the container came up (`boot`): the `GET /boot` marks, and `up_ms`, how long the
 * root had been running when the run came in (a run that came before the container was settled shows a small number).
 * Later runs on the container carry none.
 */
export const RunBoot = z.strictObject({ ...BootMarks.shape, up_ms: TimingMs })
export type RunBoot = z.infer<typeof RunBoot>

/**
 * What the chat's spare session process was when a first run came in and didn't take one (`spare_why`): `none` nothing
 * was held for the chat (no signal, or one the Worker skipped or refused), `setup_failed` the chat's spare was started
 * and its setup failed (or was still being set up and failed), `dead` its process had exited, `off` the runner's switch
 * was off, `another_launch` its launch wasn't this run's (`launch_differs` names the fields), `another_keep` it was
 * started for another keep, `not_first_run` the run was a resume. The root's word, on a run that took no spare.
 */
export const SPARE_WHYS = ['none', 'setup_failed', 'dead', 'off', 'another_launch', 'another_keep', 'not_first_run'] as const
export type SpareWhy = (typeof SPARE_WHYS)[number]

/** The shape of each name in `launch_differs`, as the runner picks them and the record takes them (a regex source). */
export const LAUNCH_FIELD_NAME = '[A-Za-z]{1,40}'

/**
 * One run's timing (`SPEED_VERSION`), on its terminal event: numbers and tool_use ids only, never content. `sdk` is the
 * SDK result's own timings. Each tool call: its tool_use id, `at` (ms since `POST /runs`, as the marks) when its call
 * came in the stream, `ms` until its result came (null: none by the end, a deferred or cut call), and `audit_ms` the
 * time its blocking audit entries waited for the root's ack. `spare`: the run took a spare session process (started ahead
 * with its CLI up, `SESSION_PRESTART`), so its `spawn` is when its run message went and `sdk_init` when the warm CLI took
 * it; absent on a run that started its own process or took a kept one. `reconnects`: how many tool servers the session
 * connected again (the reconnects that held) before the message went in, on a kept process's later turn (only those
 * whose list gained a tool or that weren't connected) or a spare's first turn (all of them); absent on a run whose CLI
 * connected them at its own start. `tools_removed`: why the chat's kept process was ended before this run (a tool server's
 * list lost or changed a tool since its last turn, couldn't be read, or had no baseline), so this run started a fresh
 * process whose model sees the list as it is (the root's word, `KEPT_FRESH_WHYS`).
 * `exit`: only on the end the root made for a session that sent none (`SessionExit`). `mcp_down`: only on a run whose
 * tools didn't connect (`McpDown`). `sdk_end`: how the SDK ended the query (`SdkEnd`), on a run that started one.
 * `store`: its session store calls (`StoreCalls`), once it made one.
 */
export const RunTiming = z.strictObject({
  marks: ContainerMarks,
  spare: z.literal(true).optional(),
  spare_why: z.enum(SPARE_WHYS).optional(),
  /**
   * Why no waiting process served the run, first or returning (absent on one that took one): the root's own word for how
   * the chat's last one ended, as its log line says it with `_` for spaces (`idle`, `displaced`, `memory`,
   * `another_launch`...), `not_kept` when the chat's last run here ended with none kept, `setup_failed` for a spare that
   * never came up, or `none`: this container knows of none for the chat. Only on a run whose start asked (`COLD_WHY_HEADER`).
   */
  cold_why: z.string().regex(/^[a-z_]{1,40}$/).optional(),
  /**
   * The names of the launch fields that differed, sorted, when the chat's process was refused for another launch: its
   * spare's against this run's (with `spare_why: another_launch`) or, with no `spare_why`, its kept process's.
   */
  launch_differs: z.string().regex(new RegExp(`^${LAUNCH_FIELD_NAME}(,${LAUNCH_FIELD_NAME}){0,15}$`)).optional(),
  boot: RunBoot.optional(),
  reconnects: z.int().nonnegative().max(16).optional(),
  tools_removed: z.enum(KEPT_FRESH_WHYS).optional(),
  sdk: z.strictObject({ ttft_ms: TimingMs.optional(), time_to_request_ms: TimingMs.optional(), duration_api_ms: TimingMs.optional() }),
  tools: z.array(z.strictObject({ id: z.string().min(1).max(256), at: TimingMs, ms: TimingMs.nullable(), audit_ms: TimingMs.optional() })).max(TIMING_TOOLS_MAX),
  exit: SessionExit.optional(),
  mcp_down: McpDown.optional(),
  sdk_end: SdkEnd.optional(),
  store: StoreCalls.optional(),
})
export type RunTiming = z.infer<typeof RunTiming>

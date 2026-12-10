// The speed milestone's timing on the Worker-runner wire (`SPEED_VERSION` in index.ts, which gates every use): the
// container's marks and tool times on a run's terminal event, and the entrypoint's own marks on `GET /boot`. Numbers and
// tool_use ids only, never content.
import { z } from 'zod'

const TimingMs = z.int().nonnegative()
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
 * One run's timing (`SPEED_VERSION`), on its terminal event: numbers and tool_use ids only, never content. `sdk` is the
 * SDK result's own timings. Each tool call: its tool_use id, `at` (ms since `POST /runs`, as the marks) when its call
 * came in the stream, `ms` until its result came (null: none by the end, a deferred or cut call), and `audit_ms` the
 * time its blocking audit entries waited for the root's ack. `spare`: the run took a spare session process (started ahead
 * with its CLI up, `SESSION_PRESTART`), so its `spawn` is when its run message went and `sdk_init` when the warm CLI took
 * it; absent on a run that started its own process or took a kept one.
 */
export const RunTiming = z.strictObject({
  marks: ContainerMarks,
  spare: z.literal(true).optional(),
  sdk: z.strictObject({ ttft_ms: TimingMs.optional(), time_to_request_ms: TimingMs.optional(), duration_api_ms: TimingMs.optional() }),
  tools: z.array(z.strictObject({ id: z.string().min(1).max(256), at: TimingMs, ms: TimingMs.nullable(), audit_ms: TimingMs.optional() })).max(TIMING_TOOLS_MAX),
})
export type RunTiming = z.infer<typeof RunTiming>

/**
 * `GET /boot` (`SPEED_VERSION`, with the protocol header): how the container's own start went, from the image's
 * entrypoint on. `ca_wait_ms`: the entrypoint's wait for the intercept certificate and its trust-store update;
 * `node_start_ms`: from there until the root's code ran; `listen_ms`: from there until the API listened. Null when the
 * entrypoint didn't stamp its times (a run outside the image).
 */
export const BootMarks = z.strictObject({ ca_wait_ms: TimingMs.nullable(), node_start_ms: TimingMs.nullable(), listen_ms: TimingMs.nullable() })
export type BootMarks = z.infer<typeof BootMarks>

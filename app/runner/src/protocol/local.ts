// The local channel between the root runner and a session process (runner-internal; not the Worker wire protocol).
// Two sockets carry NDJSON, one per direction: session -> root on the session process's fd 3, root -> session on its fd 4
// (src/session/channel.ts; src/protocol/ndjson.ts frames them); both ends parse every message through these schemas. A line that is unreadable, oversized or fails to parse ends that session
// with a `failed` event (reason `protocol`); it never crashes the root.
import { z } from 'zod'
import { AuditEntry, LIVE_TEXT_MAX_CHARS, LiveState, ResumeExpect, RunEventBody, RunStartFields, SdkEventUncapped, checkRunStart } from '../../../shared/protocol/index.ts'
import { SpareStart } from '../../../shared/protocol/spare.ts'

/**
 * What a session process gets for its run: the run start without the run token. Strict, so a `runToken` field is a
 * parse error on both ends, and the token can't ride along by accident.
 */
export const RunConfig = RunStartFields.omit({ runToken: true }).superRefine(checkRunStart)
export type RunConfig = z.infer<typeof RunConfig>

/**
 * A session's launch: its run config less the turn's own fields (src/session/keep.ts `TURN_FIELDS`). What a spare process
 * is started with (`SESSION_PRESTART`), before any turn: no message, no token. Every run config is one.
 */
export const Launch = SpareStart.omit({ keepSession: true, expect: true })
export type Launch = z.infer<typeof Launch>

/** The tool names a kept process's CLI holds per server (`tools` on its `idle`), as its `mcpServerStatus()` says. */
export const CliTools = z.partialRecord(z.enum(['inhouse', 'apps', 'actions']), z.array(z.string().min(1).max(200)).max(10_000))
export type CliTools = z.infer<typeof CliTools>

/** A kept run's tool servers' lists (`toolLists` on its run message): each server's tool names now, and whether it gained a tool since the kept process's last turn. */
export const ToolListsNow = z.partialRecord(
  z.enum(['inhouse', 'apps', 'actions']),
  z.strictObject({ names: z.array(z.string().min(1).max(200)).max(10_000), gained: z.boolean() }),
)
export type ToolListsNow = z.infer<typeof ToolListsNow>

/** Root -> session. */
export const RootMessage = z.discriminatedUnion('type', [
  /**
   * `previews`: the run's Worker takes a deck's PDF preview (`PREVIEWS_VERSION`), so the session makes one for each deck
   * it saves. Absent is false.
   */
  /**
   * `t0`: when the root took the run's `POST /runs` (`monotonicMs()`); the session's timing marks count from it. Absent
   * (a test's run message): from when the session got this message.
   */
  /**
   * `live`: the run streams (`SPEED_VERSION` and the `STREAM_LIVE` switch): the session sends its main agent's words and
   * state as `live` messages, and a new chat's title may follow the run's terminal event instead of holding it. Absent
   * is false.
   */
  /**
   * `keep`: the root may keep the process for the chat's next message (src/session/keep.ts): the session runs its query
   * as a kept one, and after a clean turn says `idle` and waits for the next `run` instead of ending. Absent is false.
   * Only the first `run` of a process sets it; a later `run` comes only after `idle`.
   */
  /**
   * `toolLists`: on a kept process's later run (src/server/kept-tools.ts), each tool server's names as the root
   * read them with this run's token, and whether it gained a tool since the CLI was last given its list: the session
   * connects that one again before the message goes in (a list that lost or changed a tool never comes here: the run
   * went fresh). On a spare's first run, when its servers connected under its prestart token: `gained` is any change
   * since then (`spareTurnLists`), each connected again.
   */
  z.strictObject({ type: z.literal('run'), config: RunConfig, previews: z.boolean().optional(), t0: z.number().nonnegative().optional(), live: z.boolean().optional(), keep: z.boolean().optional(), toolLists: ToolListsNow.optional() }),
  /**
   * A spare (`SESSION_PRESTART`): the session starts its CLI ahead (the SDK's `startup()`) on this launch and waits for
   * its first `run`, which comes only on the same launch; it sends nothing until then. `keep` is what the first run's
   * `keep` would say, decided here because the query's options depend on it. `expect`: a resumed spare, whose start-up
   * resumes the chat's session from this checkpoint (and whose first run is a resume on it). Only ever the first message.
   */
  z.strictObject({ type: z.literal('spare'), launch: Launch, keep: z.boolean().optional(), expect: ResumeExpect.optional() }),
  z.strictObject({ type: z.literal('interrupt') }),
  /**
   * The SIGTERM path: `interrupt()`, flush, then end the run with a `failed` event (reason `stopped`). `endWithinMs`
   * is the session's deadline for its end phase (the checkpoint first, then files if time allows), counted from when
   * the stop arrives; it is below the root's grace period, after which the root kills the session.
   */
  z.strictObject({ type: z.literal('stop'), endWithinMs: z.int().positive() }),
  /** The audit entry `id` is on the Worker's stream. */
  z.strictObject({ type: z.literal('audit_ack'), id: z.int().nonnegative() }),
  /** It isn't, and won't be (the run has ended, or the Worker has gone): the hook must not let the call run. */
  z.strictObject({ type: z.literal('audit_nack'), id: z.int().nonnegative(), error: z.string().max(500) }),
])
export type RootMessage = z.infer<typeof RootMessage>

/**
 * The event bodies a session may send. `started`, `heartbeat` and `released` are the root's own; `audit` comes only as
 * an `audit` message (acked). An `sdk` event's message isn't capped yet (the wire's cap would refuse a big one): the
 * root caps it.
 */
const ROOT_ONLY = new Set(['started', 'audit', 'heartbeat', 'released'])
export const SessionEventBody = z.union([
  SdkEventUncapped,
  RunEventBody.refine((e) => !ROOT_ONLY.has(e.type), { message: 'a session never sends started, audit, heartbeat or released as an event' }),
])

/** A live frame as the session makes it; the root adds `after` (its last stamped seq) as it reads it. */
export const SessionLiveFrame = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('text'), block: z.int().nonnegative(), offset: z.int().nonnegative(), text: z.string().min(1).max(LIVE_TEXT_MAX_CHARS) }),
  z.strictObject({ kind: z.literal('state'), state: LiveState }),
])
export type SessionLiveFrame = z.infer<typeof SessionLiveFrame>

/** Session -> root. */
export const SessionMessage = z.discriminatedUnion('type', [
  /** A live frame (only for a run whose `run` message said `live`): never an event, never stamped, never stored. */
  z.strictObject({ type: z.literal('live'), frame: SessionLiveFrame }),
  /** The session listens on the channel; the root sends `run` only after this. */
  z.strictObject({ type: z.literal('ready') }),
  /** The session is about to call `query()`: from here the run may change the transcript (`released.queryRan`). */
  z.strictObject({ type: z.literal('query_started') }),
  /**
   * After a kept run's terminal event (and its late title): the turn ended cleanly and the process waits for the next
   * `run`, sending nothing until then. Only from a process whose first `run` said `keep`. `tools`: its CLI's tool names
   * per server now (a server whose status lists none is left out), what the root checks the next turn's lists against.
   */
  z.strictObject({ type: z.literal('idle'), tools: CliTools.optional() }),
  z.strictObject({ type: z.literal('event'), event: z.unknown() }),
  /**
   * A blocking audit entry: the root writes it to the stream, then answers `audit_ack` or `audit_nack` with this id.
   * `expiresAt` (`monotonicMs()`, a clock both ends share) is when the session stops waiting, less a margin for the ack to
   * travel: an entry the root reads at or after it (it sat in the pipe while the root wasn't reading) is nacked and
   * never written, so the stream never says `allow` for a call that the hook refused on its timeout.
   */
  z.strictObject({ type: z.literal('audit'), id: z.int().nonnegative(), expiresAt: z.number().nonnegative(), entry: AuditEntry }),
])
export type SessionMessage = z.infer<typeof SessionMessage>

/**
 * Milliseconds on the host's monotonic clock: Node's `process.hrtime` (libuv's `uv_hrtime`) reads CLOCK_MONOTONIC on
 * Linux, one clock for every process on the host (clock_gettime(2)), and mach_absolute_time on macOS, likewise
 * system-wide. The root and its sessions share it, and unlike `Date.now()` it never steps (NTP, a clock set by hand), so
 * an audit entry's expiry means the same thing on both ends of the local channel.
 */
export const monotonicMs = (): number => Number(process.hrtime.bigint() / 1_000_000n)

export type SessionEvent = Exclude<RunEventBody, { type: 'started' | 'audit' | 'heartbeat' | 'released' }>
export type ParsedSessionMessage = { type: 'ready' } | { type: 'query_started' } | { type: 'idle'; tools?: CliTools } | { type: 'live'; frame: SessionLiveFrame } | { type: 'event'; event: SessionEvent } | { type: 'audit'; id: number; expiresAt: number; entry: AuditEntry }

/** Parses a message from a session, event body included. Returns the zod error's text on failure, never throws. */
export function parseSessionMessage(raw: unknown): { ok: true; message: ParsedSessionMessage } | { ok: false; error: string } {
  const outer = SessionMessage.safeParse(raw)
  if (!outer.success) return { ok: false, error: z.prettifyError(outer.error) }
  if (outer.data.type === 'ready') return { ok: true, message: { type: 'ready' } }
  if (outer.data.type === 'query_started') return { ok: true, message: { type: 'query_started' } }
  if (outer.data.type === 'idle') return { ok: true, message: { type: 'idle', ...(outer.data.tools === undefined ? {} : { tools: outer.data.tools }) } }
  if (outer.data.type === 'live') return { ok: true, message: { type: 'live', frame: outer.data.frame } }
  if (outer.data.type === 'audit') return { ok: true, message: { type: 'audit', id: outer.data.id, expiresAt: outer.data.expiresAt, entry: outer.data.entry } }
  const body = SessionEventBody.safeParse(outer.data.event)
  if (!body.success) return { ok: false, error: z.prettifyError(body.error) }
  return { ok: true, message: { type: 'event', event: body.data as SessionEvent } }
}

/** At most this many `tool_result`s are named in a stub, each id at most `STUB_ID_MAX` characters. */
const STUB_RESULTS_MAX = 64
const STUB_ID_MAX = 128

/**
 * A `user` message's `tool_result` ids and error flags, so a stub still tells the Worker which calls failed (the trace
 * pairs each step's outcome by id). Empty for any other message.
 */
function stubToolResults(message: Record<string, unknown>): { id: string; isError: boolean }[] {
  const inner = message.message
  if (message.type !== 'user' || typeof inner !== 'object' || inner === null) return []
  const content = (inner as { content?: unknown }).content
  if (!Array.isArray(content)) return []
  const out: { id: string; isError: boolean }[] = []
  for (const b of content) {
    if (out.length >= STUB_RESULTS_MAX) break
    if (typeof b !== 'object' || b === null) continue
    const block = b as { type?: unknown; tool_use_id?: unknown; is_error?: unknown }
    if (block.type !== 'tool_result' || typeof block.tool_use_id !== 'string' || block.tool_use_id === '' || block.tool_use_id.length > STUB_ID_MAX) continue
    out.push({ id: block.tool_use_id, isError: block.is_error === true })
  }
  return out
}

/**
 * Caps an SDK message for an `sdk` event. A message over `maxBytes` (as JSON) becomes a stub with its `type`, `subtype`
 * and size, and for a `user` message its `tool_result`s' ids and error flags (`toolResults`) when they fit. The root
 * applies this to every `sdk` event, whatever the session sent. Never throws: a message JSON can't encode (a BigInt, a
 * cycle, or nesting past the stack) gives null, and the caller ends the session.
 */
export function capSdkMessage(message: Record<string, unknown>, maxBytes: number): { message: Record<string, unknown>; truncated: boolean } | null {
  let text: string
  try {
    text = JSON.stringify(message)
  } catch {
    return null
  }
  const bytes = Buffer.byteLength(text)
  if (bytes <= maxBytes) return { message, truncated: false }
  const stub: Record<string, unknown> = { bytes }
  if (typeof message.type === 'string') stub.type = message.type.slice(0, 64)
  if (typeof message.subtype === 'string') stub.subtype = message.subtype.slice(0, 64)
  const results = stubToolResults(message)
  if (results.length > 0 && Buffer.byteLength(JSON.stringify({ ...stub, toolResults: results })) <= maxBytes) stub.toolResults = results
  return { message: stub, truncated: true }
}

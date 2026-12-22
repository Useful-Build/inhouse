// The session's half of a run's timing (`RunTiming`, shared/protocol): its marks, its tool calls and the SDK's own numbers,
// read from what the run loop already sees. Every method is synchronous and only stores numbers, so timing never adds
// a wait to the run. The root adds its own marks and decides whether the Worker gets the record at all (session-host.ts).
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import { MCP_DOWN_STATUSES, MCP_SERVER_NAMES, OWN_LIMITS, SDK_END_MAX, SDK_ERROR_KINDS, SDK_RESULT_KINDS, TIMING_TOOLS_MAX, type ContainerMarks, type McpDown, type RunTiming, type SdkEnd, type StoreCalls } from '../../../shared/protocol/index.ts'
import { monotonicMs } from '../protocol/local.ts'

/** The marks the session sets itself; `spare_wait`, `user`, `skills_write` and `spawn` are the root's. */
export type SessionMark = Exclude<keyof ContainerMarks, 'spare_wait' | 'user' | 'skills_write' | 'spawn' | 'first_request' | 'end'>

/** Audit waits kept for calls whose tool_use the stream hasn't shown yet (the hook can run before it): a bound, not a goal. */
const AUDITS_MAX = TIMING_TOOLS_MAX * 4

const ms = (v: unknown): number | undefined => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : undefined)

const kindOf = <K extends string>(kinds: readonly K[], v: unknown): K => kinds.find((k) => k === v) ?? ('other' as K)
const status = (v: unknown): number | null => ms(v) ?? null

type Block = { type?: unknown; id?: unknown; tool_use_id?: unknown; delta?: { type?: unknown } }

export class SessionTiming {
  readonly #t0: number
  readonly #now: () => number
  #marks: Partial<Record<SessionMark, number>> = {}
  #tools = new Map<string, { at: number; end: number | null }>()
  #audits = new Map<string, number>()
  #sdk: RunTiming['sdk'] = {}
  #mcpDown: McpDown | undefined
  #sdkEnd: SdkEnd | undefined
  #store: StoreCalls | undefined
  #reconnects: number | undefined

  /** `t0`: the root's `monotonicMs()` when it took the run's `POST /runs`. */
  constructor(t0: number, now: () => number = monotonicMs) {
    this.#t0 = t0
    this.#now = now
  }

  #since(): number {
    return Math.max(0, Math.round(this.#now() - this.#t0))
  }

  /** The first time the run reaches `name`; a later call keeps the first. */
  mark(name: SessionMark): void {
    this.#marks[name] ??= this.#since()
  }

  /** One SDK message, as the run loop gets it (stream events included). */
  see(m: SDKMessage): void {
    const main = (m as { parent_tool_use_id?: unknown }).parent_tool_use_id === null
    if (m.type === 'system' && (m as { subtype?: unknown }).subtype === 'init') return this.mark('sdk_init')
    if (m.type === 'system' && (m as { subtype?: unknown }).subtype === 'api_retry') {
      const r = m as { error_status?: unknown; error?: unknown }
      return this.#apiError('retries', r.error_status, r.error)
    }
    if (m.type === 'system' && (m as { subtype?: unknown }).subtype === 'mirror_error') {
      this.#storeOf().mirror_errors++
      return
    }
    if (m.type === 'assistant' && (m as { error?: unknown }).error !== undefined) this.#apiError('errors', null, (m as { error?: unknown }).error)
    if (m.type === 'stream_event') {
      // Text only: the first words a person could see, not a thinking or tool-input delta.
      const event = (m as { event?: Block }).event
      if (main && event?.type === 'content_block_delta' && event.delta?.type === 'text_delta') this.mark('first_delta')
      return
    }
    if (m.type === 'result') {
      this.mark('result')
      const r = m as { ttft_ms?: unknown; time_to_request_ms?: unknown; duration_api_ms?: unknown }
      this.#sdk = { ttft_ms: ms(r.ttft_ms), time_to_request_ms: ms(r.time_to_request_ms), duration_api_ms: ms(r.duration_api_ms) }
      const e = m as { subtype?: unknown; is_error?: unknown; api_error_status?: unknown; api_error_code?: unknown; num_turns?: unknown }
      const end = this.#end()
      end.result = kindOf(SDK_RESULT_KINDS, e.subtype)
      if (typeof e.is_error === 'boolean') end.is_error = e.is_error
      if (e.api_error_status !== undefined) end.api_status = status(e.api_error_status)
      // The CLI copies an API error's own code onto the result: any but our gate's limits is dropped.
      const ownLimit = OWN_LIMITS.find((l) => l === e.api_error_code)
      if (ownLimit !== undefined) end.own_limit = ownLimit
      if (ms(e.num_turns) !== undefined) end.num_turns = ms(e.num_turns)
      return
    }
    const content = (m as { message?: { content?: unknown } }).message?.content
    if (!Array.isArray(content)) return
    for (const b of content as Block[]) {
      if (m.type === 'assistant' && b?.type === 'text' && main) this.mark('first_text')
      if (m.type === 'assistant' && b?.type === 'tool_use' && typeof b.id === 'string' && b.id !== '' && !this.#tools.has(b.id) && this.#tools.size < TIMING_TOOLS_MAX) {
        this.#tools.set(b.id, { at: this.#since(), end: null })
      }
      if (m.type === 'user' && b?.type === 'tool_result' && typeof b.tool_use_id === 'string') {
        const call = this.#tools.get(b.tool_use_id)
        if (call !== undefined && call.end === null) call.end = this.#since()
      }
    }
  }

  #end(): SdkEnd {
    return (this.#sdkEnd ??= { retries: [], retries_n: 0, errors: [], errors_n: 0 })
  }

  #apiError(list: 'retries' | 'errors', httpStatus: unknown, error: unknown): void {
    const end = this.#end()
    end[`${list}_n`]++
    if (end[list].length < SDK_END_MAX) end[list].push({ at: this.#since(), status: status(httpStatus), error: kindOf(SDK_ERROR_KINDS, error) })
  }

  #storeOf(): StoreCalls {
    return (this.#store ??= { n: { append: 0, load: 0, list: 0 }, slowest_ms: { append: 0, load: 0, list: 0 }, failed: [], failed_n: 0, mirror_errors: 0 })
  }

  /** One session store call took `tookMs`; `status` its HTTP status (null: no answer came). */
  storeCall(op: StoreCalls['failed'][number]['op'], status: number | null, tookMs: number): void {
    const s = this.#storeOf()
    const took = Math.max(0, Math.round(tookMs))
    s.n[op]++
    s.slowest_ms[op] = Math.max(s.slowest_ms[op], took)
    if (status !== null && status >= 200 && status < 300) return
    s.failed_n++
    if (s.failed.length < SDK_END_MAX) s.failed.push({ op, at: this.#since(), ms: took, status })
  }

  /** How the run's checkpoint ended. */
  checkpoint(end: NonNullable<StoreCalls['checkpoint']>): void {
    this.#storeOf().checkpoint = end
  }

  /** The tool servers reconnected before the message went in (a kept turn's check, or a spare's first turn). */
  reconnected(n: number): void {
    this.#reconnects ??= n
  }

  /** A blocking audit entry for `toolUseId` waited `waitedMs` for the root's ack (or its refusal). */
  audited(toolUseId: string | undefined, waitedMs: number): void {
    if (toolUseId === undefined || (!this.#audits.has(toolUseId) && this.#audits.size >= AUDITS_MAX)) return
    this.#audits.set(toolUseId, (this.#audits.get(toolUseId) ?? 0) + Math.max(0, Math.round(waitedMs)))
  }

  /** The run's tools check gave up with these servers down (names and statuses outside the fixed lists are left out or read `missing`). */
  toolsDown(down: readonly { name: string; status: string }[]): void {
    const servers = down.flatMap((d) => {
      const server = MCP_SERVER_NAMES.find((n) => n === d.name)
      const status = MCP_DOWN_STATUSES.find((s) => s === d.status) ?? 'missing'
      return server === undefined ? [] : [{ server, status }]
    })
    if (servers.length > 0) this.#mcpDown = { at: this.#since(), servers }
  }

  /** The record as it stands, with `end` now. `first_request` is `mcp_ready` plus the SDK's `time_to_request_ms`. */
  record(): RunTiming {
    const marks: ContainerMarks = { ...this.#marks }
    if (marks.mcp_ready !== undefined && this.#sdk.time_to_request_ms !== undefined) marks.first_request = marks.mcp_ready + this.#sdk.time_to_request_ms
    marks.end = this.#since()
    const tools = [...this.#tools].map(([id, t]) => {
      const audit = this.#audits.get(id)
      return { id, at: t.at, ms: t.end === null ? null : Math.max(0, t.end - t.at), ...(audit === undefined ? {} : { audit_ms: audit }) }
    })
    const sdk = Object.fromEntries(Object.entries(this.#sdk).filter(([, v]) => v !== undefined)) as RunTiming['sdk']
    return {
      marks, sdk, tools,
      ...(this.#reconnects === undefined ? {} : { reconnects: this.#reconnects }),
      ...(this.#mcpDown === undefined ? {} : { mcp_down: this.#mcpDown }),
      ...(this.#sdkEnd === undefined ? {} : { sdk_end: structuredClone(this.#sdkEnd) }),
      ...(this.#store === undefined ? {} : { store: structuredClone(this.#store) }),
    }
  }
}

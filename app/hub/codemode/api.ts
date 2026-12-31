// The one object a script can reach: `graphql(query, variables)` over the Shopify SignIn, and `call(server, tool, args)` over its `tools` (tools-binding.ts), nothing else.
// Plain logic so the Node project tests it; run.ts wraps it in an RpcTarget whose only methods are these.
// - One call in flight at a time, across both methods: a call made while another runs waits its turn, so `Promise.all`
//   over many calls can't pull their responses into hub memory at once.
// - At most MAX_CALLS calls and MAX_READ_BYTES read in all, across both methods (one count, one total, never per tool);
//   the call that crosses either throws, and once the total is crossed nothing more goes upstream. A `tools` call is
//   charged what its backend read before any shaping, retries included, and is held to the bytes and time left.
// - Closed when the run settles or its deadline fires: every later or queued call is refused without going upstream.
// - A refusal is an Error whose message is the fixed HubError text for its code, never an upstream body.
// - `sources`: the connections (`mcp:<slug>`) whose data reached the script, so its answer is framed as outside data.
// - Shopify's throttling is respected across the script. A Shopify answer of `rate_limited` (THROTTLED, with the
//   wait Shopify's cost report gives) holds every later Shopify call of the script (`shop.graphql` and
//   `tools.shopify.*`) until that wait has passed: each is refused here, counted, with the time left, and nothing goes
//   upstream. A refusal's text carries the wait (`retry after N ms`, never past the script's deadline), so a script can
//   wait it out within its deadline.
// - With a backend that may propose (`ScriptTools.propose`), a `tools` call is first offered to it:
//   a write is recorded as a proposal, sends nothing upstream and isn't one of the MAX_CALLS (proposals have their own
//   caps); anything else is counted and runs as before. The count is then taken in the call's turn (one call in flight),
//   so the call past MAX_CALLS is still refused before anything goes upstream. A refused proposal is
//   counted as a call too (only a proposal recorded isn't), and every `tools` call of a proposing script is one of at
//   most MAX_PROPOSING_DISPATCHES, refused at the call (before its arguments are read or it is queued) past that, so a
//   script can't make the backend look up writes without end, nor queue thousands of calls it never awaits.
import type { HubError, HubResult } from '../index/contract'
import { hubError } from '../index/errors'
import { missingReadScopeOf } from '../../shared/missing-scope'
import { FIELD_NOT_ALLOWED } from '../signin/provider'
import { checkVariables } from '../scope/variables'
import { SCRIPT_PROPOSALS_MAX } from '../index/contract'
import { FAILED_READS_MAX } from '../index/schemas'
import { DEADLINE_MS, MAX_CALLS, MAX_READ_BYTES } from './caps'
import type { ScriptTools } from './types'

/** What ScriptApi calls: the Shopify read client (the SignIn stub's `query`). */
export type ScriptClient = {
  graphql(document: string, variables?: Record<string, unknown>, apiVersion?: string): Promise<HubResult<{ data: unknown }>>
}

/** One count and one total across `shop.graphql` and `tools`. */
export const CODE_CLOSED_MESSAGE = 'shop and tools are closed: the script has finished or ran out of time'
export const CODE_CALLS_MESSAGE = `at most ${MAX_CALLS} calls per script, shop.graphql and tools together`
export const TIME_MESSAGE = `the script ran out of its ${DEADLINE_MS / 1000} s`
/** A proposing script's `tools` calls in all (reads, proposals and refusals): the calls, the proposals, two spare. */
export const MAX_PROPOSING_DISPATCHES = MAX_CALLS + SCRIPT_PROPOSALS_MAX.proposals + 2
export const DISPATCH_MESSAGE = `at most ${MAX_PROPOSING_DISPATCHES} tools calls per script, reads and proposed writes together`
export const CODE_BYTES_MESSAGE = `at most ${MAX_READ_BYTES / (1024 * 1024)} MiB read per script, every call together; ask for fewer items or fields`

/** The fixed text for a HubError: its code's text, plus the two details a script needs: `field not allowed`, and the read permission the store hasn't given (by the error's own field, never its message). */
export function scriptErrorText(e: HubError): string {
  const withField = hubError('invalid_args', FIELD_NOT_ALLOWED).message
  const missing = missingReadScopeOf(e)
  // Shopify refuses analytics with read_reports given too, so a script is told both things it may lack.
  const lacks = missing === 'read_reports' ? 'read_reports or level 2 protected customer data access' : missing
  const text = e.code === 'invalid_args' && e.message === withField ? withField : hubError(e.code, lacks === null ? undefined : `missing ${lacks}`).message
  // How long the upstream asked to wait, so the script can (a whole number of ms, never upstream text).
  const wait = e.code === 'rate_limited' && typeof e.retryAfterMs === 'number' && Number.isFinite(e.retryAfterMs) && e.retryAfterMs > 0 ? `; retry after ${Math.ceil(e.retryAfterMs)} ms` : ''
  return `${e.code}: ${text}${wait}`
}

/** The server a script's `tools` reaches Shopify through (`tools.shopify.<tool>`), held with `shop.graphql`. */
const SHOPIFY_SERVER = 'shopify'

export const jsonBytes = (v: unknown): number => new TextEncoder().encode(JSON.stringify(v) ?? 'null').byteLength

/** Refusals of the request itself: the script's own mistake, which it corrects, not a source that couldn't be read. */
const SCRIPT_MISTAKES: ReadonlySet<HubError['code']> = new Set(['invalid_args', 'unknown_tool'])

type Read = { name: string }

/** FNV-1a: tells two queries apart without keeping their text. */
function shortHash(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193)
  return (h >>> 0).toString(16).padStart(8, '0')
}

/** A `tools` name part as a script may pass it: short and plain, or the call is refused before anything is asked. */
const NAME_PART = /^[a-z0-9_]{1,64}$/

export type ScriptApiHooks = {
  /** Called when a call is refused because the object is closed (tests await it instead of waiting). */
  refused?: () => void
  /** The clock a `tools` call's time budget is read from (tests inject one). */
  now?: () => number
}

export class ScriptApi {
  readonly #client: ScriptClient
  readonly #apiVersion: string
  readonly #hooks: ScriptApiHooks
  readonly #tools: ScriptTools
  readonly #now: () => number
  #startedAt: number
  #calls = 0
  /** A proposing script's `tools` calls made, whatever they turned out to be. */
  #dispatches = 0
  #bytes = 0
  /** Set when a call crossed the byte total (or ran past what was left): nothing more goes upstream. */
  #spent = false
  #closed = false
  #tail: Promise<unknown> = Promise.resolve()
  readonly #sources = new Set<string>()
  /** Read names whose last answer failed, and those whose last one worked. */
  readonly #failed = new Set<string>()
  readonly #worked = new Set<string>()
  /** Reads asked for and not answered: queued, cut off, or past the call cap. Each counts as failed. */
  readonly #open = new Set<Read>()
  /** When Shopify last asked this script to wait until (a rate_limited answer's retryAfterMs); 0 for no wait. */
  #shopifyWaitUntil = 0

  constructor(client: ScriptClient, apiVersion: string, hooks: ScriptApiHooks, tools: ScriptTools) {
    this.#client = client
    this.#apiVersion = apiVersion
    this.#hooks = hooks
    this.#tools = tools
    this.#now = hooks.now ?? (() => Date.now())
    this.#startedAt = this.#now()
  }

  get calls(): number {
    return this.#calls
  }
  get bytes(): number {
    return this.#bytes
  }
  get closed(): boolean {
    return this.#closed
  }
  /** The connections whose data reached the script, sorted. */
  get sources(): string[] {
    return [...this.#sources].sort()
  }

  /** How the script's reads went, by name, or null when it asked for none. */
  get reads(): { failed: string[]; worked: string[] } | null {
    const failed = new Set([...this.#failed, ...[...this.#open].map(r => r.name)])
    const worked = [...this.#worked].filter(n => !failed.has(n))
    if (failed.size === 0 && worked.length === 0) return null
    return { failed: [...failed].slice(0, FAILED_READS_MAX), worked: worked.slice(0, FAILED_READS_MAX) }
  }

  #ask(name: string): Read {
    const read = { name }
    this.#open.add(read)
    return read
  }

  #askTool(server: unknown, tool: unknown): Read | null {
    if (typeof server !== 'string' || typeof tool !== 'string' || !NAME_PART.test(server) || !NAME_PART.test(tool)) return null
    const name = this.#tools.name(server, tool)
    return name === null ? null : this.#ask(name)
  }

  /** The read worked, so it and every name in `also` has no failure left. */
  #got(read: Read, ...also: string[]): void {
    this.#open.delete(read)
    for (const name of [read.name, ...also]) {
      this.#failed.delete(name)
      this.#worked.add(name)
    }
  }

  /** The read's call ended with no answer: refused, failed or thrown. Nothing when it was already settled. */
  #lost(read: Read): void {
    if (!this.#open.delete(read)) return
    this.#failed.add(read.name)
    this.#worked.delete(read.name)
  }

  close(): void {
    this.#closed = true
  }

  /** The script starts now (the sandbox calls it once its turn comes): a `tools` call's time budget counts from here. */
  begin(): void {
    this.#startedAt = this.#now()
  }

  graphql(query: unknown, variables?: unknown): Promise<{ data: unknown }> {
    if (this.#closed) return Promise.reject(this.#refusedClosed())
    // Plain JSON only, at every depth, at most 16 KiB: a function or stub never reaches the hub's JSON.stringify.
    const vars = checkVariables(variables)
    const read = typeof query === 'string' && vars.ok ? this.#ask(`graphql:${shortHash(JSON.stringify([query, vars.value ?? null]))}`) : null
    if (++this.#calls > MAX_CALLS) return Promise.reject(new Error(CODE_CALLS_MESSAGE))
    if (typeof query !== 'string' || !vars.ok) return Promise.reject(new Error(scriptErrorText(hubError('invalid_args'))))
    return this.#queue(() => this.#send(query, vars.value, read!), read)
  }

  /** `tools.<server>.<tool>(args)`: through the backend, with every check it and the hub make. */
  call(server: unknown, tool: unknown, args?: unknown): Promise<unknown> {
    if (this.#closed) return Promise.reject(this.#refusedClosed())
    const tools = this.#tools
    // A call that may be a proposal is counted in its turn, once the backend said it isn't one (#sendTool).
    const proposing = tools.propose !== undefined
    if (!proposing && ++this.#calls > MAX_CALLS) {
      this.#askTool(server, tool)
      return Promise.reject(new Error(CODE_CALLS_MESSAGE))
    }
    // The hard cap on a proposing script's calls, before anything of the call is read or queued.
    if (proposing && ++this.#dispatches > MAX_PROPOSING_DISPATCHES) return Promise.reject(new Error(DISPATCH_MESSAGE))
    if (typeof server !== 'string' || typeof tool !== 'string' || !NAME_PART.test(server) || !NAME_PART.test(tool)) {
      if (proposing && ++this.#calls > MAX_CALLS) return Promise.reject(new Error(CODE_CALLS_MESSAGE))
      return Promise.reject(new Error(scriptErrorText(hubError('unknown_tool'))))
    }
    // The same plain-JSON copy as GraphQL variables (at most 16 KiB): nothing but data reaches the hub.
    const checked = checkVariables(args)
    if (!checked.ok) {
      if (proposing && ++this.#calls > MAX_CALLS) return Promise.reject(new Error(CODE_CALLS_MESSAGE))
      return Promise.reject(new Error(scriptErrorText(hubError('invalid_args'))))
    }
    const plain = checked.value ?? {}
    const read = this.#askTool(server, tool)
    return this.#queue(() => this.#sendTool(tools, server, tool, plain, read), read)
  }

  #queue<T>(fn: () => Promise<T>, read: Read | null): Promise<T> {
    const turn = this.#tail.then(fn).catch((e: unknown) => {
      if (read) this.#lost(read)
      throw e
    })
    this.#tail = turn.catch(() => {})
    return turn
  }

  #refusedClosed(): Error {
    this.#hooks.refused?.()
    return new Error(CODE_CLOSED_MESSAGE)
  }

  /** The refusal while Shopify's wait lasts, or null. */
  #shopifyHeld(): Error | null {
    const left = this.#shopifyWaitUntil - this.#now()
    return left > 0 ? new Error(scriptErrorText(hubError('rate_limited', undefined, left))) : null
  }

  /** A Shopify refusal as the script reads it: a wait past its deadline is clamped to the time it has left. */
  #shopifyText(e: HubError): string {
    if (e.code !== 'rate_limited' || typeof e.retryAfterMs !== 'number') return scriptErrorText(e)
    return scriptErrorText({ ...e, retryAfterMs: Math.min(e.retryAfterMs, Math.max(0, this.#startedAt + DEADLINE_MS - this.#now())) })
  }

  /** A Shopify answer that asked to wait holds the script's later Shopify calls until then. */
  #noteShopify(e: HubError): void {
    if (e.code !== 'rate_limited' || typeof e.retryAfterMs !== 'number' || !Number.isFinite(e.retryAfterMs) || e.retryAfterMs <= 0) return
    // Never past the script's own deadline (a wait it can't outlast just ends its Shopify calls).
    this.#shopifyWaitUntil = Math.max(this.#shopifyWaitUntil, Math.min(this.#now() + e.retryAfterMs, this.#startedAt + DEADLINE_MS))
  }

  async #send(query: string, variables: Record<string, unknown> | undefined, read: Read): Promise<{ data: unknown }> {
    if (this.#closed) throw this.#refusedClosed()
    // A query stopped by a size cap is asked again smaller, in other text: any later query that works clears it.
    const tooLarge = (): Error => {
      read.name = 'graphql'
      return new Error(CODE_BYTES_MESSAGE)
    }
    // Nothing left to read (the total reached, or crossed): nothing more goes upstream.
    if (this.#spent || this.#bytes >= MAX_READ_BYTES) throw tooLarge()
    const held = this.#shopifyHeld()
    if (held) throw held
    const r = await this.#client.graphql(query, variables, this.#apiVersion)
    // An answer that lands after the deadline is dropped.
    if (this.#closed) throw this.#refusedClosed()
    if (!r.ok) {
      if (SCRIPT_MISTAKES.has(r.error.code)) this.#open.delete(read)
      // A query refused as wrong is corrected in other text, so any later query that works clears it. A missing
      // permission isn't the query's fault: only the same query working clears that.
      else if (r.error.code === 'result_too_large' || (r.error.code === 'upstream_rejected' && !r.error.message.includes('ACCESS_DENIED'))) read.name = 'graphql'
      this.#noteShopify(r.error)
      throw new Error(this.#shopifyText(r.error))
    }
    this.#bytes += jsonBytes(r.value.data)
    if (this.#bytes > MAX_READ_BYTES) {
      this.#spent = true
      throw tooLarge()
    }
    this.#got(read, 'graphql')
    return { data: r.value.data }
  }

  async #sendTool(tools: ScriptTools, server: string, tool: string, args: Record<string, unknown>, read: Read | null): Promise<unknown> {
    if (this.#closed) throw this.#refusedClosed()
    // Nothing left to read: nothing more goes upstream.
    if (this.#spent || this.#bytes >= MAX_READ_BYTES) throw new Error(CODE_BYTES_MESSAGE)
    const left = () => ({ bytes: MAX_READ_BYTES - this.#bytes, ms: Math.min(DEADLINE_MS, Math.floor(DEADLINE_MS - (this.#now() - this.#startedAt))) })
    let budget = left()
    // Out of time: the deadline is about to close this object; nothing more goes upstream.
    if (budget.ms <= 0) throw new Error(TIME_MESSAGE)
    if (tools.propose) {
      // A write is a proposal (nothing upstream, not counted); anything else is counted now.
      const p = await tools.propose(server, tool, args)
      if (this.#closed) throw this.#refusedClosed()
      if (p !== null) {
        // A write, not a read.
        if (read) this.#open.delete(read)
        if (!p.ok) {
          // A refused proposal is one of the script's calls (a recorded one isn't).
          if (++this.#calls > MAX_CALLS) throw new Error(CODE_CALLS_MESSAGE)
          throw new Error(p.fixed ?? scriptErrorText(p.error))
        }
        return p.value
      }
      if (++this.#calls > MAX_CALLS) throw new Error(CODE_CALLS_MESSAGE)
      // The lookup took some of the time: what's left now.
      budget = left()
      if (budget.ms <= 0) throw new Error(TIME_MESSAGE)
    }
    if (server === SHOPIFY_SERVER) {
      const held = this.#shopifyHeld()
      if (held) throw held
    }
    const r = await tools.call(server, tool, args, budget)
    // An answer that lands after the deadline is dropped (and charges nothing more: the run is over).
    if (this.#closed) throw this.#refusedClosed()
    if (!r.ok && server === SHOPIFY_SERVER) this.#noteShopify(r.error)
    // What the call read is charged whatever it answered: before any shaping, retries and refusals included.
    this.#bytes += r.bytes
    if (this.#bytes > MAX_READ_BYTES || (!r.ok && r.overBudget)) {
      this.#spent = true
      throw new Error(CODE_BYTES_MESSAGE)
    }
    if (read && r.ok) this.#got(read)
    else if (read && !r.ok && !r.unread && SCRIPT_MISTAKES.has(r.error.code)) this.#open.delete(read)
    if (!r.ok) throw new Error(r.fixed ?? (server === SHOPIFY_SERVER ? this.#shopifyText(r.error) : scriptErrorText(r.error)))
    if (r.source !== undefined) this.#sources.add(r.source)
    return r.value
  }
}

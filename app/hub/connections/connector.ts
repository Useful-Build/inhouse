// A built connector's transport and its capability (Stage 1 M4-P1, N50, in the shape M4-P0 chose). Workers only
// (imports cloudflare:workers); the rules it applies are connector-gate.ts's, tested in Node.
//
// - The code: a connector compiled into the hub (BUILT_CONNECTORS, each entry reviewed in its own Lane 4 PR with its
//   hosts and key place), loaded through the hub's one LOADER binding with `globalOutbound: null` and `env: {}`, under
//   an id of the connector's id and a hash of its code, the connection and its generation (connector-gate.ts: one warm isolate
//   never serves two connections, so module state can't cross them). Its own `fetch()`, `connect()` and
//   `WebSocket` throw: the runtime refuses each before anything is opened, with "not permitted to access the internet".
//   There is no gateway Worker as `globalOutbound` (M4-P0's 1b), so there is no `connect()` handler to forget: a raw
//   socket never reaches hub code at all.
// - The capability: `Outbound`, created per call and passed as an argument (never in `env`, so the id depends on the
//   code, the connection and its generation alone). Its one method is `fetch(url, init)`; its fields are private, so RPC exposes nothing else. It is bound
//   to one connector, one connection and generation, one tool and one mode, and holds the key: it checks the request
//   (requestPlan), runs the DNS half of the address check, then the caller's synchronous last check (the record's
//   fence, as call.ts's hops), then sends with the key attached, `redirect: 'manual'`, a deadline and a byte cap. It
//   closes when the call settles: a request still waiting then never leaves.
// - A list gets no capability at all (the kit's `listTools()` takes none). A connection check and a read get a `read`
//   capability (GET and HEAD); only a write gets a `write` one.
// - Any refusal during a call fails the call (a connector that tries a host off its list or a POST on a read is broken
//   or hostile; its answer isn't used), and closes the capability at once: no later request leaves and every request
//   in flight is aborted. The result names reason codes only, never a URL, header or body.
// - One byte budget per call (maxReadBytes), taken chunk by chunk across every answer, concurrent ones included.
// - The key is checked in every answer before the connector sees it, and in the connector's return (its canonical JSON,
//   which is also what the hub passes on), in each form keyForms knows.
//
// Wiring: connectionCall (call.ts) delegates here for `transport: 'connector'` through signin/signin.ts's `connectors`
// (the hub's LOADER, the catalog and the key from M4-B's `credentialFor`); this module takes both as inputs and never reads
// `env` itself. Prepare and route 167 take the catalog too (gateway.ts, connector-check.ts).
import { RpcTarget } from 'cloudflare:workers'
import type { HubError, HubErrorCode } from '../index/contract'
import { hubError } from '../index/errors'
import type { McpToolResult } from '../registry/registry'
import type { Upstream } from '../oauth/http'
import type { ResolvePublic } from './destinations'
import {
  BuiltConnectorSchema, CONNECTOR_LIMITS, CONNECTOR_WORKER_LIMITS, RESPONSE_HEADERS, connectorWorkerCode, connectorWorkerId, containsKey, keyForms,
  readConnectorReturn, readToolList, requestPlan, toolResultOf, validKey,
  type BuiltConnector, type ConnectorGrant, type ConnectorTool, type EgressRefusal, type KeyForm, type OutboundAnswer,
} from './connector-gate'

/**
 * The connectors compiled into this hub: each entry is its own Lane 4 PR (its hosts are egress hosts in code). Empty in the
 * deployable build. The test build adds the kit's worked example (hub/testing/connectors.ts) beside it, never in this list.
 */
export const BUILT_CONNECTORS: readonly BuiltConnector[] = []

/** A connector by its id, checked against the schema (a malformed entry is never loaded). */
export function builtConnector(id: string, catalog: readonly BuiltConnector[] = BUILT_CONNECTORS): BuiltConnector | null {
  const c = catalog.find(x => x.id === id)
  return c && BuiltConnectorSchema.safeParse(c).success ? c : null
}

/** The connector (checked against the schema) whose `hosts` list this host, or null: what detect names for an address with no MCP server. */
export function builtConnectorForHost(host: string, catalog: readonly BuiltConnector[] = BUILT_CONNECTORS): BuiltConnector | null {
  const c = catalog.find(x => x.hosts.includes(host))
  return c && BuiltConnectorSchema.safeParse(c).success ? c : null
}

export type ConnectorRequest =
  | { kind: 'list' }
  | { kind: 'check' }
  | { kind: 'read' | 'write'; tool: string; args: Record<string, unknown> }

export type ConnectorOutcome =
  | { kind: 'list'; tools: ConnectorTool[] }
  | { kind: 'check'; result: unknown }
  | { kind: 'read' | 'write'; result: McpToolResult }

/** What left and what was refused during the call: counts and reason codes only. */
export type EgressLog = { sent: number; refused: EgressRefusal[] }

/** `sent`: whether any request left through the capability (`unknown` then, as call.ts reports a write). */
export type ConnectorResult =
  | { ok: true; value: ConnectorOutcome; egress: EgressLog }
  | { ok: false; error: HubError; sent: 'no' | 'unknown'; egress: EgressLog }

export type ConnectorHost = {
  loader: WorkerLoader
  connector: BuiltConnector
  accountId: string
  generation: number
  /** The connection's key (M4-B's `credentialFor`), or null; a list needs none, every other call does. */
  key: string | null
  upstream: Upstream
  resolvePublic: ResolvePublic
  /** The caller's fence, synchronous, run right before each send: a code stops the request (and the call). */
  lastCheck(): HubErrorCode | null
  /** The call's deadline timer; tests inject one. Returns a cancel. */
  setTimer?: (ms: number, fn: () => void) => () => void
  /** Test spy: called each time the loader asks for a connector's code. */
  onCodeRequested?: (id: string) => void
}

const realTimer = (ms: number, fn: () => void): (() => void) => {
  const t = setTimeout(fn, ms)
  return () => clearTimeout(t)
}

/**
 * A body read to at most `maxBytes`, each chunk also taken from the call's shared budget (`take`, false when spent): null
 * past either. Never throws.
 */
async function cappedText(res: Response, maxBytes: number, take: (n: number) => boolean): Promise<string | null> {
  if (!res.body) return ''
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes || !take(value.byteLength)) {
        await reader.cancel().catch(() => undefined)
        return null
      }
      chunks.push(value)
    }
  } catch {
    return null
  }
  const all = new Uint8Array(total)
  let at = 0
  for (const c of chunks) {
    all.set(c, at)
    at += c.byteLength
  }
  return new TextDecoder().decode(all)
}

/** One call's gate: the grant, the key, the counters and the closed flag. Lives in the hub; the sandbox sees none of it. */
class Gate {
  sent = 0
  readBytes = 0
  refused: EgressRefusal[] = []
  stop: HubErrorCode | null = null
  #closed = false
  readonly #inFlight = new AbortController()
  readonly #host: ConnectorHost
  readonly #grant: ConnectorGrant
  readonly #key: string
  readonly #forms: KeyForm[]
  #asked = 0

  constructor(host: ConnectorHost, grant: ConnectorGrant, key: string) {
    this.#host = host
    this.#grant = grant
    this.#key = key
    this.#forms = keyForms(key, host.connector.key.prefix)
  }

  close(): void {
    this.#closed = true
    this.#inFlight.abort()
  }

  /** A refusal is recorded and closes the gate: the call has failed, so nothing more leaves and nothing in flight lands. */
  #refuse(r: EgressRefusal): OutboundAnswer {
    this.refused.push(r)
    this.close()
    return { ok: false, refused: r }
  }

  /** Takes `n` bytes from the call's read budget; false (nothing taken) when it would run past maxReadBytes. */
  #take = (n: number): boolean => {
    if (this.readBytes + n > CONNECTOR_LIMITS.maxReadBytes) return false
    this.readBytes += n
    return true
  }

  async fetch(rawUrl: unknown, rawInit: unknown): Promise<OutboundAnswer> {
    if (this.#closed) return this.#refuse('closed')
    if (++this.#asked > CONNECTOR_LIMITS.maxFetches) return this.#refuse('too_many')
    const p = requestPlan(this.#host.connector, this.#grant, rawUrl, rawInit)
    if (!p.ok) return this.#refuse(p.refusal)
    const plan = p.plan
    const controller = new AbortController()
    const onClose = () => controller.abort()
    this.#inFlight.signal.addEventListener('abort', onClose, { once: true })
    const timer = setTimeout(() => controller.abort(), CONNECTOR_LIMITS.fetchTimeoutMs)
    try {
      const isPublic = await this.#host.resolvePublic(plan.host, controller.signal)
      // ---- From here to the send: synchronous. ----
      if (this.#closed || controller.signal.aborted) return this.#refuse('aborted')
      if (!isPublic) return this.#refuse('dns')
      const stop = this.#host.lastCheck()
      if (stop) {
        this.stop ??= stop
        return this.#refuse('stopped')
      }
      let request: Request
      try {
        const headers = new Headers(plan.headers)
        const k = this.#host.connector.key
        headers.set(k.header, `${k.prefix}${this.#key}`)
        request = new Request(plan.url, { method: plan.method, headers, body: plan.body, redirect: 'manual', signal: controller.signal })
      } catch {
        return this.#refuse('header')
      }
      this.sent++
      let res: Response
      try {
        res = await this.#host.upstream(request)
      } catch {
        return this.#refuse(controller.signal.aborted ? 'aborted' : 'upstream_failed')
      }
      const body = await cappedText(res, CONNECTOR_LIMITS.maxResponseBytes, this.#take)
      if (body === null) return this.#refuse(controller.signal.aborted ? 'aborted' : 'too_large')
      const out: Record<string, string> = {}
      for (const name of RESPONSE_HEADERS) {
        const v = res.headers.get(name)
        if (v !== null) out[name] = v
      }
      if (containsKey(body, this.#forms) || Object.values(out).some(v => containsKey(v, this.#forms))) return this.#refuse('key_echoed')
      if (this.#closed) return this.#refuse('closed')
      return { ok: true, status: res.status, headers: out, body }
    } finally {
      clearTimeout(timer)
      this.#inFlight.signal.removeEventListener('abort', onClose)
    }
  }
}

/** The capability a connector gets: one method, private fields. */
export class Outbound extends RpcTarget {
  readonly #gate: Gate
  constructor(gate: Gate) {
    super()
    this.#gate = gate
  }
  fetch(url: unknown, init?: unknown): Promise<OutboundAnswer> {
    return this.#gate.fetch(url, init)
  }
}

const REFUSAL_CODE: Record<EgressRefusal, HubErrorCode> = {
  closed: 'upstream_unavailable',
  too_many: 'rate_limited',
  bad_init: 'invalid_args',
  not_https: 'invalid_args',
  host_not_listed: 'invalid_args',
  address: 'invalid_args',
  method: 'write_refused',
  header: 'invalid_args',
  body_too_large: 'invalid_args',
  dns: 'upstream_unavailable',
  stopped: 'definition_changed',
  aborted: 'upstream_unavailable',
  upstream_failed: 'upstream_unavailable',
  too_large: 'result_too_large',
  key_echoed: 'upstream_rejected',
}

type Settled = { kind: 'value'; value: unknown } | { kind: 'error' } | { kind: 'timeout' }

/** Drops an RPC stub the sandbox may have returned instead of a string. */
function dispose(v: unknown): void {
  try {
    const d = (v as { [Symbol.dispose]?: unknown } | null)?.[Symbol.dispose]
    if (typeof d === 'function') d.call(v)
  } catch {
    // Nothing to keep.
  }
}

type Entry = {
  listTools(): Promise<unknown>
  callTool(name: string, args: string, out: Outbound): Promise<unknown>
  check(out: Outbound): Promise<unknown>
}

/** One call into a built connector. See the module header. */
export async function connectorCall(host: ConnectorHost, req: ConnectorRequest): Promise<ConnectorResult> {
  const none: EgressLog = { sent: 0, refused: [] }
  const fail = (code: HubErrorCode, detail: string, egress: EgressLog = none): ConnectorResult => ({ ok: false, error: hubError(code, detail), sent: egress.sent > 0 ? 'unknown' : 'no', egress })
  if (!BuiltConnectorSchema.safeParse(host.connector).success) return fail('not_configured', 'connector_config')
  if (req.kind !== 'list' && !validKey(host.key)) return fail('needs_key', host.key === null ? 'no_key' : 'bad_key')
  const first = host.lastCheck()
  if (first) return fail(first, 'stopped')

  const grant: ConnectorGrant = { accountId: host.accountId, generation: host.generation, tool: req.kind === 'read' || req.kind === 'write' ? req.tool : null, mode: req.kind === 'write' ? 'write' : 'read' }
  const gate = req.kind === 'list' ? null : new Gate(host, grant, host.key!)
  const out = gate ? new Outbound(gate) : null
  const log = (): EgressLog => (gate ? { sent: gate.sent, refused: [...gate.refused] } : none)

  const id = await connectorWorkerId(host.connector, host.accountId, host.generation)
  let cancel: () => void = () => {}
  const deadline = new Promise<Settled>(resolve => {
    cancel = (host.setTimer ?? realTimer)(CONNECTOR_LIMITS.deadlineMs, () => {
      gate?.close()
      resolve({ kind: 'timeout' })
    })
  })
  let settled: Settled
  try {
    const worker = host.loader.get(id, () => {
      host.onCodeRequested?.(id)
      return connectorWorkerCode(host.connector)
    })
    const entry = worker.getEntrypoint('Connector', { limits: { ...CONNECTOR_WORKER_LIMITS } }) as unknown as Entry
    const call = (async () => {
      if (req.kind === 'list') return entry.listTools()
      if (req.kind === 'check') return entry.check(out!)
      return entry.callTool(req.tool, JSON.stringify(req.args), out!)
    })().then(
      (value): Settled => ({ kind: 'value', value }),
      (): Settled => ({ kind: 'error' }),
    )
    settled = await Promise.race([call, deadline])
  } catch {
    settled = { kind: 'error' }
  } finally {
    cancel()
    gate?.close()
  }

  const egress = log()
  if (gate?.stop) return fail(gate.stop, 'stopped', egress)
  const stop = host.lastCheck()
  if (stop) return fail(stop, 'stopped', egress)
  // A refusal the connector earned (a host off its list, a POST on a read, a key echoed) comes first, even when the deadline
  // ran out later: it is the verdict (M4-P2, #778). Closing the gate at the deadline aborts what was in flight, and that
  // abort (`aborted`, `closed`) isn't the connector's fault, so the deadline goes before those alone.
  const earned = egress.refused.find(r => r !== 'aborted' && r !== 'closed')
  if (earned !== undefined) return fail(REFUSAL_CODE[earned], `egress_${earned}`, egress)
  if (settled.kind === 'timeout') return fail('upstream_unavailable', 'deadline', egress)
  if (egress.refused.length > 0) return fail(REFUSAL_CODE[egress.refused[0]!], `egress_${egress.refused[0]}`, egress)
  if (settled.kind === 'error') return fail('upstream_unavailable', 'connector_threw', egress)
  const read = readConnectorReturn(settled.value)
  if (!read.ok) {
    dispose(settled.value)
    return fail('upstream_unavailable', 'bad_return', egress)
  }
  // What the hub passes on is the canonical JSON of what came back (no `\uXXXX` escape survives), checked for the key
  // in every form, with the raw text too. The connector never holds the key; if it shows up anyway, nothing is used.
  const canonical = JSON.stringify(read.value)
  if (validKey(host.key)) {
    const forms = keyForms(host.key, host.connector.key.prefix)
    if (containsKey(read.text, forms) || containsKey(canonical, forms)) return fail('internal', 'key_in_return', egress)
  }
  if (req.kind === 'list') {
    const tools = readToolList(read.value)
    return tools ? { ok: true, value: { kind: 'list', tools }, egress } : fail('upstream_unavailable', 'bad_list', egress)
  }
  if (req.kind === 'check') return { ok: true, value: { kind: 'check', result: read.value }, egress }
  return { ok: true, value: { kind: req.kind, result: toolResultOf(canonical) }, egress }
}

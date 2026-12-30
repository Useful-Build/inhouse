// connectionCall: the one way anything reaches a connection's server. Built whole here; later
// packages fill its hooks (hooks.ts) and never edit app/hub/signin/.
//
// The fence: the call starts from one read of the record and remembers its `generation`, `policyRev` and `state`.
// - After every await the record is read again; a remove, a changed generation (a binding or credential change), a
//   pause or a changed state stops the call. A list is also stopped by any `policyRev` change; a read or a write only
//   by one that concerns it (`callStopCode`): its trust, the settings, or the called tool's mode,
//   definition or confirm. A confirm of another tool lets it finish.
// - The last check runs inside the upstream every request leaves through (`guarded` below), on every hop: the destination
//   rule, the DNS half of the address check (an await), then the record read again with `beforeCall`, then the
//   send, with no await between that check and the send. So nothing the SDK does in between (its
//   probe, its handshake) can carry a request past a change that landed meanwhile.
// - A request that has left can't be recalled. When the fence breaks after a send, the answer is dropped and the call is
//   refused; a write is then `sent: 'unknown'` ("Needs a check"), never `no`. `sent: 'no'` only when no `tools/call` left.
// The credential comes from `credentialFor` (the key, the sign-in) and goes only where destinations.ts allows
// its class: the binding's exact `mcp` address (with a known server's `plain_tools` query). An open connection
// (`path: 'none'`) sends none and asks no hook.
// A built connector (`transport: 'connector'`) goes through the same start check, fence and hooks, then
// `throughConnector` below: a list needs no key, a read or a write asks `credentialFor` for the key and hands it to the
// connector's capability, which attaches it itself.
import type { Tool } from '@modelcontextprotocol/client'
import type { ConnectionState, HubError, HubErrorCode } from '../index/contract'
import { hubError } from '../index/errors'
import { log } from '../index/log'
import { markOutcome, withSpan } from '../../server/trace/span'
import { sameEnvelope, type Envelope } from '../crypto/envelope'
import type { KeyRingResult } from '../crypto/keyring'
import type { ConnectionMedia, McpToolResult } from '../registry/registry'
import { McpFetchRefused, type McpCredential, type Upstream, type WireEvent } from '../oauth/http'
import { endRenewedLogin, type RenewalTracker } from '../oauth/flow'
import { renewalBackoffMs, renewalKey } from '../oauth/exceptions'
import { ERA_TTL_MS, sdkCallTool, sdkListTools, type Era, type EraCache, type McpCallOk, type McpFail, type McpFailure, type SdkDeps } from '../connectors/mcp/sdk'
import { destinationRefusal, type CredentialClass, type ResolvePublic } from './destinations'
import { guardedSender, sendHop, type HopRefusal } from './send'
import { endpointWithSettings } from './settings'
import { TOOL_LINKS_MAX } from '../../shared/protocol/tool-links.ts'
import { argRefusal, expandRefusal, hiddenTools, loadManifests, manifestFor, ruleRefusal, toolLinksOf, withFixed, withWords } from '../connectors/mcp/manifests/index'
import { mediaOf, takesInlinePictures } from './media'
import { channelInfo } from '../connectors/slack/web'
import { classedBy, judgedAs } from './defaults'
import { carriesQuote } from '../../shared/spend.ts'
import { keepServerIcon } from './icon'
import { mayUse, pinHolds, withStepUp, type ConnectionRecord } from './record'
import type { AfterCallContext, ConnectionHooks } from './hooks'
import type { BuiltConnector, ConnectorTool } from './connector-gate'
import type { ConnectorHost, ConnectorRequest, ConnectorResult } from './connector'
import type { Refreshed } from './snapshot'

/** What a caller asks. A write names the pins it was approved under; the server sets them, never a request. */
export type ConnectionCallRequest =
  /** `budget`: a list a script's read makes first (a stale list's refresh), held to what the script has left. */
  | { kind: 'list'; budget?: { bytes: number; ms: number }; /** A stale list's refresh before a call (snapshot.ts): may join one already running. */ shared?: true }
  /**
   * A script's read: `trustedOnly` refuses it at every last check unless the connection is trusted
   * now (drift.ts), and `budget` holds the call to what the script has left (sdk.ts `McpToolCall.budget`).
   * `as` (a read and a write): the member the call acts for; a personal connection's call starts only for its owner.
   * `requestId` (a read and a write): the caller's request id, on the call's `mcp.call` span only.
   */
  | { kind: 'read'; tool: string; args: Record<string, unknown>; refreshed?: Refreshed; trustedOnly?: true; budget?: { bytes: number; ms: number }; as?: string; requestId?: string }
  | { kind: 'write'; tool: string; args: Record<string, unknown>; expect: WriteExpect; refreshed?: Refreshed; as?: string; requestId?: string }

/**
 * A write's pins and what let it out: `switch` (the tool is On) passes only while the tool is `write`; `approval` (a
 * person's OK) while it is `write` or `ask` (drift.ts `writeModeRefusal`).
 */
export type WriteExpect = { generation: number; defHash: string; policyRev: number; authority: 'switch' | 'approval' }

/** What the call started from. Any difference in the record now stops it. */
export type Fence = { generation: number; policyRev: number; state: ConnectionState }

export type CallOutcome =
  /** `excluded`: tools the SDK's rule left out, whole; `ttlMs`: the list's own freshness, null on 2025 (sdk.ts). */
  | { kind: 'list'; tools: Tool[]; excluded: Tool[]; ttlMs: number | null; era: Era; bytes?: number }
  /** `structured`: the answer's `structuredContent`, a JSON object, when it carried one. */
  /** `bytes`: answer bytes read over the call, retries included, before any shaping (sdk.ts `wireBytes`). */
  /** `isError`: the tool ran and answered with an error of its own; `result` is that error's text (sdk.ts `McpCallOk`). */
  /** `links`: the answer's tool links (manifests/index.ts `toolLinksOf`), as written; absent when it has none. `moreLinks`: a read's past the first `TOOL_LINKS_MAX`. */
  /** `media`: the full files the answer names for the product to save (media.ts `mediaOf`); absent when it names none. */
  | { kind: 'read'; result: McpToolResult; dropped: number; structured?: Record<string, unknown>; isError?: true; links?: string[]; moreLinks?: string[]; media?: ConnectionMedia; pictures?: string[]; era: Era; bytes?: number }
  | { kind: 'write'; result: McpToolResult; dropped: number; structured?: Record<string, unknown>; isError?: true; links?: string[]; media?: ConnectionMedia; pictures?: string[]; era: Era; bytes?: number }

/**
 * `sent`: whether a `tools/call` may have left (`no` for every list, and for a call stopped before its POST). `bytes`
 * on a refused call, the answer bytes it read first (a script is charged them too).
 */
export type CallResult = { ok: true; value: CallOutcome } | { ok: false; error: HubError; sent: 'no' | 'unknown'; bytes?: number }

/**
 * The built connectors a deployment carries and how to run one (`builtConnector` and `connectorCall`, bound to the
 * hub's loader in signin/signin.ts). Absent: a connector's connection answers `not_built`. The loader never reaches this
 * module: the host hands over everything else.
 */
export type ConnectorTransport = {
  find(id: string): BuiltConnector | null
  call(host: Omit<ConnectorHost, 'loader'>, req: ConnectorRequest): Promise<ConnectorResult>
}

/** A built connector's list is code, not a server's answer: fresh for as long as a 2025 server's (snapshot.ts LIST_TTL). */
const CONNECTOR_LIST_TTL_MS = 5 * 60_000

/** What the SignIn object gives a call: its record, synchronously, and the runtime. */
export type CallHost = {
  accountId: string
  /** The record now, or null when there is none or only a tombstone. Synchronous: no await inside. */
  read(): ConnectionRecord | null
  /** Re-reads under the fence and writes the change in one synchronous step; null when the fence broke (nothing written). */
  commit(fence: Fence, change: (r: ConnectionRecord) => ConnectionRecord): ConnectionRecord | null
  /**
   * One synchronous re-read, change and put with the change's own rule (a sign-in's renewal: the same login
   * still stored, whatever else moved); null from the change writes nothing. Absent: no renewal can be saved.
   */
  update?(change: (r: ConnectionRecord) => ConnectionRecord | null): ConnectionRecord | null
  now(): number
  upstream(): Promise<Upstream>
  resolvePublic: ResolvePublic
  keyring(): Promise<KeyRingResult>
  eras: EraCache
  hooks: ConnectionHooks
  /** Built connectors. */
  connectors?: ConnectorTransport
  /** The SDK's per-request deadline and byte cap (tests shorten them). */
  timeoutMs?: number
  /** Per-SignInCore single-flight and backoff state for OAuth renewals. */
  renewal: RenewalTracker
  /** The policies this deployment turns on (manifests/index.ts `enabledPolicies`). Absent: none. */
  policies?(): Promise<readonly string[]>
}

const STATE_CODE: Record<ConnectionState, HubErrorCode> = {
  waiting_signin: 'not_configured',
  waiting_key: 'needs_key',
  needs_review: 'not_configured',
  live: 'internal',
  sign_in_again: 'credentials_rejected',
  needs_key: 'needs_key',
  unavailable: 'upstream_unavailable',
}

/**
 * The record's half of the fence: gone, or changed since the fence was read (generation, `policyRev`, state). An
 * operation on the record (a trust flip, a confirm, a credential's save) is held to this alone: it works on a paused
 * connection, since only calls stop on pause.
 */
export function changeCode(r: ConnectionRecord | null, fence: Fence): HubErrorCode | null {
  if (!r) return 'not_configured'
  if (r.generation !== fence.generation || r.policyRev !== fence.policyRev) return 'definition_changed'
  if (r.state !== fence.state) return STATE_CODE[r.state] === 'internal' ? 'definition_changed' : STATE_CODE[r.state]
  return null
}

/** The fence rule for a call: what stops it now, or null. Pause first (its own code), then any change of the record. */
export function stopCode(r: ConnectionRecord | null, fence: Fence): HubErrorCode | null {
  if (r?.paused) return 'paused'
  return changeCode(r, fence)
}

const fenceOf = (r: ConnectionRecord): Fence => ({ generation: r.generation, policyRev: r.policyRev, state: r.state })

/**
 * What of a `policyRev` change a read or a write in flight is held to: the connection's trust (the leak rule's word), its
 * settings (they ride on every request), and the called tool as confirmed (mode, definition, confirm, hidden). A pause
 * and a remove are the fence's own. Everything else a `policyRev` covers is another tool's confirm.
 */
function callPinOf(r: ConnectionRecord, tool: string): string {
  const t = r.tools.find(x => x.name === tool)
  const settings = Object.entries(r.binding.settings).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return JSON.stringify([r.trusted, settings, t ? [t.mode, t.defHash, t.confirmedHash, t.confirmedGen, t.hidden] : null])
}

/**
 * The fence rule for a call in flight. A list: `stopCode`. A read or a write: a pause, a remove, a new
 * generation or state, as `stopCode`; a `policyRev` change only when it moved what `callPinOf` holds (so confirming tool B
 * during a read of tool A lets A finish, while a trust flip or a change to A stops it).
 */
export function callStopCode(r: ConnectionRecord | null, fence: Fence, req: ConnectionCallRequest, pin: string | null): HubErrorCode | null {
  if (req.kind === 'list' || pin === null) return stopCode(r, fence)
  if (r?.paused) return 'paused'
  if (!r) return 'not_configured'
  if (r.policyRev === fence.policyRev || callPinOf(r, req.tool) !== pin) return changeCode(r, fence)
  return changeCode(r, { ...fence, policyRev: r.policyRev })
}

/** A failure the SDK reported, as a hub code. Nothing from an upstream body or header. */
export function codeOf(reason: McpFailure, path: ConnectionRecord['binding']['path']): HubErrorCode {
  switch (reason) {
    case 'unauthorized':
      return path === 'key' ? 'needs_key' : 'credentials_rejected'
    case 'insufficient_scope':
      return 'scope_mismatch'
    case 'rate_limited':
      return 'rate_limited'
    case 'too_large':
      return 'result_too_large'
    case 'header_mismatch':
      return 'definition_changed'
    case 'version':
      return 'upstream_version_mismatch'
    case 'forbidden':
    case 'rejected':
    case 'tool_error':
      return 'upstream_rejected'
    case 'needs_input':
      return 'needs_input'
    case 'blocked':
      return 'internal'
    case 'unavailable':
    case 'lost':
    case 'over_budget':
      return 'upstream_unavailable'
    // An answer the hub can't read (strict on purpose). The server did answer, so it isn't unavailable.
    case 'malformed':
      return 'upstream_malformed'
  }
}

const refused = (code: HubErrorCode, sent: 'no' | 'unknown' = 'no', detail?: string, retryAfterMs?: number): CallResult => ({ ok: false, error: hubError(code, detail, retryAfterMs), sent })

/** The JSON-RPC method of a request body (to count the `tools/call` POSTs that left). */
function rpcOf(body: string): string | null {
  try {
    const m = JSON.parse(body) as { method?: unknown }
    return typeof m === 'object' && m !== null && typeof m.method === 'string' ? m.method : null
  } catch {
    return null
  }
}

/** The whole list each object is reading now, by the fence it started under (keyed by the object's own era cache). */
const listing = new WeakMap<EraCache, { fence: string; result: Promise<CallResult> }>()

/**
 * One call to a connection. See the module header. A stale list's refresh asked while another is already running (two
 * calls that both found the stored list stale) joins that one instead of listing again: it gets the same answer, stored
 * once. Only under the same generation, policy and state; never a script's list (its budget is its own) and never a
 * list someone asked for (a check, the Tools page), which always goes to the server itself.
 */
export async function connectionCall(host: CallHost, req: ConnectionCallRequest): Promise<CallResult> {
  const r = host.read()
  if (req.kind !== 'list' || !req.shared || req.budget || !r) return oneCall(host, req)
  const fence = `${r.generation}|${r.policyRev}|${r.state}|${r.paused}`
  const running = listing.get(host.eras)
  if (running?.fence === fence) return running.result
  const result = oneCall(host, req).finally(() => {
    if (listing.get(host.eras)?.result === result) listing.delete(host.eras)
  })
  listing.set(host.eras, { fence, result })
  return result
}

/** The JSON-RPC methods a call sends, by the short name its wire steps are logged under (anything else is `other`). */
const STEP_NAMES: Record<string, string> = { 'server/discover': 'discover', initialize: 'init', 'notifications/initialized': 'inited', 'tools/list': 'list', 'tools/call': 'call' }

/** A failed call's requests, in order, as `name:fate:answer:status@start+ms` (fixed words and numbers only). */
export const wireSteps = (wire: readonly WireEvent[]): string =>
  wire.slice(0, 12).map(e => `${e.rpc === null ? e.method.slice(0, 6).toLowerCase() : STEP_NAMES[e.rpc] ?? 'other'}:${e.fate}:${e.answer ?? ''}:${e.status ?? ''}@${e.atMs ?? ''}+${e.ms ?? ''}`).join(' ')

/**
 * Whether a failed call leaves its era in doubt, so the record forgets it and the next call probes: the handshake never
 * finished, or the answer is one that also drops the cached verdict (sdk.ts).
 */
const eraInDoubt = (f: McpFail): boolean => f.sent === 'no' || f.reason === 'version' || f.reason === 'rejected' || f.reason === 'malformed'

async function oneCall(host: CallHost, req: ConnectionCallRequest): Promise<CallResult> {
  const manifests = await loadManifests()
  /** The record as this call's checks judge it: a tool that always asks does, whatever level is stored. */
  const judged = () => judgedAs(host.read(), manifests)
  const r0 = judged()
  if (!r0) return refused('not_configured')
  const fence = fenceOf(r0)
  const startRefusal = (r: ConnectionRecord): HubErrorCode | null => {
    if (r.paused) return 'paused'
    // A record whose prepare never listed it (a crash before its index write) is unusable until the same prepare
    // lists it: so no credential or call reaches a connection the walks of the index can't see.
    if (!r.listed) return 'not_configured'
    // A personal connection's read or write, for anyone but its owner (a system routine's run included): it isn't there.
    // The object's `connectionOp` refused it already; this is the call's own word. The owner never changes
    // (record.ts checkTransition), so the fence keeps it for the whole call.
    if (req.kind !== 'list' && !mayUse(r, req.as)) return 'unknown_tool'
    const b = r.binding
    if (b.transport === 'connector') {
      if (!host.connectors || b.connector === null || host.connectors.find(b.connector) === null) return 'not_built' // no such connector here
    } else if (b.transport !== 'https' || !b.destinations) return 'not_built'
    if (req.kind !== 'list' && r.state !== 'live') return STATE_CODE[r.state] === 'internal' ? 'not_configured' : STATE_CODE[r.state]
    if (req.kind === 'write' && (req.expect.generation !== r.generation || !pinHolds(r, req.tool, req.expect.policyRev))) return 'definition_changed'
    return host.hooks.beforeCall({ record: r, request: req, fence, nowMs: host.now() })
  }
  const first = startRefusal(r0)
  if (first) return refused(first)
  const pin = req.kind === 'list' ? null : callPinOf(r0, req.tool)
  /** After every await: the record again, the fence and the hook. */
  const recheck = (): HubErrorCode | null => {
    const r = judged()
    return callStopCode(r, fence, req, pin) ?? host.hooks.beforeCall({ record: r!, request: req, fence, nowMs: host.now() })
  }

  if (r0.binding.transport === 'connector') return throughConnector(host, r0, req, fence, recheck)

  // A reviewed server's manifest, read once for the whole call: its hidden tools are never listed or called, a call
  // sending an argument the tool doesn't declare, breaking its rules or expanding a refused field never leaves, and its fixed arguments replace
  // the caller's (manifests/index.ts).
  const manifest = manifestFor(r0.binding.destinations!.mcp, manifests)
  const policies = (await host.policies?.()) ?? []
  const hidden = hiddenTools(manifest, policies)
  const movedAfterPolicies = recheck()
  if (movedAfterPolicies) return refused(movedAfterPolicies)
  let args: Record<string, unknown> = {}
  if (req.kind !== 'list') {
    const held = r0.tools.find(t => t.name === req.tool)
    if (hidden.has(req.tool) || !held) return refused('unknown_tool')
    // A call that carries a quote leaves only with a person's own approval of it, on a tool the review doesn't name too
    // (one it names asks already: `judged`). A read never has one: its tool may be a read on the server's word alone.
    const approved = req.kind === 'write' && req.expect.authority === 'approval'
    if (!approved && carriesQuote(req.args)) return refused('write_refused')
    const shaped = withWords(manifest, req.tool, req.args, held.inputSchema)
    const broken = argRefusal(manifest, req.tool, shaped, held.inputSchema) ?? ruleRefusal(manifest, req.tool, shaped, policies) ?? expandRefusal(manifest, req.tool, shaped)
    if (broken !== null) return refused('invalid_args', 'no', broken)
    args = withFixed(manifest, req.tool, shaped)
  }

  // The credential, and the class destinations.ts judges it by. `rejected`: the sign-in's token a 401 just refused.
  const credentialNow = (rejected?: Envelope) => host.hooks.credentialFor({
    record: r0,
    request: req,
    keyring: host.keyring,
    nowMs: host.now(),
    read: host.read,
    // The record's destinations at each send: a renewal reaches only the binding's `token` address (destinations.ts).
    send: guardedSender({ destinations: () => host.read()?.binding.destinations ?? null, upstream: host.upstream, resolvePublic: host.resolvePublic, bound: true }),
    update: host.update ?? (() => null),
    renewal: host.renewal,
    ...(rejected ? { rejected } : {}),
  })
  let credential: McpCredential | null = null
  let cls: CredentialClass = 'none'
  /** The sign-in's token envelope the credential came from (a renewal may have just replaced r0's, or the record's since). */
  let used: Envelope | null = null
  if (r0.binding.path !== 'none') {
    const c = await credentialNow()
    const moved = recheck()
    if (moved) return refused(moved)
    if (!c.ok) return { ok: false, error: c.error, sent: 'no' }
    credential = c.value.credential
    cls = c.value.cls
    // A sign-in always names the envelope it used; a hook that opened none leaves what the record holds.
    used = c.value.token ?? host.read()?.token ?? null
  }
  // A known server's `plain_tools` setting (settings.ts) rides on every request to `mcp`, credentialed or not, so
  // the check's request with no credential and this call ask the same URL. The rule stays exact: the one address
  // a credential may reach is the endpoint with that query, read from the record this call started on (a settings
  // change bumps `policyRev`, which stops the call).
  const withSettings = endpointWithSettings(r0.binding.destinations!.mcp, r0.binding.settings)
  if (withSettings === null) return refused('invalid_args', 'no', 'settings_invalid')
  const destinations = { ...r0.binding.destinations!, mcp: withSettings }
  const endpoint = destinations.mcp
  const atStart = destinationRefusal(destinations, 'mcp', endpoint, cls)
  if (atStart) return refused('invalid_args', 'no', `destination_${atStart}`)

  // A read of a server whose tools no review classed is sent once: it is a read only on the server's own word.
  const once = req.kind === 'read' && classedBy(manifest) === null
  // A server the review knows speaks only the 2025 protocol runs its handshake and is never probed: a probe it answers
  // with a 401 would read as a rejected sign-in.
  if (manifest?.era === 'legacy') host.eras.set(endpoint, r0.generation, { kind: 'legacy' }, host.now() + ERA_TTL_MS)
  const base = await host.upstream()
  // Each MCP request is rechecked at its own hop too (`guarded` below). Keep this one: Slack's channel lookup below goes
  // to `base` directly, so nothing else holds it to a change that landed during the await above.
  const movedAfterUpstream = recheck()
  if (movedAfterUpstream) return refused(movedAfterUpstream)

  // Slack (manifests/types.ts `publicChannel`): a call naming a channel leaves only once Slack's `conversations.info`
  // says it is public, since a newer private channel can carry a `C` id. The connection's own token asks it, at the one
  // address the review names for it (web.ts: slack.com only); an answer that isn't a public channel refuses the call.
  if (req.kind !== 'list' && manifest?.publicChannel !== undefined) {
    const pc = manifest.publicChannel
    const channel = args[pc.arg]
    const readsPrivate = req.kind === 'read' && pc.readsPrivateUnder !== undefined && policies.includes(pc.readsPrivateUnder)
    if (channel !== undefined && !readsPrivate) {
      if (typeof channel !== 'string') return refused('invalid_args', 'no', pc.arg)
      if (credential === null || credential.header !== 'Authorization') return refused('not_configured')
      const info = await channelInfo(base, credential.value, channel)
      const moved = recheck()
      if (moved) return refused(moved)
      if (info.kind === 'unauthorized') return refused('credentials_rejected')
      if (info.kind === 'error') return refused(info.code, 'no', info.detail, info.retryAfterMs)
      // Not the argument's name: no change to the call fixes a private channel, so a read's refusal names no argument (read.ts).
      if (info.channel.private) return refused('invalid_args', 'no', 'channel_private')
    }
  }

  let stopped: HubErrorCode | null = null
  let toolCallsLeft = 0
  /** For the call's span: requests that went to the address check, and the time spent in it. */
  let hops = 0
  let dnsMs = 0
  const resolvePublic: ResolvePublic = async (name, signal) => {
    const asked = host.now()
    try {
      return await host.resolvePublic(name, signal)
    } finally {
      dnsMs += Math.max(0, host.now() - asked)
    }
  }
  /** Set once this call has its answer: a request still waiting on its address check must then never leave. */
  let closed = false
  // Every request the SDK sends comes through here (oauth/http.ts mcpFetch hands it over with `redirect: 'manual'`), and
  // through send.ts's one hop: the destination rule, the address check, the abort, then this call's last check.
  const HOP_CODE: Record<Exclude<HopRefusal, 'stopped'>, HubErrorCode> = { not_https: 'invalid_args', not_listed: 'invalid_args', class: 'invalid_args', address: 'invalid_args', never_sent: 'invalid_args', dns: 'upstream_unavailable', aborted: 'upstream_unavailable' }
  const guarded: Upstream = async request => {
    const rpc = rpcOf(await request.clone().text())
    hops++
    const hop = await sendHop({
      destinations,
      purpose: 'mcp',
      // The start check above judged this class for the call's endpoint; the hop judges it again for the address the SDK
      // actually asks, so a credential never rides on an assumption made before the request was built.
      cls,
      resolvePublic,
      base,
      // The call may have answered already (`sent: 'no'` among them): a hop still waiting then never leaves.
      closed: () => closed,
      // ---- The last check: synchronous, and the send follows it with no await between. ----
      lastCheck: () => {
        const code = recheck()
        if (code) {
          stopped ??= code
          return false
        }
        if (rpc === 'tools/call') toolCallsLeft++
        return true
      },
    }, request)
    if (hop.ok) return hop.response
    if (hop.refusal !== 'stopped') stopped ??= HOP_CODE[hop.refusal]
    throw new McpFetchRefused(hop.refusal)
  }
  const sdk: SdkDeps = { upstream: guarded, now: host.now, eras: host.eras, ...(host.timeoutMs !== undefined ? { timeoutMs: host.timeoutMs } : {}) }
  const target = { endpoint, generation: r0.generation, credential }
  const sentNow = (): 'no' | 'unknown' => (toolCallsLeft > 0 ? 'unknown' : 'no')
  /**
   * A sign-in's 401 (the token revoked, or expired before it said) with a refresh token held: the token renewed once,
   * whatever its expiry says, so the next call works. The request is sent once more with the new token only when no
   * `tools/call` left (a list, a handshake): one that may have acted is never sent twice, and answers a temporary
   * error, not "sign in again": the login works again, so trying the call once more does. Never a second renewal or a
   * third send; a script's call (`budget`) is left as it is. Calls refused together renew once (oauth/flow.ts: one
   * renewal in flight, and a token renewed since is used as it is). A renewal that fails for now (the token server down
   * or busy) answers that, not "sign in again": the login is kept.
   *
   * A server that refuses the renewed token too, sent again here, ends the login (`sign_in_again`, oauth/flow.ts
   * `endRenewedLogin`): the grant renews but the server won't take it, so only a person signing in again helps. A
   * refusal at a `tools/call`, whose renewed token can't be tried there, backs off instead: no renewal for this login
   * until the wait is over, growing with each refusal in a row, and "sign in again" from the second; a call the server
   * takes clears the count. A refusal of a token another call has
   * renewed since is no new one: not counted, and answered with a retry.
   */
  const renewingOn401 = async <O extends { kind: string }>(run: (t: typeof target) => Promise<O | McpFail>): Promise<O | McpFail> => {
    const out = await run(target)
    const failed = (o: O | McpFail): o is McpFail => o.kind === 'error'
    if (r0.binding.path !== 'signin' || r0.refresh === null) return out
    const key = renewalKey(r0)
    if (!failed(out)) {
      if (host.renewal.backoff.get(key)?.code === 'credentials_rejected') host.renewal.backoff.delete(key)
      return out
    }
    if (out.reason !== 'unauthorized' || stopped || used === null || (req.kind !== 'write' && req.budget)) return out
    // Only refusals count: a renewal that failed for now (token server down or busy) shares the key, never as one.
    const prior = host.renewal.backoff.get(key)
    const refusedBefore = prior?.code === 'credentials_rejected' ? prior.failures : 0
    const renewedSince = !sameEnvelope(host.read()?.token ?? null, used)
    const refusedAgain = () => {
      const failures = refusedBefore + 1
      host.renewal.backoff.set(key, { failures, notBeforeMs: host.now() + renewalBackoffMs(failures), code: 'credentials_rejected' })
    }
    const c = await credentialNow(used)
    if (!c.ok) {
      const { code, retryAfterMs } = c.error
      const wait = retryAfterMs !== undefined ? { retryAfterMs } : {}
      return code === 'rate_limited' ? { ...out, reason: 'rate_limited', ...wait } : code === 'upstream_unavailable' ? { ...out, reason: 'unavailable', ...wait } : out
    }
    if (recheck()) return out
    if (toolCallsLeft > 0) {
      if (renewedSince) return { ...out, reason: 'unavailable' }
      refusedAgain()
      return refusedBefore === 0 ? { ...out, reason: 'unavailable' } : out
    }
    const resent = c.value.token ?? null
    // Only a token that really was renewed: one a key rotation re-sealed meanwhile is the refused token again, and its
    // refresh token was never tried.
    const renewed = c.value.credential.value !== credential?.value
    const again = await run({ ...target, credential: c.value.credential })
    if (failed(again) && again.reason === 'unauthorized') {
      refusedAgain()
      if (resent !== null && renewed) endRenewedLogin(change => host.commit(fence, change), resent)
    }
    return again
  }
  /** An SDK answer, read through the fence: a stop that landed during the send wins over the answer. */
  const settle = (out: McpFail | { kind: 'ok' }): CallResult | null => {
    closed = true
    if (stopped) return refused(stopped, sentNow())
    const moved = recheck()
    if (moved) return refused(moved, sentNow())
    if (out.kind === 'error') {
      // A server that refuses for want of a scope says which: the next sign-in asks for it too (a sign-in connection
      // only: a key or an open one has no sign-in to ask it). Never a sign-in, a renewal or a resend here: a wider
      // grant is always a person signing in again.
      if (out.scopes !== undefined && r0.binding.path === 'signin') host.commit(fence, r => withStepUp(r, out.scopes!))
      return refused(codeOf(out.reason, r0.binding.path), sentNow(), undefined, out.retryAfterMs)
    }
    return null
  }

  let result: CallResult
  if (req.kind === 'list') {
    // A hidden tool never reaches the snapshot: not stored, so never reviewed, listed or callable.
    const shown = (tools: Tool[]) => tools.filter(t => !hidden.has(t.name))
    const budget = req.budget
    // A stale list's refresh (a call's, or a script's) may start a hung handshake again (sdk.ts `retryingHungHandshake`).
    const forCall = req.shared === true || budget !== undefined
    const out = await renewingOn401(t => sdkListTools(sdk, t, { ...(budget ? { budget } : {}), ...(manifest?.era === 'legacy' ? { era: 'legacy' as const } : {}), ...(forCall ? { forCall } : {}) }))
    // The icon the server handed over in its handshake, when it did: kept beside the list (icon.ts), never fetched.
    if (out.kind === 'ok' && out.inlineIcon !== undefined && r0.binding.destinations !== null) {
      await keepServerIcon(host, out.inlineIcon, { mcp: r0.binding.destinations.mcp, generation: fence.generation })
    }
    if (budget) {
      // A script's refresh: what it read is reported, and running past the script's bytes is too large for it.
      const bytes = out.bytes ?? 0
      const s = settle(out)
      // Only the SDK's own failure turns into the byte cap: a fence's stop (a pause, a changed definition) keeps its code.
      if (s && !s.ok) result = { ...s, ...(s.error.code === 'upstream_unavailable' && out.kind === 'error' && out.reason === 'over_budget' && out.wire.some(e => e.overBudget === 'bytes') ? { error: hubError('result_too_large') } : {}), bytes }
      else result = out.kind === 'ok' ? { ok: true, value: { kind: 'list', tools: shown(out.tools), excluded: shown(out.excluded), ttlMs: out.ttlMs, era: out.era, bytes } } : refused('internal')
    } else {
      result = settle(out) ?? (out.kind === 'ok' ? { ok: true, value: { kind: 'list', tools: shown(out.tools), excluded: shown(out.excluded), ttlMs: out.ttlMs, era: out.era } } : refused('internal'))
    }
  } else {
    const tool = r0.tools.find(t => t.name === req.tool)
    if (!tool) return refused('unknown_tool')
    const definition = { name: tool.name, inputSchema: tool.inputSchema as Tool['inputSchema'] }
    const send = async (): Promise<CallResult> => {
      const budget = req.kind === 'read' ? req.budget : undefined
      // One span and one line per call to the connected server: its tool, read or write, and the SDK's failure class (a
      // tool's own error, a timeout, a lost answer) apart from the hub's code `hub_call` names. Never its arguments or result.
      // A tool's own error with text is the call's answer (handed on marked `isError`), but it didn't succeed: `tool_error`.
      const out: McpCallOk | McpFail = await withSpan('mcp.call', { 'inhouse.account_id': r0.accountId, 'inhouse.tool': tool.name, 'inhouse.mode': req.kind, 'inhouse.request_id': req.requestId }, async span => {
        const started = host.now()
        // A read on a 2025 server reuses the session this object's last read left, so it skips the handshake. Only under
        // the same policy (a pause or any change starts anew) and the token this call sends (a renewed one starts its own
        // session); a new sign-in or key is a new generation. A read that fails on it drops it. A write always starts
        // its own. On a shared connection every member's reads share the session, as they share the credential.
        const markOf = (token: Envelope | null) => `${r0.policyRev}|${token === null ? '' : `${token.kid}.${token.iv}`}`
        let sentMark = markOf(used)
        // The era the last list found, so a cold object's first call needn't probe for it. A pinned one is in the cache.
        const recordedEra = r0.binding.era === 'legacy' && manifest?.era !== 'legacy' ? r0.binding.era : undefined
        const kept = req.kind === 'read' ? host.eras.session(endpoint, r0.generation, sentMark, started) : null
        const o: McpCallOk | McpFail = await renewingOn401(t => {
          // The run after a renewal sends the token the record holds now.
          if (t !== target) sentMark = markOf(host.read()?.token ?? null)
          return sdkCallTool(sdk, t, { tool: definition, args, mode: req.kind, session: kept, ...(recordedEra ? { recordedEra } : {}), ...(once ? { once } : {}), ...(budget ? { budget } : {}), ...(!budget && takesInlinePictures(manifest, tool.name) ? { pictures: true as const } : {}) })
        })
        if (o.kind === 'ok' && o.session) host.eras.keep(o.session, sentMark, host.now())
        else if (kept) host.eras.forget(kept)
        if (recordedEra) {
          const era = o.kind === 'ok' ? o.era : eraInDoubt(o) ? null : recordedEra
          if (era !== recordedEra) host.commit(fence, r => ({ ...r, binding: { ...r.binding, era } }))
        }
        const ms = Math.max(0, host.now() - started)
        const code = o.kind === 'ok' ? (o.isError ? 'tool_error' : 'ok') : o.reason
        // Where the time went: the address checks, how many requests left, the era, and whether the handshake was
        // skipped. A failed call also names each request it made (method, fate, status, timing: never a body).
        const timing: { dnsMs: number; hops: number; session: string; era?: string; steps?: string } = { dnsMs, hops, session: kept ? 'reused' : 'new', ...(o.kind === 'ok' ? { era: o.era } : { steps: wireSteps(o.wire) }) }
        span.setAttribute('inhouse.ms', ms)
        span.setAttribute('inhouse.dns_ms', timing.dnsMs)
        span.setAttribute('inhouse.hops', timing.hops)
        span.setAttribute('inhouse.session', timing.session)
        if (timing.era !== undefined) span.setAttribute('inhouse.era', timing.era)
        if (timing.steps !== undefined) span.setAttribute('inhouse.wire', timing.steps)
        markOutcome(span, code, code !== 'ok')
        log('mcp_call', { accountId: r0.accountId, upstreamTool: tool.name, outcome: req.kind, code, ms, ...timing })
        return o
      })
      const s = settle(out)
      if (s) return budget && !s.ok ? { ...s, bytes: out.bytes } : s
      if (out.kind !== 'ok') return refused('internal', sentNow())
      const all = toolLinksOf(manifest, out.urls.map(u => u.url), Infinity)
      const links = all.slice(0, TOOL_LINKS_MAX)
      const moreLinks = req.kind === 'read' ? all.slice(TOOL_LINKS_MAX) : []
      const media = mediaOf(manifest, tool.name, out.urls)
      return { ok: true, value: { kind: req.kind, result: out.result, dropped: out.dropped, ...(out.structured !== undefined ? { structured: out.structured } : {}), ...(out.isError ? { isError: true as const } : {}), ...(links.length > 0 ? { links } : {}), ...(moreLinks.length > 0 ? { moreLinks } : {}), ...(media !== null ? { media } : {}), ...(out.pictures ? { pictures: out.pictures } : {}), era: out.era, ...(budget ? { bytes: out.bytes } : {}) } }
    }
    result = req.kind === 'read' ? await send() : await host.hooks.write({ record: r0, request: req, fence, send })
  }
  return host.hooks.afterCall(afterCallOf(host, r0, req, fence, result))
}

/** What afterCall gets: the result, and the two commits (under the call's fence, or under its generation and state only). */
function afterCallOf(host: CallHost, record: ConnectionRecord, request: ConnectionCallRequest, fence: Fence, result: CallResult): AfterCallContext {
  return {
    record, request, fence, result, nowMs: host.now(),
    commit: change => host.commit(fence, change),
    // Read and commit are both synchronous, so nothing lands between them: the fence is the record's policy now.
    commitSameGeneration: change => {
      const now = host.read()
      return now === null ? null : host.commit({ ...fence, policyRev: now.policyRev }, change)
    },
  }
}

/** A connector's tool as the SDK's list gives one: the mark rides as the read-only hint (snapshot.ts hashes it and holds the floor). */
function mcpToolOf(t: ConnectorTool): Tool {
  return { name: t.name, description: t.description, inputSchema: t.inputSchema as Tool['inputSchema'], annotations: { readOnlyHint: t.mark === 'read' } }
}

/**
 * A call to a built connector: the same fence and hooks as an address, the transport its code. A list takes no key
 * (the kit's `listTools()` has no capability); a read or a write asks `credentialFor` for the key, which only the
 * connector's capability then holds. The capability's last check is this call's own (`recheck`), so a change that lands
 * after the code started stops the request before it leaves. Every failure is a hub error with a fixed text.
 */
async function throughConnector(host: CallHost, r0: ConnectionRecord, req: ConnectionCallRequest, fence: Fence, recheck: () => HubErrorCode | null): Promise<CallResult> {
  const connector = r0.binding.connector === null ? null : host.connectors?.find(r0.binding.connector) ?? null
  if (!host.connectors || connector === null) return refused('not_built')
  const transport = host.connectors

  let key: string | null = null
  if (req.kind !== 'list') {
    const c = await host.hooks.credentialFor({
      record: r0,
      request: req,
      keyring: host.keyring,
      nowMs: host.now(),
      read: host.read,
      // A connector's key goes through its capability, never a hop of ours: this sender has no binding, so it sends nothing.
      send: guardedSender({ destinations: () => null, upstream: host.upstream, resolvePublic: host.resolvePublic, bound: true }),
      update: host.update ?? (() => null),
      renewal: host.renewal,
      keyPlace: connector.key,
    })
    const moved = recheck()
    if (moved) return refused(moved)
    if (!c.ok) return { ok: false, error: c.error, sent: 'no' }
    if (c.value.key === undefined) return refused('internal', 'no', 'no_key')
    key = c.value.key
  }
  const upstream = await host.upstream()
  const movedAfterUpstream = recheck()
  if (movedAfterUpstream) return refused(movedAfterUpstream)

  const run = (creq: ConnectorRequest): Promise<ConnectorResult> =>
    transport.call({ connector, accountId: host.accountId, generation: r0.generation, key, upstream, resolvePublic: host.resolvePublic, lastCheck: recheck }, creq)
  const outcome = (cr: ConnectorResult, kind: 'read' | 'write' | 'list'): CallResult => {
    if (!cr.ok) return { ok: false, error: cr.error, sent: cr.sent }
    if (cr.value.kind === 'list' && kind === 'list') {
      const tools = cr.value.tools.map(mcpToolOf)
      // A schema that isn't an object can't be a tool's input (the SDK's own rule): left out whole, `rejected`.
      const objectInput = (t: Tool) => t.inputSchema.type === 'object'
      return { ok: true, value: { kind: 'list', tools: tools.filter(objectInput), excluded: tools.filter(t => !objectInput(t)), ttlMs: CONNECTOR_LIST_TTL_MS, era: 'modern' } }
    }
    if ((cr.value.kind === 'read' || cr.value.kind === 'write') && kind !== 'list') return { ok: true, value: { kind, result: cr.value.result, dropped: 0, era: 'modern' } }
    return refused('internal')
  }

  let result: CallResult
  if (req.kind === 'list') {
    result = outcome(await run({ kind: 'list' }), 'list')
  } else {
    if (!r0.tools.some(t => t.name === req.tool)) return refused('unknown_tool')
    let used = false
    const send = async (): Promise<CallResult> => {
      // Exactly one send per call: a second finds the call closed and nothing leaves.
      if (used) return refused('upstream_unavailable')
      used = true
      return outcome(await run({ kind: req.kind, tool: req.tool, args: req.args }), req.kind)
    }
    result = req.kind === 'read' ? await send() : await host.hooks.write({ record: r0, request: req, fence, send })
  }
  return host.hooks.afterCall(afterCallOf(host, r0, req, fence, result))
}

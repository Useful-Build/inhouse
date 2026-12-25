// The hooks later packages fill. connectionCall (call.ts), the SignIn object (signin/core.ts) and
// the gateway (gateway.ts) call these and nothing else, so each later package never edits
// app/hub/signin/ or the entry files: it replaces its own entry below. Until then each answers `not_built` (or, for
// `beforeCall`, refuses every read and write), so nothing half built can send.
//
// - credentialFor (the key, the sign-in): the credential for a call, and its class. Never logged or returned.
// - beforeCall (drift.ts): part of the last check, synchronous, on every request; refuses unless mode, generation,
//   the confirmed hash and freshness hold now. A list always passes.
// - afterCall (drift.ts): the call's result, with `commit` to store what it learned under the same fence.
// - write: an MCP write, through `send` (exactly one POST; `sent` as call.ts reports it).
// - revoke: best effort, the credentials a remove or a disconnect took out of the record.
// oauth/flow.ts fills `credentialFor` for the sign-in path, `revoke`, `startConnectionSignIn` and the `signinStart` operation;
// the return leg (completeConnect, failConnect) is signin/core.ts's, over the same module.
// - methods (gateway side) and objectOps (in the connection's own object): the ConnectGateway methods owned by later
//   packages (contract.ts names each owner).
import type { ApplyDefaultsRequest, ConfirmToolsRequest, ConnectionActor, ConnectionCredential, ConnectionIconAnswer, ConnectionState, ConnectionTools, DefaultsApplied, DetectResult, HubErrorCode, HubResult, Instant, ListToolsRequest, ListWriteToolsResult } from '../index/contract'
import { z } from 'zod'
import { err } from '../index/errors'
import { ConnectionToolsSchema, DefaultsAppliedSchema } from '../index/schemas'
import { settledAnswer } from '../../shared/rpc-answer'
import { driftAfterCall, driftBeforeCall } from './drift'
import { applyDefaultsOp, confirmToolsOp } from './snapshot'
import { snapshotToolsOp } from './tools-read'
import { RECOVER_CHANGED, recoverChangedOp } from './recover'
import type { Envelope } from '../crypto/envelope'
import type { KeyRingResult } from '../crypto/keyring'
import type { McpCredential } from '../oauth/http'
import type { GuardedSend } from './send'
import type { CallResult, ConnectionCallRequest, Fence } from './call'
import type { CredentialClass, ResolvePublic } from './destinations'
import type { Random } from '../oauth/protocol'
import { endLoginAfter, returnAddress, revokeSignIn, signInCredential, SIGNIN_START, startSignIn, type RenewalTracker, type ReturnConfig } from '../oauth/flow'
import type { ProviderProfile } from '../oauth/providers'
import type { ConnectionGatewayDeps } from './gateway'
import { checkConnection, checkGateOp, checkListOp } from './check'
import { checkConnectorOp } from './connector-check'
import { detectConnection, withReturnAddress } from './detect'
import type { ConnectionBinding, ConnectionRecord } from './record'
import { setTrustedMethod, setTrustedOp } from './trust'
import { READ_CALL, READ_TOOLS, readCallOp, readToolsOp, WHY_NOT_LISTED, whyNotListedOp } from './read'
import { listWriteToolsMethod, WRITE_TOOLS, writeTool, writeToolsOp } from './write'
import { CREDENTIAL_SET, endKeyAfter, keyCredentialFor, setCredentialMethod, setCredentialOp } from './key'
import type { ConnectorResult } from './connector'
import { WRITE_CALL, writeCallOp } from './write-call'
import { connectionIcon, ICON_CLAIM, ICON_READ, ICON_SAVE, iconClaimOp, iconReadOp, iconSaveOp, refreshConnectionIcon } from './icon'

export type CredentialForContext = {
  record: ConnectionRecord
  request: ConnectionCallRequest
  keyring: () => Promise<KeyRingResult>
  nowMs: number
  /** The record now (null: gone). Synchronous. */
  read(): ConnectionRecord | null
  /** The guarded sender over the record's destinations at each send (a sign-in's renewal goes to `token` only). */
  send: GuardedSend
  /** One synchronous re-read, change and put (null from the change: nothing written). A renewal's save. */
  update(change: (r: ConnectionRecord) => ConnectionRecord | null): ConnectionRecord | null
  /**
   * Where the call will attach a key: a built connector's own place (connector-gate.ts), which the record doesn't
   * hold; absent: the binding's `key`.
   */
  keyPlace?: { header: string; prefix: string }
  /** Per-SignInCore single-flight and backoff state for OAuth renewals. */
  renewal: RenewalTracker
  /**
   * The sign-in's token the server just refused (a 401 on this call): renewed whatever its expiry says, unless the record
   * holds another one by now (oauth/flow.ts `signInCredential`). Absent on a call's first ask.
   */
  rejected?: Envelope
}
export type BeforeCallContext = { record: ConnectionRecord; request: ConnectionCallRequest; fence: Fence; nowMs: number }
export type AfterCallContext = {
  record: ConnectionRecord
  request: ConnectionCallRequest
  fence: Fence
  result: CallResult
  /** The object's clock when the call settled (the snapshot stamps a stored list with it). */
  nowMs: number
  /** Writes a change to the record if the fence still holds (one synchronous step); null when it broke. */
  commit(change: (r: ConnectionRecord) => ConnectionRecord): ConnectionRecord | null
  /**
   * As `commit`, under the call's generation and state only, whatever policy moved meanwhile: for what the server told
   * about the list (a changed definition marks it stale), which a confirm of another tool must not drop.
   */
  commitSameGeneration(change: (r: ConnectionRecord) => ConnectionRecord): ConnectionRecord | null
}
export type WriteContext = {
  record: ConnectionRecord
  request: Extract<ConnectionCallRequest, { kind: 'write' }>
  fence: Fence
  /**
   * Exactly one send per call: once it settles the call is closed, so a second `send()` has every hop refused
   * (`upstream_unavailable`, nothing leaves). A write is never sent twice.
   */
  send(): Promise<CallResult>
}
export type RevokeContext = {
  accountId: string
  binding: ConnectionBinding
  captured: { key: Envelope | null; client: Envelope | null; token: Envelope | null; refresh: Envelope | null }
  keyring: () => Promise<KeyRingResult>
  /** The guarded sender (send.ts) over the removed binding's destinations: a revocation goes only to `revoke`. */
  send: GuardedSend
  /** The DNS half of the address check (destinations.ts). */
  resolvePublic: ResolvePublic
}

export type ConnectionHooks = {
  /** `key`: a key's raw value, for a built connector's capability, which attaches it itself. Never logged or answered. */
  credentialFor(ctx: CredentialForContext): Promise<HubResult<{ credential: McpCredential; cls: Extract<CredentialClass, 'key' | 'access_token'>; key?: string }>>
  beforeCall(ctx: BeforeCallContext): HubErrorCode | null
  afterCall(ctx: AfterCallContext): Promise<CallResult>
  write(ctx: WriteContext): Promise<CallResult>
  revoke(ctx: RevokeContext): Promise<boolean>
}

export const connectionHooks: ConnectionHooks = {
  // oauth/flow.ts: a sign-in's access token, renewed first when due. key.ts: a key, opened from the record.
  credentialFor: async ctx => (ctx.record.binding.path === 'signin' ? signInCredential(ctx) : ctx.record.binding.path === 'key' ? keyCredentialFor(ctx) : err('not_configured', 'credentialFor:path')),
  // drift.ts: mode, hidden, the confirmed hash and generation, a write's pinned hash and freshness, now.
  beforeCall: driftBeforeCall,
  // key.ts: a key the server refused ends first (`needs_key`), and oauth/flow.ts: a refused login with nothing to renew
  // it (`sign_in_again`); then drift.ts: a complete list stores the snapshot; a failed one only its failure; a
  // HeaderMismatch makes it stale. The ends go first because they move the state, which the later commit's fence would
  // otherwise refuse.
  afterCall: async ctx => {
    endKeyAfter(ctx)
    endLoginAfter(ctx)
    return driftAfterCall(ctx)
  },
  // write.ts: one POST, never retried; sent: 'no' only when nothing left.
  write: writeTool,
  // oauth/flow.ts: a sign-in's tokens revoked at the server's revocation address (RFC 7009). A key or a client
  // has nothing to revoke at the server: dropping it from the record is the whole removal.
  revoke: ctx => revokeSignIn(ctx),
}

/** What a gateway-side method hook gets: the gateway's deps (registry, objects, index) and the parsed request. */
export type MethodHookContext = { deps: ConnectionGatewayDeps }

/** The ConnectGateway methods later packages own. Each gets a `server` scope's parsed request, its actor already checked. */
export type MethodHooks = {
  detectConnection(ctx: MethodHookContext, req: { actor: ConnectionActor; url: string }): Promise<HubResult<DetectResult>>
  setTrusted(ctx: MethodHookContext, req: { actor: ConnectionActor; accountId: string; trusted: boolean; ifRev: number }): Promise<HubResult<{ trusted: boolean; policyRev: number }>>
  startConnectionSignIn(ctx: MethodHookContext, req: { actor: ConnectionActor; accountId: string }): Promise<HubResult<{ authorizeUrl: string; host: string; expiresAt: Instant }>>
  setConnectionCredential(ctx: MethodHookContext, req: { actor: ConnectionActor; accountId: string; credential: ConnectionCredential }): Promise<HubResult<{ state: ConnectionState }>>
  checkConnection(ctx: MethodHookContext, req: { actor: ConnectionActor; accountId: string }): Promise<HubResult<{ listed: number }>>
  listConnectionTools(ctx: MethodHookContext, req: ListToolsRequest): Promise<HubResult<ConnectionTools>>
  confirmConnectionTools(ctx: MethodHookContext, req: ConfirmToolsRequest): Promise<HubResult<{ policyRev: number }>>
  applyConnectionDefaults(ctx: MethodHookContext, req: ApplyDefaultsRequest): Promise<HubResult<DefaultsApplied>>
  /** `as`: the run's acting member (the scope's `actingMemberId`); absent, no personal connection's tools. `only`: one connection's. */
  listWriteTools(ctx: MethodHookContext, as?: string, only?: string): Promise<ListWriteToolsResult>
  refreshConnectionIcon(ctx: MethodHookContext, req: { actor: ConnectionActor; accountId: string }): Promise<HubResult<{ refreshed: boolean; icon: string | null }>>
  connectionIcon(ctx: MethodHookContext, req: { actor: ConnectionActor; accountId: string; hash: string }): Promise<HubResult<ConnectionIconAnswer>>
}

export const methodHooks: MethodHooks = {
  // An answer that needs the team's own app carries the return address the app is registered with (the hub's config).
  detectConnection: async (ctx, req) => withReturnAddress(await detectConnection(ctx, req), returnAddress(ctx.deps.connectReturn?.())),
  setTrusted: setTrustedMethod,
  // oauth/flow.ts: inside the connection's own object, so the Admin's right is checked in the same turn.
  startConnectionSignIn: async (ctx, req) => startAnswer(await settledAnswer(ctx.deps.object(req.accountId).connectionOp(req.accountId, SIGNIN_START, { actor: req.actor }, req.actor.memberId))),
  // key.ts: a key, or a hand-registered app, inside the connection's own object: checked, then saved.
  setConnectionCredential: setCredentialMethod,
  checkConnection: (ctx, req) => checkConnection(ctx, req),
  // snapshot.ts: each runs inside the connection's own object, through its `connectionOp`.
  // Each acts as its Admin: a personal connection's own object answers its owner only.
  listConnectionTools: async (ctx, req) => toolsAnswer(await settledAnswer(ctx.deps.object(req.accountId).connectionOp(req.accountId, SNAPSHOT_TOOLS, { ...(req.stored ? { stored: true } : {}), ...(req.tool !== undefined ? { tool: req.tool } : {}) }, req.actor.memberId))),
  confirmConnectionTools: async (ctx, req) => revAnswer(await settledAnswer(ctx.deps.object(req.accountId).connectionOp(req.accountId, CONFIRM_TOOLS, { generation: req.generation, ifRev: req.ifRev, tools: req.tools }, req.actor.memberId))),
  applyConnectionDefaults: async (ctx, req) => defaultsAnswer(await settledAnswer(ctx.deps.object(req.accountId).connectionOp(req.accountId, APPLY_DEFAULTS, { generation: req.generation, ifRev: req.ifRev, tools: req.tools }, req.actor.memberId))),
  listWriteTools: listWriteToolsMethod, // confirmed write tools of live, unpaused connections the acting member may use
  // icon.ts: the fetch on this side (the sender with no binding), the record's steps inside the connection's object.
  refreshConnectionIcon: (ctx, req) => refreshConnectionIcon(ctx, req),
  connectionIcon: (ctx, req) => connectionIcon(ctx, req),
}

/** What an operation inside a connection's own object gets (the SignIn object's `connectionOp`). */
export type ObjectOpContext = {
  accountId: string
  /**
   * The member the operation acts for (`connectionOp`'s `as`), already checked against a personal connection's owner.
   * Its reads and writes carry it on to each call (call.ts checks it again at the call's start). Absent: no one.
   */
  as?: string
  /** The record now (null: none, or a tombstone). Synchronous. */
  read(): ConnectionRecord | null
  /**
   * Writes a change under a fence, in one synchronous step; null when the record changed or went (call.ts `changeCode`).
   * Pause doesn't stop it: only calls stop on pause.
   */
  commit(fence: Fence, change: (r: ConnectionRecord) => ConnectionRecord): ConnectionRecord | null
  now(): number
  keyring(): Promise<KeyRingResult>
  /**
   * The guarded sender (send.ts) over the record's destinations as they are at each send (the sign-in
   * legs, the key check). Never the raw upstream.
   */
  send: GuardedSend
  /** The DNS half of the address check (destinations.ts). */
  resolvePublic: ResolvePublic
  /**
   * The bound sender (send.ts) for the endpoint a call asks: the binding's `mcp` address with a known server's `plain_tools`
   * query (settings.ts), so a key's check asks the URL a later call does. The rest of the destination rule is `send`'s.
   */
  endpointSend: GuardedSend
  call(req: ConnectionCallRequest): Promise<CallResult>
  /**
   * A built connector's own check with a candidate key: the transport's loader, the destination rule and the
   * capability are the deployment's (signin/core.ts), never the caller's. Null: this deployment has no such connector.
   * Absent: no connector transport at all (a Node test's world).
   */
  connectorCheck?(key: string, lastCheck: () => HubErrorCode | null): Promise<ConnectorResult | null>
  /** One-time pending items (a sign-in's state): one use, swept by the object's alarm. */
  pending: { put(key: string, data: unknown, ttlMs: number): Promise<HubResult<{ expiresAtMs: number }>> }
  /** Randomness (a sign-in's state). */
  random: Random
  /** The hub's two configured return addresses, raw: oauth/flow.ts validates them. Never a caller's. */
  connectReturn(): ReturnConfig
  /** The named provider profiles a sign-in's start may match (oauth/providers/). Absent: the shipped list. */
  providerProfiles?: readonly ProviderProfile[]
  /**
   * The policies this deployment turns on (manifests/index.ts `enabledPolicies`): a sign-in asks their scopes, and the
   * tools they show are listed and callable. Absent: none.
   */
  policies?(): Promise<readonly string[]>
}

/** Operations later packages run inside a connection's object (a trust flip, a confirm, a credential's save). */
export type ObjectOps = Readonly<Record<string, (ctx: ObjectOpContext, req: unknown) => Promise<HubResult<unknown>>>>

/** The snapshot's operations' names (snapshot.ts). */
export const SNAPSHOT_TOOLS = 'snapshotTools'
export const CONFIRM_TOOLS = 'confirmTools'
export const APPLY_DEFAULTS = 'applyDefaults'

export const objectOps: ObjectOps = {
  setTrusted: setTrustedOp,
  checkList: checkListOp, // the connection check's list with the credential the record holds
  checkGate: checkGateOp, // a check of a connection with no credential, refused while paused
  checkConnector: ctx => checkConnectorOp(ctx), // route 167 for a built connector, its own check() with the key held
  [SNAPSHOT_TOOLS]: (ctx, req) => snapshotToolsOp(ctx, req), // tools-read.ts: route 168, refreshed first when stale unless asked as stored
  [RECOVER_CHANGED]: ctx => recoverChangedOp(ctx), // the sync's read: a list again for a connection an old rule left out of use
  [CONFIRM_TOOLS]: (ctx, req) => confirmToolsOp(ctx, req), // route 169
  [APPLY_DEFAULTS]: (ctx, req) => applyDefaultsOp(ctx, req), // route 169's defaults on connect (defaults.ts)
  [READ_TOOLS]: (ctx, req) => readToolsOp(ctx, req), // read.ts: the ReadGateway's list, or one tool of it, from the stored snapshot
  [READ_CALL]: (ctx, req) => readCallOp(ctx, req), // read.ts: one read by our name, through callFresh
  [WHY_NOT_LISTED]: (ctx, req) => whyNotListedOp(ctx, req), // read.ts: why the per-call check found nothing
  [WRITE_TOOLS]: (ctx, req) => writeToolsOp(ctx, req), // confirmed write tools, or one, from the stored snapshot
  [WRITE_CALL]: (ctx, req) => writeCallOp(ctx, req), // write-call.ts: one outbox write, through callFresh
  [SIGNIN_START]: startSignIn, // route 165's object half
  [CREDENTIAL_SET]: setCredentialOp, // route 166's object half
  [ICON_CLAIM]: ctx => iconClaimOp(ctx), // icon.ts: whether an icon is due, and the single-flight lease
  [ICON_SAVE]: (ctx, req) => iconSaveOp(ctx, req), // icon.ts: what the fetch found, kept on the record
  [ICON_READ]: (ctx, req) => iconReadOp(ctx, req), // icon.ts: the kept icon by its hash
}

const StartAnswerSchema = z.strictObject({ authorizeUrl: z.string().max(8192), host: z.string().max(255), expiresAtMs: z.int().nonnegative() })

/** The start's answer read back as the contract's type: a refusal as it is, a value only in its schema's shape. */
function startAnswer(r: HubResult<unknown>): HubResult<{ authorizeUrl: string; host: string; expiresAt: Instant }> {
  if (!r.ok) return r
  const parsed = StartAnswerSchema.safeParse(r.value)
  if (!parsed.success) return err('internal', 'start_answer')
  return { ok: true, value: { authorizeUrl: parsed.data.authorizeUrl, host: parsed.data.host, expiresAt: { iso: new Date(parsed.data.expiresAtMs).toISOString(), ms: parsed.data.expiresAtMs } } }
}

/** An object's answer read back as the contract's type: a refusal as it is, a value only in its schema's shape. */
function toolsAnswer(r: HubResult<unknown>): HubResult<ConnectionTools> {
  if (!r.ok) return r
  const parsed = ConnectionToolsSchema.safeParse(r.value)
  return parsed.success ? { ok: true, value: parsed.data } : err('internal', 'tools_answer')
}
function revAnswer(r: HubResult<unknown>): HubResult<{ policyRev: number }> {
  if (!r.ok) return r
  const parsed = RevAnswerSchema.safeParse(r.value)
  return parsed.success ? { ok: true, value: parsed.data } : err('internal', 'confirm_answer')
}
const RevAnswerSchema = z.strictObject({ policyRev: z.int().min(1) })
function defaultsAnswer(r: HubResult<unknown>): HubResult<DefaultsApplied> {
  if (!r.ok) return r
  const parsed = DefaultsAppliedSchema.safeParse(r.value)
  return parsed.success ? { ok: true, value: parsed.data } : err('internal', 'defaults_answer')
}

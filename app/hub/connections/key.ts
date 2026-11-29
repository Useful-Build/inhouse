// Path B, an API key (Stage 1 M4-B, N42), and the hand-registered app's id and secret (N40): the `credentialFor` hook for
// keys, the object operation behind route 166, and the one place a refused key turns the connection `needs_key`.
//
// Rules (each with a test in key.test.ts, key.property.test.ts and e2e/api/connections-key.spec.ts; plants in the PR body):
// - The record holds where the key goes (`binding.key`, confirmed at prepare), never the key in the clear: the key is one
//   sealed envelope under field `key`. It is written once, whole, by one synchronous commit, and never read back: no
//   method, route, log line, audit line or error carries it (a refusal is a fixed code or a listed reason).
// - Checked before it is saved (N39, connections/check.ts `runCheck`): a list with the candidate key, then the same list
//   with no credential, which must be refused. A key the server turns away is `connect_refused: credential_rejected` and
//   nothing is written. A replacement is the same: the key in use stays until the new one's own check has passed, and it
//   is saved only while the record is still the one the check read (generation, policy revision, state). Saved: a new
//   generation (N35), `needs_review`, so the tools are confirmed again, as after a new sign-in.
// - A key goes only to `mcp`, the binding's one exact endpoint (class `key`, destinations.ts), through the connection's
//   guarded sender on every hop: never to metadata, an issuer, a login address or a registration address, never
//   redirected, never to a caller's address. The place (header and prefix) is checked again here against the prepare's
//   rules (a header token that is never `Host`, `Content-Length`, `Cookie`, any `Mcp-*`; `Authorization` only with a
//   scheme prefix; no control character in the prefix or the value), so a record that somehow holds another place sends
//   nothing.
// - A call that the server answers 401 ends the key: the envelope is dropped and the connection is `needs_key` ("Needs a
//   new key"), with the same generation (the tools' confirms are kept until a new key is saved). Nothing else turns a key
//   off: a 403 is the tool's own refusal.
// - A built connector's key (N50) is the same envelope. The connector's own code never holds it: the capability attaches it
//   at its host list's place (connector-gate.ts), and the check is the connector's `check()` with the candidate key: it
//   answers `{ ok: true }` for a key that works and `{ ok: false }` for one the service refuses; a throw proves nothing
//   (M4-P2's kit follows this). A call can't tell a revoked key (the connector decides what an answer means), so a built
//   connector's key is never turned `needs_key` by a call. Route 167 (connector-check.ts) runs the same `check()` with the
//   key held: a connector's own `{ ok: false }` ends the key as an address's 401 does ("Needs a new key"); a throw proves nothing.
// - The Admin's right (N40, M4-X's screens): an Admin may give a key only while `adminMaySignIn` is on and the connection
//   waits for one (`waiting_key` or `needs_key`); the Inhouse team may replace a key in any state. The hub decides this in
//   the connection's own object, the same turn it saves, whatever the product checked.
//
// The hand-registered app (`kind: 'client'`, the Inhouse team only, a sign-in connection only): its id and secret go into
// the `client` envelope's `app` slot (oauth/flow.ts `StoredClientsSchema`), beside any dynamic registration, which is kept.
// It is taken only while the connection waits for a login (`waiting_signin` or `sign_in_again`), so it never changes a login
// that works, and it is not checked (only a sign-in can use it: `no_client` or a refused exchange says so then).
//
// DECISION (#798): a disconnect drops the app too. `withoutCredential` (record.ts) sets `client: null`, and that stays. A
// disconnect is the answer to a leaked or doubted credential, and a client secret is one: keeping it behind a "disconnected"
// connection would leave a secret nobody can see or re-read. The cost is one re-entry of an id and secret the Inhouse team
// holds at the provider. A rebind drops it for another reason: it belongs to one issuer.
import { z } from 'zod'
import type { ConnectionActorKind, HubErrorCode, HubResult, ConnectionState } from '../index/contract'
import { err, hubError, ok } from '../index/errors'
import { log } from '../index/log'
import { ConnectionActorSchema, ConnectionCredentialSchema, ConnectionKeyPlaceSchema } from '../index/schemas'
import { open, sameEnvelope, seal } from '../crypto/envelope'
import type { KeyRing } from '../crypto/keyring'
import { EraCache, sdkListTools } from '../connectors/mcp/sdk'
import { mcpUpstream, NO_CLIENTS, storedClients, type StoredClients } from '../oauth/flow'
import { validCredential, type McpCredential } from '../oauth/http'
import { changeCode } from './call'
import { anonymousListing, listingOfSdk, runCheck, type Listing } from './check'
import { validKey } from './connector-gate'
import type { AfterCallContext, CredentialForContext, MethodHookContext, ObjectOpContext } from './hooks'
import { ENVELOPE_CT_MAX, withCredential, type ConnectionRecord } from './record'
import { refuse } from './refusal'
import type { GuardedSend } from './send'
import { endpointWithSettings } from './settings'
import type { ConnectionActor, ConnectionCredential } from '../index/contract'
import { settledAnswer } from '../../shared/rpc-answer'

/** The op route 166 runs as, inside the connection's own object (hooks.ts `objectOps`). */
export const CREDENTIAL_SET = 'credentialSet'

/**
 * The shortest key a built connector takes (#782): the transport refuses an answer that echoes the key by searching it in
 * every form, and a base64 slice shorter than connector-gate.ts `MIN_SLICE` isn't searched, so a very short key could be
 * echoed unseen. Real service keys are far longer. An address's key has no such floor: the server holds it, and no
 * capability of ours reads what it answers beyond the tool's own result.
 */
export const MIN_CONNECTOR_KEY = 16

/** A key's place, as prepare took it (`ConnectionKeyPlaceSchema`): null when the record holds a place it would refuse. */
function placeOf(place: { header: string; prefix: string } | null | undefined): { header: string; prefix: string } | null {
  if (!place) return null
  const parsed = ConnectionKeyPlaceSchema.safeParse(place)
  return parsed.success ? parsed.data : null
}

/** The credential for a key at a place; null when it is not one the adapter would attach. */
export function keyCredential(place: { header: string; prefix: string }, key: string): McpCredential | null {
  if (!validKey(key)) return null
  const credential = { header: place.header, value: `${place.prefix}${key}` }
  return validCredential(credential) ? credential : null
}

const waitsForKey = (r: Pick<ConnectionRecord, 'state'>) => r.state === 'waiting_key' || r.state === 'needs_key'
const waitsForLogin = (r: Pick<ConnectionRecord, 'state'>) => r.state === 'waiting_signin' || r.state === 'sign_in_again'

/** The hub's own Admin rule for a key (N40): only while `adminMaySignIn` is on and the connection waits for a key. */
export function keyActorRefusal(r: Pick<ConnectionRecord, 'adminMaySignIn' | 'state'>, kind: ConnectionActorKind): HubResult<never> | null {
  if (kind === 'inhouse') return null
  return r.adminMaySignIn && waitsForKey(r) ? null : err('invalid_args', 'actor')
}

// ---------- the `credentialFor` hook ----------

/**
 * The key for a call, opened from the record as it is now (a key replaced or re-sealed meanwhile is read, as the
 * sign-in's hook does), with the credential at its place. `keyPlace`: where the caller will attach it (a built
 * connector's own place, connector-gate.ts), else the binding's. `key`: the raw key, for a built connector's capability,
 * which attaches it itself. Never logged or answered.
 */
export async function keyCredentialFor(ctx: CredentialForContext): Promise<HubResult<{ credential: McpCredential; cls: 'key'; key: string }>> {
  const ringResult = await ctx.keyring()
  if (!ringResult.ok) return err('key_unavailable')
  let r = ctx.read() ?? ctx.record
  let key: string | null = null
  for (let attempt = 0; attempt < 2 && key === null; attempt++) {
    r = ctx.read() ?? ctx.record
    if (r.key === null) return err('needs_key')
    const sealed = r.key
    const opened = await open(ringResult.ring, r.accountId, 'key', sealed)
    if (!opened.ok) return err('key_unavailable')
    // Re-read after the await: a replacement or a key rotation that landed meanwhile is read again, never sent stale.
    if (sameEnvelope(ctx.read()?.key ?? null, sealed)) key = opened.plaintext
  }
  if (key === null) return err('connect_stale')
  const place = placeOf(ctx.keyPlace ?? r.binding.key)
  if (place === null) return err('not_configured', 'key_place')
  if (ctx.keyPlace !== undefined && key.length < MIN_CONNECTOR_KEY) return err('internal', 'key')
  const credential = keyCredential(place, key)
  if (credential === null) return err('internal', 'key')
  return ok({ credential, cls: 'key', key })
}

// ---------- a refused key ----------

/** The key is over (the server answered 401 to it): dropped, `needs_key`, the same generation (the confirms are kept). */
export function keyEnded(r: ConnectionRecord, atMs: number): ConnectionRecord {
  return { ...r, key: null, state: 'needs_key', lastError: { code: 'needs_key', atMs } }
}

/**
 * `afterCall`, first: a call that answered `needs_key` with a key in the record that the call started from was refused
 * by the server (the hook itself answers `needs_key` only for a record with no key, and a call that started in a state
 * that waits for one never sends). One synchronous commit under the call's fence; broken fence, nothing written.
 */
export function endKeyAfter(ctx: Pick<AfterCallContext, 'record' | 'result' | 'nowMs' | 'commit'>): void {
  // Only an address's key: a built connector decides itself what its service's answer means, so a call never ends its key.
  if (ctx.record.binding.transport !== 'https') return
  if (ctx.result.ok || ctx.result.error.code !== 'needs_key' || ctx.record.binding.path !== 'key' || ctx.record.key === null) return
  ctx.commit(r => (r.key === null ? r : keyEnded(r, ctx.nowMs)))
}

// ---------- route 166's hub half ----------

const RequestSchema = z.strictObject({ actor: ConnectionActorSchema, credential: ConnectionCredentialSchema })

const staleListing: Listing = { ok: false, passthrough: hubError('connect_stale') }

/** The result a refused check answers: its reason or the fault, nothing a server said. */
type Saved = HubResult<{ state: ConnectionState }>

/** The gateway-side method: one call into the connection's own object, which checks, seals and saves. */
export async function setCredentialMethod(ctx: MethodHookContext, req: { actor: ConnectionActor; accountId: string; credential: ConnectionCredential }): Promise<Saved> {
  const r = await settledAnswer(ctx.deps.object(req.accountId).connectionOp(req.accountId, CREDENTIAL_SET, { actor: req.actor, credential: req.credential }))
  if (!r.ok) return r
  const parsed = z.strictObject({ state: z.enum(['waiting_signin', 'waiting_key', 'needs_review', 'live', 'sign_in_again', 'needs_key', 'unavailable']) }).safeParse(r.value)
  return parsed.success ? ok({ state: parsed.data.state }) : err('internal', 'credential_answer')
}

/** The operation inside the connection's object. */
export async function setCredentialOp(ctx: ObjectOpContext, raw: unknown): Promise<Saved> {
  const parsed = RequestSchema.safeParse(raw)
  if (!parsed.success) return err('invalid_args', 'req')
  const { actor, credential } = parsed.data
  const r0 = ctx.read()
  if (!r0) return err('not_configured')
  // A hand-registered app is the Inhouse team's only (N42); the gateway says so too.
  if (credential.kind === 'client') return actor.kind === 'inhouse' ? setApp(ctx, r0, credential) : err('invalid_args', 'actor')
  return setKey(ctx, r0, actor.kind, credential.key)
}

async function sealingRing(ctx: ObjectOpContext): Promise<HubResult<KeyRing>> {
  const ringResult = await ctx.keyring()
  return ringResult.ok ? ok(ringResult.ring) : err('key_unavailable')
}

/** A key's check, then its save. Nothing is written unless the check passed with the record unmoved. */
async function setKey(ctx: ObjectOpContext, r0: ConnectionRecord, kind: ConnectionActorKind, key: string): Promise<Saved> {
  const b = r0.binding
  if (b.path !== 'key') return err('invalid_args', 'path')
  const denied = keyActorRefusal(r0, kind)
  if (denied) return denied
  // Nothing leaves a paused connection (a check is a request to the server).
  if (r0.paused) return err('paused')
  const fence = { generation: r0.generation, policyRev: r0.policyRev, state: r0.state }
  /** The record is still the one the check read; a pause, a rebind, a disconnect, a remove or a confirm makes it stale. */
  const still = (): boolean => {
    const x = ctx.read()
    return x !== null && !x.paused && changeCode(x, fence) === null
  }
  const ring = await sealingRing(ctx)
  if (!ring.ok) return ring
  // A change that landed while the ring was fetched: stale, before any request.
  if (!still()) return err('connect_stale')

  let checked: HubResult<{ listed: number }>
  if (b.transport === 'connector') {
    // A built connector (N50): its own `check()` makes one harmless authenticated request with the candidate key.
    checked = await checkConnectorKey(ctx, key, () => (still() ? null : 'definition_changed'))
  } else {
    const d = b.destinations
    const place = placeOf(b.key)
    if (d === null || place === null) return err('not_configured', 'key_place')
    const candidate = keyCredential(place, key)
    if (candidate === null) return err('invalid_args', 'key')
    const endpoint = endpointWithSettings(d.mcp, b.settings)
    if (endpoint === null) return refuse('settings_invalid')
    // Every hop stops once the record moves. Both lists ask the endpoint a call asks (the address with a known server's
    // `plain_tools` query, #790) through the connection's bound sender: exact, the key class to that one `mcp` address only.
    const send: GuardedSend = req => ctx.endpointSend({ ...req, lastCheck: () => still() && (req.lastCheck?.() ?? true) })
    const withKey = async (): Promise<Listing> => {
      const out = await sdkListTools({ upstream: mcpUpstream(send, 'key', still), now: ctx.now, eras: new EraCache() }, { endpoint, generation: r0.generation, credential: candidate })
      return still() ? listingOfSdk(out) : staleListing
    }
    const withoutKey = async (): Promise<Listing> => {
      const out = await anonymousListing(send, endpoint, { now: ctx.now })
      return still() ? out : staleListing
    }
    checked = await runCheck({ path: 'key', withCredential: withKey, withoutCredential: withoutKey })
  }
  if (!checked.ok) return checked
  if (!still()) return err('connect_stale')

  const sealed = await seal(ring.value, r0.accountId, 'key', key)
  if (sealed.ct.length > ENVELOPE_CT_MAX) return err('invalid_args', 'key')
  // Saved in one synchronous step, only while nothing moved (the fence): a new generation, `needs_review`.
  const saved = ctx.commit(fence, r => withCredential(r, 'key', sealed, 'needs_review'))
  if (!saved) return err('connect_stale')
  log('signin_grant', { accountId: r0.accountId, code: 'key', generation: saved.generation, kid: sealed.kid, state: saved.state })
  return ok({ state: saved.state })
}

/**
 * A built connector's own `check()` with a key (N50): saving a key (above) and route 167 (connector-check.ts) share it. The
 * kit's contract: `check()` answers `{ ok: true }` for a key that works and `{ ok: false }` for one the service refuses; a
 * throw is a failure to prove either (`unreachable`). Anything else is not proof of a key. The key is under the connector's
 * floor length or isn't a plain key: refused before the connector is asked.
 */
export async function checkConnectorKey(ctx: Pick<ObjectOpContext, 'connectorCheck'>, key: string, lastCheck: () => HubErrorCode | null, onServiceRefused?: () => void): Promise<HubResult<{ listed: number }>> {
  if (!validKey(key) || key.length < MIN_CONNECTOR_KEY) return refuse('credential_rejected')
  if (ctx.connectorCheck === undefined) return err('not_built', 'connector')
  const res = await ctx.connectorCheck(key, lastCheck)
  if (res === null) return err('not_built', 'connector')
  if (!res.ok) return connectorRefusal(res.error.code)
  const verdict = res.value.kind === 'check' ? res.value.result : null
  if (typeof verdict !== 'object' || verdict === null || (verdict as { ok?: unknown }).ok !== true) {
    // `onServiceRefused`: only the connector's own `{ ok: false }`, its word that the service refused this key.
    if (typeof verdict === 'object' && verdict !== null && (verdict as { ok?: unknown }).ok === false) onServiceRefused?.()
    return refuse('credential_rejected')
  }
  return ok({ listed: 0 })
}

/** A built connector's refused `check()` as a listed reason, by the hub's code alone (nothing a connector or a server said). */
function connectorRefusal(code: HubErrorCode): HubResult<never> {
  switch (code) {
    case 'definition_changed':
    case 'paused':
    case 'not_configured':
      return err('connect_stale')
    case 'needs_key':
      return refuse('credential_rejected')
    case 'rate_limited':
      return refuse('rate_limited')
    case 'result_too_large':
      return refuse('answer_too_large')
    case 'invalid_args':
      return refuse('destination_refused')
    // The connector threw, ran out its deadline or was refused at the capability: the service wasn't proven either way.
    case 'upstream_unavailable':
      return refuse('unreachable')
    default:
      return err(code === 'internal' ? 'internal' : 'upstream_rejected')
  }
}

/** The hand-registered app: sealed beside any registration, saved while the connection waits for a login. */
async function setApp(ctx: ObjectOpContext, r0: ConnectionRecord, app: Extract<ConnectionCredential, { kind: 'client' }>): Promise<Saved> {
  const b = r0.binding
  if (b.transport !== 'https' || b.path !== 'signin') return err('invalid_args', 'path')
  if (!waitsForLogin(r0)) return err('invalid_args', 'state')
  const ringResult = await sealingRing(ctx)
  if (!ringResult.ok) return ringResult
  const held: StoredClients | null = r0.client === null ? NO_CLIENTS : await storedClients(ringResult.value, r0)
  if (held === null) return err('key_unavailable')
  const next: StoredClients = { v: 1, registered: held.registered, app: { clientId: app.clientId, clientSecret: app.clientSecret } }
  const sealed = await seal(ringResult.value, r0.accountId, 'client', JSON.stringify(next))
  if (sealed.ct.length > ENVELOPE_CT_MAX) return err('invalid_args', 'client')
  const fence = { generation: r0.generation, policyRev: r0.policyRev, state: r0.state }
  // Held to the record the registration was read from: a login that finished, a disconnect or a rebind meanwhile wins.
  const saved = ctx.commit(fence, r => (sameEnvelope(r.client, r0.client) ? withCredential(r, 'client', sealed, r.state) : r))
  if (!saved || saved.client !== sealed) return err('connect_stale')
  log('signin_grant', { accountId: r0.accountId, code: 'client', generation: saved.generation, kid: sealed.kid, state: saved.state })
  return ok({ state: saved.state })
}

// The connection methods of ConnectGateway, as plain functions over the connection objects and the
// index, so the Node project tests them without workerd. oauth/gateway.ts re-exports them; oauth/entry.ts is the
// WorkerEntrypoint over them.
// - `scope.kind` must be `server` on every method (the runner's `run` scope is refused before anything is read).
// - Every request is parsed strictly (index/schemas.ts), its actor an Admin. Who may call which method
//   is the product's access matrix; the hub takes either actor on every method, but a personal connection's own object
//   answers its owner only (record.ts `mayUse`): to another Admin it is not there. Remove is the one exception (it only
//   takes away), so a brand can always clear a connection whose owner left.
// - A personal connection is the actor's own (`personal`): its record holds the actor as `owner`.
// - Prepare writes the record, then the index; remove tombstones the record, then takes the index entry out (index.ts).
// - Detect, confirm, the defaults and the other methods below delegate to `hooks.ts`'s `methodHooks`.
// - Every object answer is read through `settledAnswer` (copied as plain data and released).
import type {
  ApplyDefaultsRequest, CallerScope, ConfirmToolsRequest, ConnectionActor, ConnectionChecked, ConnectionCredential, ConnectionIconAnswer, ConnectionListEntry, ConnectionState, ConnectionSummary, ConnectionTools,
  ConnectionView, DefaultsApplied, DetectResult, HubResult, Instant, PrepareConnectionRequest, UpdateConnectionRequest, ListWriteToolsResult,
  ListToolsRequest,
} from '../index/contract'
import { CONNECTION_CAPS, SYNC_JOB } from '../index/contract'
import { err, ok } from '../index/errors'
import { log } from '../index/log'
import {
  ApplyDefaultsRequestSchema, CallerScopeSchema, ConfirmToolsRequestSchema, ConnectionIconRequestSchema, ConnectionRefRequestSchema, DetectRequestSchema, ListConnectionsOptionsSchema, ListToolsRequestSchema, PrepareConnectionRequestSchema,
  SetCredentialRequestSchema, SetTrustedRequestSchema, UpdateConnectionRequestSchema,
} from '../index/schemas'
import type { Registry } from '../registry/registry'
import { settledAnswer } from '../../shared/rpc-answer'
import { bindingRefusal, type ResolvePublic } from './destinations'
import { loadManifests, manifestFor, requiresSignIn } from '../connectors/mcp/manifests/index'
import type { BuiltConnector } from './connector-gate'
import type { GuardedSend } from './send'
import type { MethodHooks } from './hooks'
import type { IndexAdd, IndexEntry } from './index'
import { RECOVER_CHANGED } from './recover'
import { EVICT_CLOSED, EvictAnswerSchema, neverConnectedAtClosed } from './evict'
import { serverScope } from '../index/schemas'

/** A connection's own SignIn object, as the gateway calls it. */
export type ConnectionObjectStub = {
  prepareConnection(req: { accountId: string; slug: string; binding: PrepareConnectionRequest['binding']; memberId: string; personal?: boolean; rebind?: { generation: number } }): Promise<HubResult<{ view: ConnectionView; fresh: boolean }>>
  /** `as`: who asks; a personal connection answers its owner only (record.ts `mayUse`). */
  getConnection(accountId: string, as?: string): Promise<HubResult<ConnectionView>>
  updateConnection(req: { accountId: string; ifRev: number; settings?: Record<string, string>; as?: string }): Promise<HubResult<ConnectionView>>
  removeConnection(accountId: string): Promise<HubResult<{ revoked: boolean; generation: number }>>
  markListed(accountId: string, generation: number): Promise<HubResult<{ listed: boolean }>>
  abandonConnection(accountId: string, generation: number): Promise<HubResult<{ abandoned: boolean }>>
  connectionSummary(accountId: string): Promise<HubResult<ConnectionSummary>>
  reencrypt(accountId: string): Promise<HubResult<{ kid: string; changed: boolean }>>
  /**
   * An operation a later package runs inside the object (hooks.ts `objectOps`), acting for `as` (a run's acting member,
   * or the Admin who manages): on a personal connection, its owner only (record.ts `mayUse`).
   */
  connectionOp(accountId: string, op: string, req: unknown, as?: string): Promise<HubResult<unknown>>
}

/** The `__connections__` object. */
export type IndexStub = {
  indexAdd(entry: { accountId: string; slug: string; generation: number }): Promise<HubResult<IndexAdd>>
  indexRemove(accountId: string, upTo: number | null): Promise<HubResult<{ removed: boolean }>>
  indexList(): Promise<HubResult<IndexEntry[]>>
}

export type ConnectionGatewayDeps = {
  registry: Registry
  object(accountId: string): ConnectionObjectStub
  index(): IndexStub
  hooks: MethodHooks
  /** The built connectors this deployment carries (connector.ts `builtConnector`, plus the test build's). Absent: none. */
  connectors?: { find(id: string): BuiltConnector | null; forHost(host: string): BuiltConnector | null }
  /**
   * The guarded sender (send.ts) with no binding, for a gateway-side hook's own requests (detect's): no credential,
   * a public https address, no redirect followed. Never the raw upstream.
   */
  send: GuardedSend
  /** The DNS half of the address check (destinations.ts). */
  resolvePublic: ResolvePublic
  /** The hub's `CONNECT_REDIRECT_URI`, raw (oauth/flow.ts `returnAddress` validates it), for detect's answer. Absent: none. */
  connectReturn?: () => unknown
  /** The policies this deployment turns on (manifests/index.ts `enabledPolicies`), for detect's scopes. Absent: none. */
  policies?: () => Promise<readonly string[]> | readonly string[]
}

/** The scope, then the request's shape (its actor included), in that order. */
function refusal<T>(scope: unknown, schema: { safeParse(v: unknown): { success: true; data: T } | { success: false } }, req: unknown): { ok: false; error: HubResult<never> } | { ok: true; req: T } {
  if (!serverScope(scope)) return { ok: false, error: err('invalid_args', 'scope') }
  const parsed = schema.safeParse(req)
  if (!parsed.success) return { ok: false, error: err('invalid_args', 'req') }
  return { ok: true, req: parsed.data }
}

/** A compiled connector's id or account names the slug (the reserved slugs; the schema holds the hub's own names). */
const reservedByRegistry = (registry: Registry, slug: string) => registry.modules.some(m => m.id === slug || m.accountId === slug || m.accountId.split(':')[0] === slug)

/** A compiled tool's name starts with the slug: a connection's `<slug>_<tool>` could take it, and the lists would drop it. */
const startsCompiledName = (registry: Registry, slug: string) => [...registry.tools.keys()].some(name => name.startsWith(`${slug}_`))

/** Route 161: the record (a new generation, untrusted, no credential), then the index. */
export async function prepareConnection(deps: ConnectionGatewayDeps, scope: CallerScope, req: PrepareConnectionRequest): Promise<HubResult<ConnectionView>> {
  const r = refusal(scope, PrepareConnectionRequestSchema, req)
  if (!r.ok) return r.error
  const { slug, binding, actor, personal, rebind } = r.req
  // A rebind is a connection that already holds its slug, so it stays repairable.
  if (reservedByRegistry(deps.registry, slug) || (rebind === undefined && startsCompiledName(deps.registry, slug))) return err('invalid_args', 'slug')
  if (binding.transport === 'connector') {
    // A built connector: only one this deployment carries (its hosts and key place are its own reviewed config, so
    // the request names the id and nothing else), so nothing records a binding the hub can't call or check.
    if (deps.connectors === undefined || deps.connectors.find(binding.connector) === null) return err('not_built', 'connector')
    if (Object.keys(binding.settings).length > 0) return err('invalid_args', 'settings')
  } else {
    if ((binding.path === 'key') !== (binding.key !== undefined)) return err('invalid_args', 'key')
    const bad = bindingRefusal(binding.destinations)
    if (bad) return err('invalid_args', `destination_${bad.refusal}`)
    // A reviewed server whose manifest pins workspace or OAuth scopes (Slack, Xero) must sign in, never accept a bearer key.
    if (binding.path === 'key' && requiresSignIn(manifestFor(binding.destinations.mcp, await loadManifests()))) return err('invalid_args', 'key_not_allowed')
  }
  const accountId = `mcp:${slug}`
  // A soft check first, so a full brand writes nothing; the index's own transaction is the hard one.
  const listed = await settledAnswer(deps.index().indexList())
  if (!listed.ok) return listed
  const full = (entries: IndexEntry[]) => entries.length >= CONNECTION_CAPS.perBrand && !entries.some(e => e.accountId === accountId)
  if (full(listed.value)) {
    const evicted = await evictClosed(deps, scope)
    if (!evicted.ok) return evicted
    // Read again, not counted down: an overlapping prepare may have made the room.
    const now = await settledAnswer(deps.index().indexList())
    if (!now.ok) return now
    if (full(now.value)) return err('invalid_args', 'connections_cap')
  }
  const object = deps.object(accountId)
  const prepared = await settledAnswer(object.prepareConnection({ accountId, slug, binding, memberId: actor.memberId, ...(personal === true ? { personal: true } : {}), ...(rebind !== undefined ? { rebind } : {}) }))
  if (!prepared.ok) return prepared
  const generation = prepared.value.view.generation
  const added = await settledAnswer(deps.index().indexAdd({ accountId, slug, generation }))
  if (!added.ok) return added
  if (added.value === 'cap') {
    // Never listed, never credentialed: abandoned, so the slug may be prepared again later (its generation continues).
    // Then, as a remove does (tombstone, then unlist), any entry another prepare's stale branch added for this
    // generation is taken out, up to it: the tombstone is at generation + 1 and a newer live record starts past that, so
    // no live listed record's entry can go.
    const abandoned = await settledAnswer(object.abandonConnection(accountId, generation))
    if (!abandoned.ok) return abandoned
    if (abandoned.value.abandoned) {
      const unlisted = await settledAnswer(deps.index().indexRemove(accountId, generation))
      if (!unlisted.ok) return unlisted
    }
    return err('invalid_args', 'connections_cap')
  }
  // THE INVARIANT (index.ts): every live record marked `listed` has an index entry at least the generation that first
  // marked it listed (a disconnect or a credential change moves the record on and keeps it listed, while the entry stays
  // at the older generation), and the index never loses a live record's entry. Two rules hold it:
  // - a generation is marked listed only after `indexAdd` at that generation answered `added` or `present` (an add keeps
  //   the newer generation), so the entry is at or past it before the mark;
  // - `indexRemove(upTo)` takes an entry out only up to the highest generation the remover itself indexed or saw, so it
  //   can't take out an entry a newer generation raised.
  // This prepare indexed `generation` above; marking it makes the record usable and safe from the cap's abandon.
  const marked = await settledAnswer(object.markListed(accountId, generation))
  if (!marked.ok) return marked
  if (marked.value.listed) return ok({ ...prepared.value.view })
  return settleMovedRecord(deps, object, accountId, slug, generation, actor.memberId)
}

/**
 * At the cap: removes every listed connection that never connected at a server the catalog has closed since (evict.ts).
 * Each one's own object decides, at the generation read here; then its index entry goes, up to the tombstone's generation
 * as in a remove, so a newer prepare's entry stays. One that can't be read or asked keeps its slot.
 */
async function evictClosed(deps: ConnectionGatewayDeps, scope: CallerScope): Promise<HubResult<null>> {
  const listed = await listConnections(deps, scope)
  if (!listed.ok) return listed
  for (const c of listed.value) {
    if ('unreadable' in c || !neverConnectedAtClosed(c)) continue
    const { accountId } = c
    // As its owner: a personal connection's object answers nobody else, and any Admin may remove one (`removeConnection`).
    let asked: HubResult<unknown>
    try {
      asked = await settledAnswer(deps.object(accountId).connectionOp(accountId, EVICT_CLOSED, { generation: c.generation }, c.owner ?? undefined))
    } catch {
      asked = err('internal')
    }
    if (!asked.ok) {
      log('hub_internal', { accountId, code: `connection_evict_${asked.error.code}` })
      continue
    }
    const { removedAt } = EvictAnswerSchema.parse(asked.value)
    if (removedAt === null) continue
    const unlisted = await settledAnswer(deps.index().indexRemove(accountId, removedAt))
    if (!unlisted.ok) return unlisted
    log('hub_internal', { accountId, code: 'connection_evicted_closed', generation: removedAt })
  }
  return ok(null)
}

/** How many times the stale branch follows a record that keeps moving before it answers stale and leaves it as it is. */
const SETTLE_TRIES = 3

/**
 * The record moved after this prepare wrote it (a disconnect, a credential change, an abandon and a newer prepare, a
 * remove). Gone (`unknown_tool`): this prepare's listing goes, up to the highest generation it indexed (a record that
 * comes back after that is a newer prepare's, past the tombstone, so its entry stays). Any other refusal is answered as
 * it is, and nothing is unlisted. Live at generation g: index g first, then mark g listed; on `cap`, nothing is marked.
 * The prepare answers stale either way: the caller reads the connection again.
 */
async function settleMovedRecord(deps: ConnectionGatewayDeps, object: ConnectionObjectStub, accountId: string, slug: string, generation: number, as: string): Promise<HubResult<never>> {
  /** The highest generation this prepare has indexed: its own, then each moved record's it added. */
  let upTo = generation
  for (let attempt = 0; attempt < SETTLE_TRIES; attempt++) {
    const now = await settledAnswer(object.getConnection(accountId, as))
    if (!now.ok) {
      if (now.error.code !== 'unknown_tool') return now
      const unlisted = await settledAnswer(deps.index().indexRemove(accountId, upTo))
      if (!unlisted.ok) return unlisted
      return err('connect_stale', 'removed')
    }
    const g = now.value.generation
    const added = await settledAnswer(deps.index().indexAdd({ accountId, slug, generation: g }))
    if (!added.ok) return added
    if (added.value === 'cap') return err('connect_stale', 'connections_cap')
    upTo = Math.max(upTo, g)
    const marked = await settledAnswer(object.markListed(accountId, g))
    if (!marked.ok) return marked
    if (marked.value.listed) return err('connect_stale', 'generation')
  }
  // Out of tries: the last pass may have re-added an entry for a record a whole remove took out meanwhile, so the record
  // is read once more. Gone: unlisted up to the highest generation indexed. Another refusal: answered as it is.
  const last = await settledAnswer(object.getConnection(accountId, as))
  if (!last.ok) {
    if (last.error.code !== 'unknown_tool') return last
    const unlisted = await settledAnswer(deps.index().indexRemove(accountId, upTo))
    if (!unlisted.ok) return unlisted
    return err('connect_stale', 'removed')
  }
  log('hub_internal', { accountId, code: 'connection_kept_moving' })
  return err('connect_stale', 'generation')
}

/** Route 162. */
export async function getConnection(deps: ConnectionGatewayDeps, scope: CallerScope, req: { actor: ConnectionActor; accountId: string }): Promise<HubResult<ConnectionView>> {
  const r = refusal(scope, ConnectionRefRequestSchema, req)
  if (!r.ok) return r.error
  return settledAnswer(deps.object(r.req.accountId).getConnection(r.req.accountId, r.req.actor.memberId))
}

/** Route 163: the settings, against the `policyRev` last read. */
export async function updateConnection(deps: ConnectionGatewayDeps, scope: CallerScope, req: UpdateConnectionRequest): Promise<HubResult<ConnectionView>> {
  const r = refusal(scope, UpdateConnectionRequestSchema, req)
  if (!r.ok) return r.error
  const { accountId, ifRev, settings, actor } = r.req
  return settledAnswer(deps.object(accountId).updateConnection({ accountId, ifRev, ...(settings !== undefined ? { settings } : {}), as: actor.memberId }))
}

/**
 * Route 171: revokes what it can and tombstones the record, then takes the index entry out. Any Admin, a personal
 * connection's included: a remove only takes away (no read, no call, no credential), and a connection whose owner left
 * must still be removable.
 */
export async function removeConnection(deps: ConnectionGatewayDeps, scope: CallerScope, req: { actor: ConnectionActor; accountId: string }): Promise<HubResult<{ revoked: boolean; generation: number }>> {
  const r = refusal(scope, ConnectionRefRequestSchema, req)
  if (!r.ok) return r.error
  return removeOne(deps, r.req.accountId)
}

async function removeOne(deps: ConnectionGatewayDeps, accountId: string): Promise<HubResult<{ revoked: boolean; generation: number }>> {
  // What the index lists for it before the object is asked (for an object that turns out to hold nothing).
  const before = await settledAnswer(deps.index().indexList())
  if (!before.ok) return before
  const entry = before.value.find(e => e.accountId === accountId) ?? null
  const removed = await settledAnswer(deps.object(accountId).removeConnection(accountId))
  if (!removed.ok) return removed
  let upTo: number | null
  if (removed.value.generation > 0) {
    // The object holds a `removed` tombstone now: every entry the removed connection listed goes (each is at or below
    // its generation), never a newer prepare's of the same slug (that starts past the tombstone).
    upTo = removed.value.generation
  } else if (entry !== null) {
    // An entry whose object holds nothing (a lost object): only that entry, never a newer prepare's.
    upTo = entry.generation
  } else {
    // Never prepared and not listed: nothing to do, and the slug stays free.
    return ok({ revoked: true, generation: 0 })
  }
  const unlisted = await settledAnswer(deps.index().indexRemove(accountId, upTo))
  if (!unlisted.ok) return unlisted
  if (removed.value.generation === 0) {
    const relisted = await relist(deps, accountId)
    if (!relisted.ok) return relisted
  }
  return ok({ revoked: removed.value.revoked, generation: removed.value.generation })
}

/**
 * After unlisting a lost object's entry: a prepare that ran since the object answered merged into that entry, so it went
 * too. The record is read after the unlisting (a prepare that writes later than this read also indexes later, so it adds
 * its own entry) and put back. No owner check: the Admin removing may not own the newer personal connection.
 */
async function relist(deps: ConnectionGatewayDeps, accountId: string): Promise<HubResult<null>> {
  const now = await settledAnswer(deps.object(accountId).connectionSummary(accountId))
  if (!now.ok) return now.error.code === 'unknown_tool' ? ok(null) : now
  const added = await settledAnswer(deps.index().indexAdd({ accountId, slug: accountId.slice('mcp:'.length), generation: now.value.generation }))
  if (!added.ok) return added
  if (added.value === 'cap') log('hub_internal', { accountId, code: 'connection_unlisted_at_cap' })
  return ok(null)
}

/**
 * The sync's read: every listed connection's summary, the objects asked at once. A connection whose object holds no
 * record (`unknown_tool`: a remove that tombstoned it before taking its index entry out) is left out, as it is gone. One
 * whose object answered anything else, or threw, is named as `unreadable` with the code, never dropped: the product
 * can't tell a silent gap from "gone" and would tombstone it. On the sync's read only (`tool_connections.sync`: beside a
 * turn's start and on the sweep, never in a turn's way), one waiting for review or holding a `changed` or an `added` tool
 * (in use, not hidden) is first asked to list again, which its object does only when a list would change that tool
 * (recover.ts), and read after; that list failing changes nothing here (the summary is read either way). Every other reader, the prompt's
 * included, takes the summary as it is, so a slow server never holds a turn up.
 *
 * `options.only`: one connection, for a route that just changed it. Its summary is asked beside the index rather than
 * after it, since each object call crosses to wherever the objects live; the summary counts only when the index lists
 * it, exactly as the full read would have answered for that connection, and no other object is asked.
 */
export async function listConnections(deps: ConnectionGatewayDeps, scope: CallerScope, options?: { only?: string }): Promise<HubResult<ConnectionListEntry[]>> {
  if (!serverScope(scope)) return err('invalid_args', 'scope')
  const parsed = ListConnectionsOptionsSchema.safeParse(options ?? {})
  if (!parsed.success) return err('invalid_args', 'options')
  const only = parsed.data.only
  const recovers = scope.kind === 'server' && scope.job === SYNC_JOB
  const summaryOf = async (accountId: string): Promise<HubResult<ConnectionSummary>> => settledAnswer(deps.object(accountId).connectionSummary(accountId))
  const read = async (accountId: string, asked: Promise<HubResult<ConnectionSummary>>): Promise<ConnectionListEntry | null> => {
    try {
      const s = await asked
      if (recovers && s.ok && (s.value.state === 'needs_review' || s.value.tools.some(t => t.hidden === 'changed' || (t.added === true && t.hidden === null)))) {
        const again = await recoveredSummary(deps.object(accountId), accountId, s.value.owner)
        if (again !== null) return again
      }
      if (s.ok) return s.value
      if (s.error.code === 'unknown_tool') return null
      log('hub_internal', { accountId, code: `connection_unreadable_${s.error.code}` })
      return { accountId, unreadable: s.error.code }
    } catch {
      log('hub_internal', { accountId, code: 'connection_unreadable_internal' })
      return { accountId, unreadable: 'internal' }
    }
  }
  if (only !== undefined) {
    const early = summaryOf(only)
    // Settled here, so an answer the index makes unused can never reject unhandled.
    early.catch(() => {})
    const listed = await settledAnswer(deps.index().indexList())
    if (!listed.ok) return listed
    if (!listed.value.some(e => e.accountId === only)) return ok([])
    const entry = await read(only, early)
    return ok(entry === null ? [] : [entry])
  }
  const listed = await settledAnswer(deps.index().indexList())
  if (!listed.ok) return listed
  const out = await Promise.all(listed.value.map(e => read(e.accountId, summaryOf(e.accountId))))
  return ok(out.filter((e): e is ConnectionListEntry => e !== null))
}

/**
 * A connection's summary after its recovery list (`listConnections`), or null when nothing was stored: the summary
 * read before stands. A failure is logged by its code and never makes the connection unreadable. The recovery answers
 * the summary it stored (recover.ts), so no second call crosses to the object.
 */
async function recoveredSummary(object: ConnectionObjectStub, accountId: string, owner: string | null): Promise<ConnectionSummary | null> {
  try {
    const recovered = await settledAnswer(object.connectionOp(accountId, RECOVER_CHANGED, {}, owner ?? undefined))
    if (!recovered.ok) {
      log('hub_internal', { accountId, code: `connection_recover_${recovered.error.code}` })
      return null
    }
    const value = recovered.value as { refreshed: boolean; summary?: ConnectionSummary }
    if (!value.refreshed) return null
    return value.summary ?? null
  } catch {
    log('hub_internal', { accountId, code: 'connection_recover_internal' })
    return null
  }
}

// ---- Each method here (contract.ts names it) delegates to its hook ----

export async function detectConnection(deps: ConnectionGatewayDeps, scope: CallerScope, req: { actor: ConnectionActor; url: string }): Promise<HubResult<DetectResult>> {
  const r = refusal(scope, DetectRequestSchema, req)
  return r.ok ? deps.hooks.detectConnection({ deps }, r.req) : r.error
}

export async function setTrusted(deps: ConnectionGatewayDeps, scope: CallerScope, req: { actor: ConnectionActor; accountId: string; trusted: boolean; ifRev: number }): Promise<HubResult<{ trusted: boolean; policyRev: number }>> {
  const r = refusal(scope, SetTrustedRequestSchema, req)
  return r.ok ? deps.hooks.setTrusted({ deps }, r.req) : r.error
}

export async function startConnectionSignIn(deps: ConnectionGatewayDeps, scope: CallerScope, req: { actor: ConnectionActor; accountId: string }): Promise<HubResult<{ authorizeUrl: string; host: string; expiresAt: Instant }>> {
  const r = refusal(scope, ConnectionRefRequestSchema, req)
  return r.ok ? deps.hooks.startConnectionSignIn({ deps }, r.req) : r.error
}

export async function setConnectionCredential(deps: ConnectionGatewayDeps, scope: CallerScope, req: { actor: ConnectionActor; accountId: string; credential: ConnectionCredential }): Promise<HubResult<{ state: ConnectionState }>> {
  const r = refusal(scope, SetCredentialRequestSchema, req)
  if (!r.ok) return r.error
  return deps.hooks.setConnectionCredential({ deps }, r.req)
}

export async function checkConnection(deps: ConnectionGatewayDeps, scope: CallerScope, req: { actor: ConnectionActor; accountId: string }): Promise<HubResult<ConnectionChecked>> {
  const r = refusal(scope, ConnectionRefRequestSchema, req)
  return r.ok ? deps.hooks.checkConnection({ deps }, r.req) : r.error
}

export async function listConnectionTools(deps: ConnectionGatewayDeps, scope: CallerScope, req: ListToolsRequest): Promise<HubResult<ConnectionTools>> {
  const r = refusal(scope, ListToolsRequestSchema, req)
  return r.ok ? deps.hooks.listConnectionTools({ deps }, r.req) : r.error
}

export async function confirmConnectionTools(deps: ConnectionGatewayDeps, scope: CallerScope, req: ConfirmToolsRequest): Promise<HubResult<{ policyRev: number }>> {
  const r = refusal(scope, ConfirmToolsRequestSchema, req)
  return r.ok ? deps.hooks.confirmConnectionTools({ deps }, r.req) : r.error
}

export async function applyConnectionDefaults(deps: ConnectionGatewayDeps, scope: CallerScope, req: ApplyDefaultsRequest): Promise<HubResult<DefaultsApplied>> {
  const r = refusal(scope, ApplyDefaultsRequestSchema, req)
  return r.ok ? deps.hooks.applyConnectionDefaults({ deps }, r.req) : r.error
}

/** The tool's own icon fetched when due (connections/icon.ts), in the background: no person waits on it. */
export async function refreshConnectionIcon(deps: ConnectionGatewayDeps, scope: CallerScope, req: { actor: ConnectionActor; accountId: string }): Promise<HubResult<{ refreshed: boolean; icon: string | null }>> {
  const r = refusal(scope, ConnectionRefRequestSchema, req)
  return r.ok ? deps.hooks.refreshConnectionIcon({ deps }, r.req) : r.error
}

/** The kept icon by its hash (connections/icon.ts), for the product's icon route. */
export async function connectionIcon(deps: ConnectionGatewayDeps, scope: CallerScope, req: { actor: ConnectionActor; accountId: string; hash: string }): Promise<HubResult<ConnectionIconAnswer>> {
  const r = refusal(scope, ConnectionIconRequestSchema, req)
  return r.ok ? deps.hooks.connectionIcon({ deps }, r.req) : r.error
}

/**
 * Every confirmed `write` tool of every live, unpaused connection the scope's `actingMemberId` may use
 * (`methodHooks.listWriteTools`): a personal connection's for its owner only; with none, everyone's only.
 * `options.only`: one connection's, no other object asked.
 */
export async function listWriteTools(deps: ConnectionGatewayDeps, scope: CallerScope, options?: { only?: string }): Promise<ListWriteToolsResult> {
  const parsed = CallerScopeSchema.safeParse(scope)
  if (!parsed.success || parsed.data.kind !== 'server') return err('invalid_args', 'scope')
  const opts = ListConnectionsOptionsSchema.safeParse(options ?? {})
  if (!opts.success) return err('invalid_args', 'options')
  return deps.hooks.listWriteTools({ deps }, parsed.data.actingMemberId, opts.data.only)
}

// ---- The walks of the index (ServerGateway, index/index.ts) ----

/** Key rotation: every listed connection's envelopes re-sealed under the current key. One failure doesn't stop the walk. */
export async function reencryptConnections(deps: ConnectionGatewayDeps, scope: CallerScope): Promise<HubResult<{ accountId: string; kid: string | null; changed: boolean; code: string | null }[]>> {
  if (!serverScope(scope)) return err('invalid_args', 'scope')
  const listed = await settledAnswer(deps.index().indexList())
  if (!listed.ok) return listed
  const out: { accountId: string; kid: string | null; changed: boolean; code: string | null }[] = []
  for (const e of listed.value) {
    // Every listed connection is tried: a refusal or a thrown call is that row's code, never the end of the walk.
    const r = await walkStep(e.accountId, 'reencrypt', () => settledAnswer(deps.object(e.accountId).reencrypt(e.accountId)))
    out.push(r.ok ? { accountId: e.accountId, kid: r.value.kid, changed: r.value.changed, code: null } : { accountId: e.accountId, kid: null, changed: false, code: r.error.code })
  }
  return ok(out)
}

/** Teardown: every listed connection removed (revoked where it can be, tombstoned, unlisted). One failure doesn't stop it. */
export async function teardownConnections(deps: ConnectionGatewayDeps, scope: CallerScope): Promise<HubResult<{ accountId: string; revoked: boolean; code: string | null }[]>> {
  if (!serverScope(scope)) return err('invalid_args', 'scope')
  const listed = await settledAnswer(deps.index().indexList())
  if (!listed.ok) return listed
  const out: { accountId: string; revoked: boolean; code: string | null }[] = []
  for (const e of listed.value) {
    const r = await walkStep(e.accountId, 'teardown', () => removeOne(deps, e.accountId))
    out.push(r.ok ? { accountId: e.accountId, revoked: r.value.revoked, code: null } : { accountId: e.accountId, revoked: false, code: r.error.code })
  }
  return ok(out)
}

/** One connection's step of a walk: a thrown call becomes that row's `internal`, logged, and the walk goes on. */
async function walkStep<T>(accountId: string, walk: 'reencrypt' | 'teardown', step: () => Promise<HubResult<T>>): Promise<HubResult<T>> {
  try {
    const r = await step()
    if (!r.ok) log('hub_internal', { accountId, code: `${walk}_${r.error.code}` })
    return r
  } catch {
    log('hub_internal', { accountId, code: `${walk}_internal` })
    return err('internal')
  }
}

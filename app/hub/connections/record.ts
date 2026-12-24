// A connection's record: version 4, `kind: 'mcp_runtime'`, one per `mcp:<slug>` SignIn object,
// under the object's one `record` key. The hub's record is the truth for everything the hub enforces; the product's D1
// copy is never an input to a decision.
//
// Rules this module keeps (the SignIn core writes through `checkRecord` only):
// - A record is written whole, by one put: every field below is present on every write (the strict schema), but the
//   optional `workspace`, which only a pinned server's first sign-in sets.
// - `stepUp` remembers the scopes a server refused a call for (a 403 `insufficient_scope`), so the next sign-in asks
//   for them too; a person still signs in again for them. A changed binding drops it (another server's scopes).
// - `generation` is new on prepare and on any binding or credential change, and never reused after a remove: a remove
//   leaves a tombstone past the last generation, and a prepare of that slug again starts after it (contract.ts), so no
//   confirm, approval or pinned write of the removed connection holds for the new one. It is the credential and in-flight
//   fence: a call, a sign-in or a write pinned to an older one never goes.
// - A tool's confirm holds for the connection's life (`confirmHolds`): a record's tools are only ever its own (a remove
//   leaves a tombstone, a prepare starts empty), so a new sign-in, a new key, a disconnect and new sign-in details keep
//   every tool's mode. Only a remove, then a new connect, starts the reviews afresh.
// - `policyRev` only rises: a confirm, a trust flip, pause or a settings change. Where each change landed is kept beside
//   it, stamped by the one put (`withRevs`): `sharedRev` for trust, pause and the settings, and each tool's `rev` for its
//   own mode and confirm. A write pinned to an older `policyRev` still goes when neither moved since (`pinHolds`), so a
//   change to one tool never refuses another tool's held write, and neither does Always allow on its own tool
//   (`onlyLoosened`). Absent (a record stored before them): the change is
//   taken to be at `policyRev` now, which refuses every older pin, as before. A hub from before them still reads such a
//   record (pins compare `policyRev` exactly) but refuses to write it (the strict schema) until it rolls forward.
// - A changed binding is new sign-in details for the same server (signin/core-connections.ts `#rebind`): it drops every
//   credential (a key, a sign-in's tokens, a client) and keeps the confirms. Another server is never a changed binding
//   (`transition` refuses it): it is a new connection, which starts empty.
// - A pinned `workspace` (Slack's team, manifests/types.ts `pinTeam`) is set by the first sign-in and never changes.
// - The caps (CONNECTION_CAPS): 500 tools in a snapshot and 2 MiB of their JSON; every stored tool may be confirmed. The
//   index holds the 20 a brand.
// - Version 4 adds the tool mode `ask` (Ask each time) and makes `write` mean On (decision 0033). A version 3 record or
//   tombstone is read as version 4 (`upgraded`) and written back as 4 on its next write. A version 3 `write` was
//   confirmed when every call asked, so it reads as `ask`: no Admin chose On for it, and On is only ever their choice. A hub rolled back to before
//   version 4 doesn't recognise a version 4 record, so that connection is unavailable until the hub rolls forward (fails
//   closed).
// - `icon` (optional, absent on older records): the tool's own icon or that none was found, and when (icon-fetch.ts fetches
//   it, icon.ts keeps it). A new sign-in or key keeps it; a rebind to another address drops it. Cosmetic only: nothing
//   decides on it. A hub from before it refuses to write such a record (the strict schema), as for `owner` below.
// - A personal connection's record holds its `owner` (a member id; never in the account id, whose grammar a member id
//   doesn't fit). It is set at prepare and never changes or goes (checkTransition). Absent: everyone's. A hub from before
//   `owner` refuses such a record (the strict schema), so it is unavailable there, never everyone's (fails closed).
import { z } from 'zod'
import type {
  ConnectionBindingInput, ConnectionDestinations, ConnectionEra, ConnectionKeyPlace, ConnectionListFreshness, ConnectionPath, ConnectionState,
  ConnectionSummary, ConnectionToolHidden, ConnectionToolMode, ConnectionTransport, ConnectionView, HubErrorCode, ToolRefusal,
} from '../index/contract'
import { CONNECTION_CAPS } from '../index/contract'
import type { Envelope } from '../crypto/envelope'
import { bindingRefusal, hrefOf } from './destinations'
import { ICON_TYPES, type IconType } from './icon-fetch'
import { knownLogoForEndpoint } from '../../shared/known-logo'
import { MAX_SCOPES, SCOPE_TOKEN, scopeTokens } from '../oauth/http'
import {
  CONNECTION_ACCOUNT_ID, CONNECTION_SLUG, ConnectionDestinationsSchema, ConnectionEraSchema, ConnectionListFreshnessSchema, ConnectionPathSchema,
  ConnectionStateSchema, ConnectionToolHiddenSchema, ConnectionToolModeSchema, ConnectionTransportSchema, HubErrorCodeSchema, HUB_TOOL_NAME,
  MemberIdSchema, ServerToolNameSchema, ToolRefusalSchema, TOOL_TEXT_MAX,
} from '../index/schemas'

/** What the hub reaches and how. Settings are policy, not binding: a settings change bumps `policyRev` only. */
export type ConnectionBinding = {
  transport: ConnectionTransport
  path: ConnectionPath
  /** A built connector's id (`transport: 'connector'`), else null. */
  connector: string | null
  /** An address's destinations, by purpose, each exact; null for a built connector. */
  destinations: ConnectionDestinations | null
  /** Where a key goes; only on the `key` path. */
  key: ConnectionKeyPlace | null
  /** Learned from the first answer; not part of what a change of binding compares. */
  era: ConnectionEra | null
  settings: Record<string, string>
}

/**
 * The tool's own icon (`data`: its bytes as base64, `hash`: a short hash of them, the product's address for it), or
 * that none was found; `atMs`: when it was fetched or tried. `from: 'server'`: the server handed it over in its own
 * handshake (icon.ts `keepServerIcon`), so its list keeps it current and it is never fetched for.
 */
export type ConnectionIcon =
  | { kind: 'icon'; type: IconType; data: string; hash: string; atMs: number; from?: 'server' }
  | { kind: 'none'; atMs: number }

/** One tool of the snapshot. `confirmedGen`: the generation the mode was confirmed in. */
export type ConnectionToolRecord = {
  name: string
  hubName: string
  title: string | null
  description: string
  inputSchema: Record<string, unknown>
  readOnlyHint: boolean | null
  defHash: string
  mode: ConnectionToolMode
  confirmedHash: string | null
  confirmedGen: number | null
  hidden: ConnectionToolHidden | null
  /** Why it is `rejected`; absent for any other tool, and on a record stored before the reason was kept. */
  rejectedWhy?: ToolRefusal
  /**
   * The server added it after connect and a list set it to Needs approval (snapshot.ts `nextTools`): `ask`, at the hash
   * and generation it arrived in, by no Admin's word. An Admin's confirm of it drops the mark.
   */
  added?: true
  /**
   * The server added it after connect (it was `added`), and an Admin has confirmed it since: unlike `added`, a confirm
   * keeps this. Its read-only hint is the server's word alone, so it never classes the tool a read (defaults.ts
   * `classOn`); only a reviewed manifest can.
   */
  addedLate?: true
  /** The `policyRev` its mode or confirm last changed at, other than from Ask each time to On (`withRevs`). Absent: taken as the record's `policyRev`. */
  rev?: number
}

export type ConnectionRecord = {
  v: 4
  kind: 'mcp_runtime'
  accountId: string
  slug: string
  removed: false
  generation: number
  policyRev: number
  /** The `policyRev` trust, pause or the settings last changed at (`withRevs`). Absent: taken as `policyRev`. */
  sharedRev?: number
  binding: ConnectionBinding
  /** A key, sealed under field `key`. */
  key: Envelope | null
  /** A hand-registered app's secret or a registration, sealed under field `client`. */
  client: Envelope | null
  /** A sign-in's tokens, sealed under `token` and `refresh`. */
  token: Envelope | null
  refresh: Envelope | null
  tools: ConnectionToolRecord[]
  list: ConnectionListFreshness | null
  trusted: boolean
  paused: boolean
  state: ConnectionState
  preparedBy: string
  preparedAtMs: number
  lastError: { code: HubErrorCode; atMs: number } | null
  /**
   * Set once a prepare's index write succeeded and was marked here (gateway.ts). A prepare the cap refused may abandon
   * the record only while this is false, so a later prepare that joined and listed it is never tombstoned.
   */
  listed: boolean
  /**
   * The workspace its first sign-in named (Slack's `team.id`), for a server whose manifest pins it (manifests/types.ts
   * `pinTeam`). Once set it never changes: a sign-in to another workspace is refused (oauth/flow.ts). Absent: none yet.
   */
  workspace?: string
  /**
   * When its current login began: set by a sign-in saved on a record holding no login (the first, or the first after a
   * disconnect or a refused renewal), always later than the one before; a sign-in again over a live login keeps it. It is
   * the connection's connect time (AccountStatus `connectedAt`), so a disconnect followed by a sign-in moves it, and every
   * grant and approved card dated to the old login goes stale (open-tools T3b, the brand's Slack). Absent: never signed in.
   */
  signedInAtMs?: number
  /**
   * A personal connection's owner: only their runs list or call it, and only they manage it (`mayUse`). Set by its
   * prepare, never changed. Absent: everyone's.
   */
  owner?: string
  /** How many tools the last stored list named past the snapshot cap (none of their text is kept). Absent: none. */
  notStored?: number
  /**
   * The scopes a call was refused for (a 403 `insufficient_scope`'s `scope`), scope tokens only, at most 40: the next
   * sign-in asks for them beside the rest (oauth/flow.ts). Absent: none asked.
   */
  stepUp?: string[]
  /** The generation (sign-in) the last refusal was made under: the view asks for a new sign-in only while that one is current. */
  stepUpGen?: number
  /**
   * When a read last succeeded (the answer of a `read` call), at most once a `LAST_READ_STEP_MS`: the tool page's "Last read".
   * Absent: never read.
   */
  lastReadAtMs?: number
  /**
   * The hand-registered app's client ID, in the clear beside its sealed `client` envelope, so an Admin's page names the
   * app without opening anything sealed. An ID isn't a secret (the provider shows it on every sign-in page); the secret
   * stays sealed. It goes when the envelope goes. Absent: no app registered by hand (or one saved before this was kept).
   */
  appClientId?: string
  /** The tool's own icon, or that none was found (icon.ts). Absent: never tried. */
  icon?: ConnectionIcon
}

/**
 * What a remove leaves: the last generation and policy revision, so neither is ever reused, and no credential.
 * `abandoned`: a prepare the index refused (the cap) before anything was listed or held. Either kind may be prepared
 * again, its generation continuing past the tombstone's.
 */
export type ConnectionTombstone = {
  v: 4
  kind: 'mcp_runtime'
  accountId: string
  slug: string
  removed: true
  reason: 'removed' | 'abandoned'
  generation: number
  policyRev: number
  removedAtMs: number
  /** Whether what it held was revoked (or there was nothing to revoke). */
  revoked: boolean
}

export type StoredConnection = ConnectionRecord | ConnectionTombstone
/** A version 3 record or tombstone as stored before version 4 (`upgraded` reads it as version 4). */
export type LegacyStoredConnection = (Omit<ConnectionRecord, 'v'> & { v: 3 }) | (Omit<ConnectionTombstone, 'v'> & { v: 3 })

/** The longest ciphertext a stored envelope may hold (a caller checks a sealed value against it before it writes). */
export const ENVELOPE_CT_MAX = 65_536
const envelope = z.strictObject({ kid: z.string().min(1).max(64), iv: z.string().min(1).max(64), ct: z.string().min(1).max(ENVELOPE_CT_MAX) }).nullable()
const gen = z.int().min(1).max(Number.MAX_SAFE_INTEGER)
const settings = z.record(z.string().regex(/^[a-z][a-z0-9_]{0,39}$/), z.string().max(200)).refine(r => Object.keys(r).length <= 20)
const DEF_HASH = /^[0-9a-f]{64}$/
/** An icon's short hash: the first 16 hex digits of its bytes' SHA-256. */
export const ICON_HASH = /^[0-9a-f]{16}$/
/** The largest icon kept (icon-fetch.ts ICON_LIMITS.maxBytes), as base64. */
const ICON_DATA_MAX = Math.ceil((64 * 1024) / 3) * 4
const IconSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('icon'), type: z.enum(ICON_TYPES), data: z.string().min(4).max(ICON_DATA_MAX).regex(/^[A-Za-z0-9+/]+={0,2}$/), hash: z.string().regex(ICON_HASH), atMs: z.int().nonnegative(), from: z.literal('server').optional() }),
  z.strictObject({ kind: z.literal('none'), atMs: z.int().nonnegative() }),
])

const BindingSchema = z.strictObject({
  transport: ConnectionTransportSchema,
  path: ConnectionPathSchema,
  connector: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/).nullable(),
  destinations: ConnectionDestinationsSchema.nullable(),
  key: z.strictObject({ header: z.string().min(1).max(64), prefix: z.string().max(32) }).nullable(),
  era: ConnectionEraSchema.nullable(),
  settings,
}).refine(b => (b.transport === 'https') === (b.destinations !== null) && (b.transport === 'connector') === (b.connector !== null), 'transport and its target')
  .refine(b => (b.path === 'key') === (b.key !== null) || b.transport === 'connector', 'a key place only on the key path')

const ToolSchema = z.strictObject({
  name: ServerToolNameSchema,
  hubName: z.string().regex(HUB_TOOL_NAME),
  title: z.string().max(TOOL_TEXT_MAX.title).nullable(),
  description: z.string().max(TOOL_TEXT_MAX.description),
  inputSchema: z.record(z.string(), z.unknown()),
  readOnlyHint: z.boolean().nullable(),
  defHash: z.string().regex(DEF_HASH),
  mode: ConnectionToolModeSchema,
  confirmedHash: z.string().regex(DEF_HASH).nullable(),
  confirmedGen: gen.nullable(),
  hidden: ConnectionToolHiddenSchema.nullable(),
  rejectedWhy: ToolRefusalSchema.optional(),
  added: z.literal(true).optional(),
  addedLate: z.literal(true).optional(),
  rev: gen.optional(),
})
  // The mark is only ever Needs approval at a confirmed hash: a list can't set a tool to Always allow or On.
  .refine(t => t.added === undefined || (t.mode === 'ask' && t.confirmedHash !== null && t.confirmedGen !== null), 'an added tool asks')

/** The stored record, strictly: every field, nothing more (a record is written whole). */
/** A pinned workspace: a Slack team id. */
const WORKSPACE_ID = /^T[A-Z0-9]{2,30}$/
/** A hand-registered app's client ID: route 166's rule for it (schemas.ts `ConnectionCredentialSchema`). */
export const APP_CLIENT_ID = /^[\x21-\x7e]{1,512}$/

export const ConnectionRecordSchema = z.strictObject({
  v: z.literal(4),
  kind: z.literal('mcp_runtime'),
  accountId: z.string().regex(CONNECTION_ACCOUNT_ID),
  slug: z.string().regex(CONNECTION_SLUG),
  removed: z.literal(false),
  generation: gen,
  policyRev: gen,
  sharedRev: gen.optional(),
  binding: BindingSchema,
  key: envelope,
  client: envelope,
  token: envelope,
  refresh: envelope,
  tools: z.array(ToolSchema).max(CONNECTION_CAPS.snapshotTools),
  list: ConnectionListFreshnessSchema.nullable(),
  trusted: z.boolean(),
  paused: z.boolean(),
  state: ConnectionStateSchema,
  preparedBy: MemberIdSchema,
  preparedAtMs: z.int().nonnegative(),
  lastError: z.strictObject({ code: HubErrorCodeSchema, atMs: z.int().nonnegative() }).nullable(),
  listed: z.boolean(),
  workspace: z.string().regex(WORKSPACE_ID).optional(),
  signedInAtMs: z.int().nonnegative().optional(),
  owner: MemberIdSchema.optional(),
  notStored: z.int().min(1).optional(),
  stepUp: z.array(z.string().regex(SCOPE_TOKEN)).min(1).max(MAX_SCOPES).optional(),
  stepUpGen: z.int().min(1).optional(),
  lastReadAtMs: z.int().nonnegative().optional(),
  appClientId: z.string().regex(APP_CLIENT_ID).optional(),
  icon: IconSchema.optional(),
})
  .refine(r => r.accountId === `mcp:${r.slug}`, 'account and slug')
  .refine(r => new Set(r.tools.map(t => t.name)).size === r.tools.length && new Set(r.tools.map(t => t.hubName)).size === r.tools.length, 'each tool once')
  .refine(r => (r.sharedRev ?? 0) <= r.policyRev && r.tools.every(t => (t.rev ?? 0) <= r.policyRev), 'a revision past policyRev')

export const ConnectionTombstoneSchema = z.strictObject({
  v: z.literal(4),
  kind: z.literal('mcp_runtime'),
  accountId: z.string().regex(CONNECTION_ACCOUNT_ID),
  slug: z.string().regex(CONNECTION_SLUG),
  removed: z.literal(true),
  reason: z.enum(['removed', 'abandoned']),
  generation: gen,
  policyRev: gen,
  removedAtMs: z.int().nonnegative(),
  revoked: z.boolean(),
}).refine(r => r.accountId === `mcp:${r.slug}`, 'account and slug')

/** A write tool's mode: On (`write`) or Ask each time (`ask`). `ask` counts as a write wherever `write` does. */
export const isWriteMode = (mode: ConnectionToolMode): mode is 'write' | 'ask' => mode === 'write' || mode === 'ask'

/**
 * Whether a stored value is a connection's record or tombstone, version 4 or the version 3 it reads (any other record is
 * a version 1 or 2 SignIn record). Read it through `upgraded`.
 */
export const isStoredConnection = (raw: unknown): raw is StoredConnection | LegacyStoredConnection =>
  typeof raw === 'object' && raw !== null && ((raw as { v?: unknown }).v === 3 || (raw as { v?: unknown }).v === 4) && (raw as { kind?: unknown }).kind === 'mcp_runtime'

/**
 * A stored connection as version 4. A version 3 `write` was confirmed under "every call asks", so it reads as `ask`
 * (its hash and generation kept, so the confirm still stands); nothing else changes.
 */
export function upgraded(raw: StoredConnection | LegacyStoredConnection): StoredConnection {
  if (raw.v === 4) return raw
  if (raw.removed) return { ...raw, v: 4 }
  return { ...raw, v: 4, tools: raw.tools.map(t => (t.mode === 'write' ? { ...t, mode: 'ask' as const } : t)) }
}

export type RecordCheck = { ok: true } | { ok: false; reason: string }

/**
 * The one check every write passes (the core refuses to put anything that fails it): the shape and caps, and an
 * address binding the gateway's prepare would take (`bindingRefusal`: public https addresses, and no address that
 * receives a credential shared with another purpose), so no later write can store one it would refuse.
 */
export function checkRecord(r: StoredConnection): RecordCheck {
  const parsed = r.removed ? ConnectionTombstoneSchema.safeParse(r) : ConnectionRecordSchema.safeParse(r)
  if (!parsed.success) return { ok: false, reason: parsed.error.issues[0]?.message ?? 'record' }
  if (!r.removed && r.binding.destinations !== null && bindingRefusal(r.binding.destinations) !== null) return { ok: false, reason: 'binding refused' }
  return { ok: true }
}

/** The connection-wide half of `policyKey`: trust, pause and the settings. */
const sharedKey = (r: ConnectionRecord) => JSON.stringify([r.trusted, r.paused, sortedEntries(r.binding.settings)])
/** One tool's half of `policyKey`, or null for a tool no Admin reviewed (it holds no policy yet). */
const toolKey = (t: ConnectionToolRecord): string | null =>
  (t.mode !== 'new' || t.confirmedHash !== null) && t.added !== true ? JSON.stringify([t.mode, t.confirmedHash !== null, t.confirmedGen]) : null

/**
 * What a policy change compares: trust, pause, the settings, and every tool an Admin reviewed. A tool a list added as
 * Needs approval (`added`) isn't an Admin's word yet, so its arrival is no policy change: no call or approved write that
 * began before it is stopped by it (none can be for that tool), and its mark only ever means `ask` (ToolSchema). An
 * Admin's confirm of it drops the mark and bumps `policyRev` like any confirm.
 */
const policyKey = (r: ConnectionRecord) =>
  JSON.stringify([
    sharedKey(r),
    r.tools.flatMap(t => { const k = toolKey(t); return k === null ? [] : [[t.name, k]] }).sort(([a], [b]) => (String(a) < String(b) ? -1 : 1)),
  ])

/**
 * Whether two records hold the same policy (`policyKey`). A confirm that only moved to a tool's new hash (a list's update
 * of a confirmed tool, snapshot.ts `nextTools`) is the same policy: the approval follows the tool, not its text, so no
 * call or approved write pinned to the revision is stopped by an update. A changed mode is a new policy.
 */
export const samePolicy = (a: ConnectionRecord, b: ConnectionRecord): boolean => policyKey(a) === policyKey(b)

/**
 * Whether a tool only went from Ask each time to On (Always allow), confirmed in the same generation: what a person
 * approved while it asked is still allowed, so it stops no held write.
 */
const onlyLoosened = (old: ConnectionToolRecord, now: ConnectionToolRecord): boolean =>
  old.mode === 'ask' && now.mode === 'write' && old.confirmedHash !== null && now.confirmedHash !== null && old.confirmedGen === now.confirmedGen

/**
 * The record the put stores: `sharedRev` and each tool's `rev` stamped from what is stored now (`prev`). A part that
 * changed takes the new `policyRev`; one that didn't keeps its stamp, or, never stamped, the stored `policyRev` (it held
 * then, and may have changed at it), and so does a tool only loosened (`onlyLoosened`). A new record (nothing live before it) stamps every part at its `policyRev`. What
 * `next` carries is ignored: only the change from the stored record decides.
 */
export function withRevs<T extends StoredConnection>(prev: unknown, next: T): T {
  if (next.removed) return next
  const before = prev !== undefined && isStoredConnection(prev) ? upgraded(prev) : null
  const was = before !== null && !before.removed ? before : null
  const sharedRev = was === null || sharedKey(was) !== sharedKey(next) ? next.policyRev : was.sharedRev ?? was.policyRev
  const tools = next.tools.map(t => {
    const old = was?.tools.find(x => x.name === t.name)
    const kept = was !== null && old !== undefined && (toolKey(old) === toolKey(t) || onlyLoosened(old, t))
    const rev = kept ? old.rev ?? was.policyRev : next.policyRev
    return { ...t, rev }
  })
  return { ...next, sharedRev, tools } satisfies ConnectionRecord as T
}

/**
 * Whether a write pinned to `pinned` (the `policyRev` its card or switch was made under) still holds for `tool`: no
 * change since concerns it (its connection's trust, pause or settings, or the tool's own mode or confirm, but for one that
 * only loosened it). A change to
 * another tool doesn't. Unstamped parts count as changed at `policyRev` now (`withRevs`), which only an exact pin passes.
 * The generation, the tool's being callable and its mode are the caller's own checks.
 */
export function pinHolds(r: ConnectionRecord, tool: string, pinned: number): boolean {
  if (pinned > r.policyRev) return false
  const own = r.tools.find(t => t.name === tool)?.rev ?? r.policyRev
  return Math.max(r.sharedRev ?? r.policyRev, own) <= pinned
}

const holdsCredential = (r: ConnectionRecord) => r.key !== null || r.client !== null || r.token !== null || r.refresh !== null

/**
 * The change a write makes: checked against what the object holds, not only the new record's shape. The same
 * account and slug; the generation and policy revision never go back; a record that replaces a tombstone (a removed
 * connection's or an abandoned prepare's) has a newer generation; a listed record never becomes unlisted. An
 * object that holds a v1 or v2 record takes no connection record. Between two live records: a changed
 * binding comes with a newer generation and no credential at all (a new binding never keeps the old one's), and a
 * changed policy (trust, pause, the settings, a tool's mode or confirm) with a newer `policyRev`, so
 * a write pinned to the old one is stopped.
 */
export function checkTransition(prev: unknown, next: StoredConnection): RecordCheck {
  if (prev === undefined) return { ok: true }
  if (!isStoredConnection(prev)) return { ok: false, reason: 'another kind of record' }
  return transition(upgraded(prev), next)
}

function transition(prev: StoredConnection, next: StoredConnection): RecordCheck {
  if (prev.accountId !== next.accountId || prev.slug !== next.slug) return { ok: false, reason: 'another account' }
  if (next.generation < prev.generation || next.policyRev < prev.policyRev) return { ok: false, reason: 'went back' }
  if (prev.removed && !next.removed && next.generation <= prev.generation) return { ok: false, reason: 'generation reused' }
  if (!prev.removed && !next.removed) {
    if (prev.listed && !next.listed) return { ok: false, reason: 'unlisted' }
    if (!sameBinding(prev.binding, next.binding) && (next.generation <= prev.generation || holdsCredential(next))) return { ok: false, reason: 'binding changed in place' }
    // The confirms are kept through a binding change, which is sound only at the same server: another is a new connection.
    if (!sameBinding(prev.binding, next.binding) && !sameServer(prev.binding, next.binding)) return { ok: false, reason: 'another server' }
    if (!samePolicy(prev, next) && next.policyRev <= prev.policyRev) return { ok: false, reason: 'policy changed in place' }
    if (prev.workspace !== undefined && next.workspace !== prev.workspace) return { ok: false, reason: 'another workspace' }
    if (prev.signedInAtMs !== undefined && (next.signedInAtMs === undefined || next.signedInAtMs < prev.signedInAtMs)) return { ok: false, reason: 'connect time went back' }
    if (prev.owner !== next.owner) return { ok: false, reason: 'another owner' }
  }
  return { ok: true }
}

/** A connection's connect time: its current login's start (`signedInAtMs`), or before any login, its prepare's. */
export const connectTimeOf = (r: Pick<ConnectionRecord, 'signedInAtMs' | 'preparedAtMs'>): number => r.signedInAtMs ?? r.preparedAtMs

/** The state a binding starts in, or returns to when its credential is dropped. */
export function waitingState(b: Pick<ConnectionBinding, 'path'>): ConnectionState {
  return b.path === 'signin' ? 'waiting_signin' : b.path === 'key' ? 'waiting_key' : 'needs_review'
}

/**
 * The binding an Admin confirmed at prepare. A built connector takes a key (the capability attaches it).
 */
export function bindingOf(input: ConnectionBindingInput): ConnectionBinding {
  if (input.transport === 'connector') {
    return { transport: 'connector', path: 'key', connector: input.connector, destinations: null, key: null, era: null, settings: { ...input.settings } }
  }
  return {
    transport: 'https',
    path: input.path,
    connector: null,
    destinations: normalised(input.destinations),
    key: input.key ? { ...input.key } : null,
    era: null,
    settings: { ...input.settings },
  }
}

/** Each address in its one spelling (a WHATWG URL's `href`), so the destination rule compares exact strings. */
function normalised(d: ConnectionDestinations): ConnectionDestinations {
  const one = (a: string) => hrefOf(a) ?? a
  const opt = (a: string | null) => (a === null ? null : one(a))
  return { mcp: one(d.mcp), metadata: d.metadata.map(one), issuer: opt(d.issuer), authorize: opt(d.authorize), token: opt(d.token), registration: opt(d.registration), revoke: opt(d.revoke) }
}

const destinationsKey = (d: ConnectionDestinations) => [d.mcp, [...d.metadata].sort(), d.issuer, d.authorize, d.token, d.registration, d.revoke]

/** Whether two sets of destinations are the same addresses (metadata in any order). */
export const sameDestinations = (a: ConnectionDestinations, b: ConnectionDestinations): boolean =>
  JSON.stringify(destinationsKey(a)) === JSON.stringify(destinationsKey(b))

/** What a change of binding compares: everything but the learned era and the settings (policy). */
const bindingKey = (b: ConnectionBinding) =>
  JSON.stringify([b.transport, b.path, b.connector, b.destinations && destinationsKey(b.destinations), b.key && [b.key.header, b.key.prefix]])

export const sameBinding = (a: ConnectionBinding, b: ConnectionBinding): boolean => bindingKey(a) === bindingKey(b)

/** Whether two bindings reach the same server: the same transport, built connector and MCP endpoint. */
const sameServer = (a: ConnectionBinding, b: ConnectionBinding): boolean =>
  a.transport === b.transport && a.connector === b.connector && (a.destinations?.mcp ?? null) === (b.destinations?.mcp ?? null)

/**
 * Whether `as` (the member a run or a change acts for) may use the connection: anyone for everyone's, only its owner for
 * a personal one. No one (`null`, a system routine's run) never uses a personal one. Every list, call and change of a
 * connection asks this inside its own object (signin/core-connections.ts `connectionOp`, `getConnection`,
 * `updateConnection`) and again at each call's start (call.ts), so the product's copy never decides it.
 */
export const mayUse = (r: Pick<ConnectionRecord, 'owner'>, as: string | null | undefined): boolean =>
  r.owner === undefined || (typeof as === 'string' && as === r.owner)

/**
 * A new connection: the first generation after any earlier one (a removed connection's or an abandoned prepare's),
 * untrusted, no credential.
 * `owner`: a personal connection's, else absent.
 */
export function preparedRecord(p: { slug: string; input: ConnectionBindingInput; memberId: string; nowMs: number; after: ConnectionTombstone | null; owner?: string }): ConnectionRecord {
  const binding = bindingOf(p.input)
  return {
    v: 4,
    kind: 'mcp_runtime',
    accountId: `mcp:${p.slug}`,
    slug: p.slug,
    removed: false,
    generation: (p.after?.generation ?? 0) + 1,
    policyRev: (p.after?.policyRev ?? 0) + 1,
    binding,
    key: null,
    client: null,
    token: null,
    refresh: null,
    tools: [],
    list: null,
    trusted: false,
    paused: false,
    state: waitingState(binding),
    preparedBy: p.memberId,
    preparedAtMs: p.nowMs,
    lastError: null,
    listed: false,
    ...(p.owner !== undefined ? { owner: p.owner } : {}),
  }
}

/**
 * A changed binding (new sign-in details for the same server): a new generation, every credential dropped, the list no
 * longer fresh, back to waiting for its credential. The confirms are kept (`confirmHolds`). The same binding changes nothing.
 */
export function rebound(r: ConnectionRecord, next: ConnectionBinding): ConnectionRecord {
  if (sameBinding(r.binding, next)) return r
  const { stepUp: _, stepUpGen: __, appClientId: ___, icon, ...rest } = r
  return {
    ...rest,
    // Another address may be another site: its icon is fetched afresh.
    ...(icon !== undefined && r.binding.destinations?.mcp === next.destinations?.mcp ? { icon } : {}),
    binding: { ...next, era: null, settings: { ...r.binding.settings } },
    generation: r.generation + 1,
    policyRev: r.policyRev + 1,
    key: null,
    client: null,
    token: null,
    refresh: null,
    list: null,
    state: waitingState(next),
  }
}

/**
 * A credential set or replaced: a new generation, and the stored list no longer fresh (it was fetched under the
 * old credential). The tools' confirms still hold. `state` is the caller's (the check decides it; with a confirm,
 * snapshot.ts `stateAfter` makes it `live` again). The last error goes too: a new generation doesn't inherit the old
 * one's list backoff. A sign-in's renewal is not this (oauth/flow.ts `renewed`: the same login, so the same generation).
 */
export function withCredential(r: ConnectionRecord, field: 'key' | 'client' | 'token' | 'refresh', sealed: Envelope | null, state: ConnectionState): ConnectionRecord {
  return { ...r, [field]: sealed, generation: r.generation + 1, list: null, state, lastError: null }
}

/** How often a successful read is written to the record (`lastReadAtMs`): the page shows the minute, so one write a minute is enough. */
export const LAST_READ_STEP_MS = 60_000

/** Whether a read answered at `nowMs` should stamp the record: it has no stamp yet, or the stamp is a step old. */
export const readStampDue = (r: Pick<ConnectionRecord, 'lastReadAtMs'>, nowMs: number): boolean => r.lastReadAtMs === undefined || nowMs >= r.lastReadAtMs + LAST_READ_STEP_MS

/** The scopes a refused call named added to those remembered (`stepUp`), at most 40, stamped with the sign-in it was refused under; the same record when nothing changed. */
export function withStepUp(r: ConnectionRecord, scopes: readonly string[]): ConnectionRecord {
  const next = scopeTokens([...(r.stepUp ?? []), ...scopes])
  if (next.length === 0 || (next.length === (r.stepUp?.length ?? 0) && r.stepUpGen === r.generation)) return r
  return { ...r, stepUp: next, stepUpGen: r.generation }
}

/** Every credential dropped (a disconnect): a new generation, back to waiting for one, no inherited list backoff. */
export function withoutCredential(r: ConnectionRecord): ConnectionRecord {
  const { appClientId: _, ...rest } = r
  return { ...rest, key: null, client: null, token: null, refresh: null, generation: r.generation + 1, list: null, state: waitingState(r.binding), lastError: null }
}

/** A policy change: pause, trust or the settings. Bumps `policyRev` only when something changed. */
export function withPolicy(r: ConnectionRecord, change: { paused?: boolean; trusted?: boolean; settings?: Record<string, string> }): ConnectionRecord {
  const next: ConnectionRecord = {
    ...r,
    paused: change.paused ?? r.paused,
    trusted: change.trusted ?? r.trusted,
    binding: change.settings ? { ...r.binding, settings: { ...change.settings } } : r.binding,
  }
  const changed = next.paused !== r.paused || next.trusted !== r.trusted || JSON.stringify(sortedEntries(next.binding.settings)) !== JSON.stringify(sortedEntries(r.binding.settings))
  return changed ? { ...next, policyRev: r.policyRev + 1 } : r
}

const sortedEntries = (o: Record<string, string>) => Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))

/** A snapshot stored: refused past the caps (CONNECTION_CAPS: tools, and the bytes of their JSON). */
export function withSnapshot(r: ConnectionRecord, tools: ConnectionToolRecord[], list: ConnectionListFreshness): { ok: true; record: ConnectionRecord } | { ok: false; reason: 'snapshot_cap' } {
  if (tools.length > CONNECTION_CAPS.snapshotTools) return { ok: false, reason: 'snapshot_cap' }
  if (new TextEncoder().encode(JSON.stringify(tools)).byteLength > CONNECTION_CAPS.snapshotBytes) return { ok: false, reason: 'snapshot_cap' }
  return { ok: true, record: { ...r, tools: tools.map(t => ({ ...t })), list: { ...list } } }
}

/** What a remove leaves: a new generation and policy revision past every in-flight call's, and no credential. */
export function tombstoneOf(r: ConnectionRecord, reason: ConnectionTombstone['reason'], nowMs: number, revoked: boolean): ConnectionTombstone {
  return { v: 4, kind: 'mcp_runtime', accountId: r.accountId, slug: r.slug, removed: true, reason, generation: r.generation + 1, policyRev: r.policyRev + 1, removedAtMs: nowMs, revoked }
}

/** The connection with no credential (contract.ts ConnectionView). */
export function viewOf(r: ConnectionRecord): ConnectionView {
  const b = r.binding
  return {
    accountId: r.accountId,
    slug: r.slug,
    generation: r.generation,
    policyRev: r.policyRev,
    transport: b.transport,
    path: b.path,
    connector: b.connector,
    destinations: b.destinations ? { ...b.destinations, metadata: [...b.destinations.metadata] } : null,
    era: b.era,
    settings: { ...b.settings },
    trusted: r.trusted,
    paused: r.paused,
    state: r.state,
    list: r.list ? { ...r.list } : null,
    owner: r.owner ?? null,
    lastError: r.lastError,
    stepUp: r.stepUp !== undefined && r.stepUpGen === r.generation ? [...r.stepUp] : [],
    lastReadAtMs: r.lastReadAtMs ?? null,
    signedInAtMs: r.signedInAtMs ?? null,
    clientId: r.client !== null ? (r.appClientId ?? null) : null,
  }
}

/**
 * Whether a tool's confirm holds: there is one. A record's tools are only ever its own (a remove leaves a tombstone and a
 * new prepare starts empty), so a confirm lasts the connection's life: a new sign-in, key or sign-in details keep it.
 */
export const confirmHolds = (t: Pick<ConnectionToolRecord, 'confirmedHash'>): boolean => t.confirmedHash !== null

/** How long "none found" stands before the icon is tried again, and how long a kept icon stands before it is fetched afresh. */
export const ICON_RETRY_MS = { none: 7 * 86_400_000, icon: 30 * 86_400_000 } as const

/** Whether the connection wears an icon of its own at all: connected by address, with no bundled logo (which always wins). */
export function iconWanted(r: Pick<ConnectionRecord, 'binding'>): boolean {
  const mcp = r.binding.transport === 'https' ? r.binding.destinations?.mcp : undefined
  return mcp !== undefined && knownLogoForEndpoint(mcp) === null
}

/**
 * Whether the connection's icon should be fetched now: one that wears its own (`iconWanted`) and isn't paused (a paused
 * connection contacts nothing), that was never tried, whose "none found" is a week old, or whose fetched icon is a month
 * old. One its server handed over is never due: the list keeps it.
 */
export function iconDue(r: Pick<ConnectionRecord, 'binding' | 'icon' | 'paused'>, nowMs: number): boolean {
  if (r.paused || !iconWanted(r)) return false
  if (r.icon === undefined) return true
  if (r.icon.kind === 'icon' && r.icon.from === 'server') return false
  return nowMs - r.icon.atMs >= ICON_RETRY_MS[r.icon.kind]
}

/**
 * The sync's read: the view, and each tool by name, title and hash only. `icon`: the kept icon's hash; `iconDue`: an icon should
 * be fetched now (none tried yet, or the last try or the kept icon is old enough), which is all the product asks on.
 */
export function summaryOf(r: ConnectionRecord, nowMs: number = Date.now()): ConnectionSummary {
  const icon = { ...(r.icon?.kind === 'icon' ? { icon: r.icon.hash } : {}), ...(iconDue(r, nowMs) ? { iconDue: true as const } : {}) }
  return { ...viewOf(r), tools: r.tools.map(t => ({ name: t.name, hubName: t.hubName, title: t.title, defHash: t.defHash, mode: t.mode, hidden: t.hidden, ...(t.added ? { added: true as const } : {}) })), ...icon }
}

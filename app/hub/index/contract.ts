// The hub's service binding contract. Plain TypeScript types only, no zod-inferred types, and its imports are shared
// files with no package dependency, so the product Worker can `import type` this file without the hub's dependencies.
// schemas.ts mirrors every type here with zod, and schemas.test.ts asserts the two agree.
import type { HubOperationKey as WriteOperationKey } from '../../shared/packs/installed.ts'
import type { ToolSpend } from '../../shared/spend.ts'

/** C1's time format. */
export type Instant = { iso: string; ms: number }

/**
 * Who is calling. Scope fields are for logs; the read/write decision is structural (which entrypoint was bound).
 * `actingMemberId`: the person a run acts for, as the product worked it out (a chat's or job's owner; a person's routine
 * while its instruction is its creator's own; nobody for a system routine). The hub checks it against a personal
 * connection's `owner` on every list and call (connections/record.ts `mayUse`); absent, no personal connection is listed
 * or run (fails closed). A `server` scope carries it where a list is for one run (`listWriteTools`).
 */
export type CallerScope =
  // the runner, through the egress route. `connectionsOff`: the accounts the person switched off for this turn's message
  // (connections, `mcp:<slug>`, and built-in tools, `shopify:store`), which the hub neither lists, runs, scripts nor
  // takes a proposal for (connections/read.ts; registry.ts `off` for a built-in tool and code mode). Absent: none.
  | { kind: 'run'; runId: string; principalId: string; requestId: string; actingMemberId?: string; connectionsOff?: string[] }
  | { kind: 'server'; job: string; requestId: string; actingMemberId?: string } // product Worker code

export type HubErrorCode =
  | 'invalid_args'
  | 'unknown_tool'
  | 'write_refused'
  | 'not_configured'
  | 'credentials_rejected'
  | 'scope_mismatch'
  | 'key_unavailable'
  | 'upstream_unavailable'
  | 'upstream_rejected'
  | 'upstream_malformed'
  | 'upstream_version_mismatch'
  | 'rate_limited'
  | 'result_too_large'
  | 'internal'
  // The connect flow and pause.
  | 'state_invalid'
  | 'workspace_mismatch'
  | 'connect_stale'
  | 'connect_refused'
  | 'paused'
  // Connections by address.
  /** A key connection whose key is missing or was refused on use: "Needs a new key". */
  | 'needs_key'
  /** The tool's definition isn't the confirmed one now (a changed hash, a stale generation or `policyRev`). */
  | 'definition_changed'
  /** The server asked for input mid-call (MCP `input_required` with a question); the hub declares no way to answer. */
  | 'needs_input'
  /** Another tool's data in a call toward an untrusted connection: refused before anything is sent. */
  | 'leak'
  /** The login server refused our client (`invalid_client` and the like): the login is kept, the team fixes the app. */
  | 'client_fault'
  /** A route or method that landed before the package that fills it. */
  | 'not_built'

/** `message` is a fixed text per code plus safe names. Never an upstream body, header, token, secret or argument. */
export type HubError = { code: HubErrorCode; message: string; retryAfterMs?: number }

export type HubResult<T> = { ok: true; value: T } | { ok: false; error: HubError }

/**
 * Whose word a tool's data is, the hub's alone: `own` for the brand's compiled connectors (Shopify), `trusted` or `untrusted` for a runtime connection (default `untrusted`; only an Admin flips it).
 */
export type ToolTrust = 'own' | 'trusted' | 'untrusted'

/**
 * `source` and `trust`: the hub account the tool reads (`shopify:store`, `mcp:<slug>`) and the hub's word on it. The hub fills both on every listed tool; a reader takes a missing `trust` as `untrusted` (fail closed).
 */
export type ToolInfo = { name: string; connector: string; description: string; inputSchema: Record<string, unknown>; source?: string; trust?: ToolTrust }

export type SignInState = 'empty' | 'active' | 'failed' | 'disconnected'

export type AccountStatus = {
  accountId: string
  state: SignInState
  kid: string | null
  expiresAt: Instant | null
  scopes: string[]
  lastError: { code: HubErrorCode; at: Instant } | null
  paused: boolean
  /** `mcp_runtime`: a connection by address, `mcp:<slug>`, its record version 3 or 4. */
  kind: 'client_credentials' | 'mcp_runtime'
  connectedBy: string | null
  connectedAt: Instant | null
  revokeFailedAt: Instant | null
  /** A connection whose sign-in or key must be given again (`sign_in_again`, `needs_key`). */
  needsReconnect: boolean
}

/**
 * One row per account id (two modules naming one account give one row). `shop`: for the Shopify account
 * only, the handle of the store the write app writes to (`<handle>` of `<handle>.myshopify.com`, a deployment var, not a
 * secret), when one is configured. The product keeps it as the permission scope's `{ shop }`; absent, a write is refused.
 * `currency`: for the Shopify account only, the write store's currency (ISO 4217, upper case), as
 * Shopify's `shop.currencyCode` names it, when the hub has read it. The product copies it like the handle; a refund in any
 * other currency is refused at `resolve`, and absent, every refund is.
 * `writeScopes`: for the Shopify account only, the permissions the store has given the write app, as Shopify's newest
 * grant lists them. Absent when none is known: that says nothing about what is missing.
 */
export type AccountSummary = { accountId: string; connector: string; configured: boolean; status: AccountStatus; shop?: string; currency?: string; writeScopes?: string[] }

/**
 * A read call's options. `testShopHost` is the test and eval builds' shop override (the morning-check set): the Shopify
 * host (`<handle>.myshopify.com`) this one call reads instead of the hub's SHOPIFY_SHOP. Only the product Worker's test and
 * eval builds ever send it (server/egress/test-shop.ts); a hub honours it only when built for tests (`__INHOUSE_HUB_TEST__`
 * and INHOUSE_TEST_BUILD=1) and only for a host its test seam registers (hub/testing/index.ts). Anything else is refused
 * (`invalid_args`), never read from SHOPIFY_SHOP instead.
 */
export type CallToolOptions = {
  testShopHost?: string
  /**
   * A `code_run` call BrandAgent admitted (the main agent, this live turn, this input's hash), so
   * a write tool in the script records a proposal instead of throwing. Never set for a helper or a run with no `actions`
   * server.
   */
  propose?: boolean
  /**
   * `listTools` resolves this one tool's connection from its slug and asks only that object (the
   * egress's per-call "listed now" check). `callTool` refuses it (`invalid_args`).
   */
  name?: string
}

/** The most proposals, and the most records across them, one script records. */
export const SCRIPT_PROPOSALS_MAX = { proposals: 50, records: 500 } as const

/**
 * One write a script proposed instead of running: the write tool's name as the `actions` server lists
 * it (an operation entry's `tool`, or a confirmed MCP write tool's `hubName`) and the arguments, unchecked. The product
 * resolves each one exactly as it would the same call from the model; nothing here is trusted.
 */
export type ScriptProposal = { tool: string; args: unknown }

/**
 * `proposals`: only on a `code_run` call with `options.propose`, and only when the script finished
 * cleanly; in its own field, apart from `data`, so nothing a script returns can be read as one. Absent otherwise.
 */
export type CallToolValue = { data: unknown; proposals?: ScriptProposal[] }

/**
 * Why a connection's read tool the per-call check asked for by name isn't listed now: the connection needs a sign-in or
 * its key again, it's paused, the server no longer lists the tool (dropped or renamed), or the tool is set to run as a
 * write now (On or Ask each time). `source` is its account (`mcp:<slug>`). Never for a name no connection holds, nor for
 * someone else's personal connection.
 */
export type ToolNotListedWhy = 'sign_in_again' | 'needs_key' | 'paused' | 'tool_gone' | 'write_now'
export type ToolNotListed = { why: ToolNotListedWhy; source: string }

/**
 * `listTools`'s answer. `notListed`: only with `options.name`, an empty list and a reason the hub knows. A field a reader
 * may ignore: a Worker deployed before it reads the empty list alone, and one reading it from a hub without it falls back
 * to its own words. `partial`: only on the whole list, when a connection couldn't be read in time (or at all) and is
 * left out, so the list is short of its tools for now; a reader that keeps lists keeps no such one as the whole list. A
 * reader may ignore it too (one deployed before it keeps the short list, as before).
 */
export type ListToolsResult = { ok: true; value: ToolInfo[]; notListed?: ToolNotListed; partial?: true } | { ok: false; error: HubError }

/** `listWriteTools`'s answer. `partial`: as `ListToolsResult`'s, a connection skipped for now; a reader may ignore it. */
export type ListWriteToolsResult = { ok: true; value: WriteToolInfo[]; partial?: true } | { ok: false; error: HubError }

/** Bound by the runner's egress route and by product server code that reads. Lists and runs read tools only. */
export interface ReadGateway {
  listTools(scope: CallerScope, options?: CallToolOptions): Promise<ListToolsResult>
  callTool(scope: CallerScope, name: string, args: unknown, options?: CallToolOptions): Promise<HubResult<CallToolValue>>
}

/** Product Worker server code only. The egress route never holds this binding. */
export interface ServerGateway {
  status(scope: CallerScope, accountId: string): Promise<HubResult<AccountStatus>>
  reencrypt(scope: CallerScope, accountId: string): Promise<HubResult<{ kid: string; changed: boolean }>>
}

/**
 * Product Worker server code only. Re-exported from index.ts by an orchestrator line. `scope.kind` must be
 * `server` on every method. Nothing here returns a token, code, verifier, client secret or upstream body.
 */
export interface ConnectGateway {
  /**
   * `iss`, every `iss` value the return carried, in order, or null when it carried none. Required and parsed with
   * `ConnectReturnSchema`: a missing field is refused (`invalid_args`), never read as "none". A connection's sign-in
   * compares a present `iss` with the issuer it recorded (one value, plain string compare; two values are refused), on
   * success and on error, before anything else is trusted. Every refusal before the state is taken answers
   * `invalid_args`, `state_invalid` or `internal`, so a forged state's prefix never proves an account.
   */
  completeConnect(scope: CallerScope, req: { state: string; code: string; memberId: string } & ConnectReturn): Promise<HubResult<{ accountId: string }>>
  /** The AS answered `?error=`: consume the state and record it. The error value is never echoed. `iss`: as `completeConnect`'s. */
  failConnect(scope: CallerScope, req: { state: string; memberId: string; error: string } & ConnectReturn): Promise<HubResult<{ accountId: string | null }>>
  disconnect(scope: CallerScope, accountId: string): Promise<HubResult<{ revoked: boolean }>>
  setPaused(scope: CallerScope, accountId: string, paused: boolean): Promise<HubResult<{ paused: boolean }>>
  /**
   * `options.testShopHost` (test and eval builds only, as ReadGateway.callTool's): a Shopify account's row comes
   * from that test shop's own SignIn object (granted first), the one the turn's reads will use. Refused elsewhere.
   */
  listAccounts(scope: CallerScope, options?: CallToolOptions): Promise<HubResult<AccountSummary[]>>
  /**
   * TEST BUILD ONLY, optional (the test-fakes hook, the product's `POST /api/ops/test-fakes`): reads and flips the
   * fake upstreams in the hub's test bundle (hub/testing/fakes.ts). A `server` scope only. The deployable hub answers
   * `not_configured` and loads nothing (scripts/check-hub-build.mjs proves the module absent). No product code but
   * the test build's hook calls it.
   */
  testFakes?(scope: CallerScope, op: unknown): Promise<HubResult<unknown>>
  /**
   * What an approval card shows beside a write's ids, read from the write store with the
   * write app's token (never the read app's, which holds no `read_customers`). A `server` scope only; the product's
   * outbox asks it at request time, through BrandAgent. Gated as the writes are, by the write app's config:
   * with none the hub answers `not_configured` and reads nothing. Display-only: the product never hands these strings to
   * the agent.
   */
  cardFacts(scope: CallerScope, req: CardFactsRequest): Promise<HubResult<CardFacts>>
  /** A stock card's names, read over the read connection (it alone holds `read_locations`), for the write app's store. As `cardFacts`. */
  cardStock(scope: CallerScope, req: CardStockRequest): Promise<HubResult<CardStockFacts>>

  // ---- Each is answered by a hook (connections/hooks.ts) ----
  // A `server` scope only, as every method here. `req.actor` is who acts, as the product checked them (an Admin: who
  // may call is the product's access matrix). A refusal from detect or the check is `connect_refused` with one of the fixed reasons after the message's `: `.
  // Nothing here returns a credential, a code, a verifier or an upstream body.

  /** Route 160: asks the address with no credential. */
  detectConnection(scope: CallerScope, req: { actor: ConnectionActor; url: string }): Promise<HubResult<DetectResult>>
  /** Route 161: writes the record (a new generation, untrusted, no credential), then the index. */
  prepareConnection(scope: CallerScope, req: PrepareConnectionRequest): Promise<HubResult<ConnectionView>>
  /** Route 162. */
  getConnection(scope: CallerScope, req: { actor: ConnectionActor; accountId: string }): Promise<HubResult<ConnectionView>>
  /** Route 163: the settings; `ifRev` is the `policyRev` last read. */
  updateConnection(scope: CallerScope, req: UpdateConnectionRequest): Promise<HubResult<ConnectionView>>
  /** Route 164: trust, audited, bumps `policyRev`. */
  setTrusted(scope: CallerScope, req: { actor: ConnectionActor; accountId: string; trusted: boolean; ifRev: number }): Promise<HubResult<{ trusted: boolean; policyRev: number }>>
  /** Route 165: starts a sign-in on a connection that waits for one. `host`: the authorize address's host, named on the screen first. */
  startConnectionSignIn(scope: CallerScope, req: { actor: ConnectionActor; accountId: string }): Promise<HubResult<{ authorizeUrl: string; host: string; expiresAt: Instant }>>
  /**
   * Route 166: a key, or a hand-registered app's id and secret. Checked before it's
   * saved; a replacement only after its own check. Never logged, audited or answered.
   */
  setConnectionCredential(scope: CallerScope, req: { actor: ConnectionActor; accountId: string; credential: ConnectionCredential }): Promise<HubResult<{ state: ConnectionState }>>
  /** Route 167: the connection check, with the credential the record holds. */
  checkConnection(scope: CallerScope, req: { actor: ConnectionActor; accountId: string }): Promise<HubResult<{ listed: number }>>
  /**
   * Route 168: the stored snapshot, never a live list. A stale one is listed again first, unless `stored`: then it is
   * answered as it stands with `stale` (whether a read without `stored` would list again now), so a page can show it at
   * once and ask again. A connection never listed is listed first either way. `tool`: that one tool only (none when
   * the snapshot doesn't hold it). A hub from before either refuses the request (`invalid_args`): deploy the hub first.
   */
  listConnectionTools(scope: CallerScope, req: ListToolsRequest): Promise<HubResult<ConnectionTools>>
  /** Route 169: each tool by name, hash and generation, with `ifRev`. */
  confirmConnectionTools(scope: CallerScope, req: ConfirmToolsRequest): Promise<HubResult<{ policyRev: number }>>
  /** Route 169's defaults on connect (connections/defaults.ts), the one place they're decided. */
  applyConnectionDefaults(scope: CallerScope, req: ApplyDefaultsRequest): Promise<HubResult<DefaultsApplied>>
  /**
   * Route 171: revokes what it can, removes the record, then the index. `generation`: the tombstone's (0 when nothing was
   * ever prepared), so the product's copy keeps it and a late write of the removed connection never brings it back.
   */
  removeConnection(scope: CallerScope, req: { actor: ConnectionActor; accountId: string }): Promise<HubResult<{ revoked: boolean; generation: number }>>
  /**
   * The sync's read: every connection the index lists, each tool by name and hash only. One whose object
   * can't be read is named (`unreadable`), never left out; one whose object holds no record is gone and left out.
   * `options.only`: that one connection's entry only (or none, when the index doesn't list it), so no other object is
   * asked. A hub from before the option ignores it and lists every connection, so a caller filters the answer itself.
   */
  listConnections(scope: CallerScope, options?: { only?: string }): Promise<HubResult<ConnectionListEntry[]>>
  /**
   * Every confirmed `write` tool of a live, unpaused connection, read now, for the `actions` server's list.
   * The product sets a write's connection, tool, `defHash`, `generation` and `policyRev` from this, never from a request.
   * `options.only`: that one connection's (or none, when the index doesn't list it), so a write never waits on another
   * connection. A hub from before the option ignores it and lists every connection's.
   */
  listWriteTools(scope: CallerScope, options?: { only?: string }): Promise<ListWriteToolsResult>
  /**
   * Fetches the tool's own icon when one is due (connections/icon.ts), never in a list's or a call's way: the product asks
   * in the background. Single flight per connection; one not due answers `refreshed: false` at once. `actor`: who the
   * product listed it for (a personal connection answers its owner only). `icon`: the hash kept now, or null.
   */
  refreshConnectionIcon(scope: CallerScope, req: { actor: ConnectionActor; accountId: string }): Promise<HubResult<{ refreshed: boolean; icon: string | null }>>
  /**
   * The icon a summary's `icon` named, by its hash; a hash that isn't the current one is `unknown_tool`. `actor`: who asks
   * (a Member who may see the tool too); a personal connection answers its owner only.
   */
  connectionIcon(scope: CallerScope, req: { actor: ConnectionActor; accountId: string; hash: string }): Promise<HubResult<ConnectionIconAnswer>>
}

// ---- Connections by address ----

/**
 * The caps. `snapshotBytes`: a snapshot's stored tools as JSON, in UTF-8 bytes. The whole record is one Durable Object
 * value (8 MB at most on SQLite-backed objects, limits page checked 2026-12-08), and the runtime may keep a string in
 * two bytes a character, so this stays under half of that, with room for the rest of the record.
 */
export const CONNECTION_CAPS = { perBrand: 20, snapshotTools: 500, snapshotBytes: 2 * 1024 * 1024 } as const

/** A cut tool's description (shared/list-cut.ts, where the product Worker reads it too). */
export { LIST_CUT_DESCRIPTION } from '../../shared/list-cut.ts'

/**
 * The product's connections sync job (server/db/tool-connections.ts), beside a turn's start and on the sweep: the one
 * `listConnections` reader whose read may list a connection again (connections/recover.ts), since it is off a turn's path.
 */
export const SYNC_JOB = 'tool_connections.sync'

/**
 * What a sign-in's return forwards to the hub, always: every `iss` value it carried, in order, or null for none. An
 * explicit null, never a missing field.
 */
export type ConnectReturn = { iss: string[] | null }

/** Who acts on a connection: one of the brand's Admins, by member id. A Member never reaches the hub. */
export type ConnectionActor = { memberId: string }

/**
 * Where a connection stands, the hub's word. `waiting_signin` and `waiting_key`: prepared, no
 * credential yet. `needs_review`: a credential works, no tool confirmed yet. `live`: at least one tool confirmed.
 * `sign_in_again`: the login ended or needs a wider scope ("Sign in again"). `needs_key`: the key was refused on use
 * ("Needs a new key"). `unavailable`: the list is stale and can't be refreshed, so calls are blocked. Pause is apart.
 */
export type ConnectionState = 'waiting_signin' | 'waiting_key' | 'needs_review' | 'live' | 'sign_in_again' | 'needs_key' | 'unavailable'

/** How the hub reaches it: an MCP address, or a built connector's code the hub loads with no network. */
export type ConnectionTransport = 'https' | 'connector'
/** Which credential it takes: none (open), a sign-in, or a key. */
export type ConnectionPath = 'none' | 'signin' | 'key'
/** Which MCP era answered: the 2026-07-28 protocol, or 2025-11-25's `initialize`. Null before one answered. */
export type ConnectionEra = 'modern' | 'legacy'

/**
 * Every address a connection may reach, by purpose, each exact (scheme, host, port, path). A key or an access
 * token goes only to `mcp`; a client secret, a refresh token and a code only to `token`; nothing to the rest.
 */
export type ConnectionDestinations = {
  mcp: string
  metadata: string[]
  issuer: string | null
  authorize: string | null
  token: string | null
  registration: string | null
  revoke: string | null
}

/** Detect's six outcomes. */
export type DetectOutcome = 'open' | 'signin' | 'signin_needs_app' | 'key' | 'blocked' | 'not_mcp'
/**
 * `reason`: one of the fixed codes when the outcome refuses (`blocked`, `not_mcp`), else null. Never a body.
 * `connector`: only on `not_mcp`, the id of the built connector this deployment carries whose `hosts` list the address's host, else null.
 * Only on `signin_needs_app`, what the team's own app is registered with: `redirectUri`, the hub's return address (absent when
 * none is configured), and `scopes`, the scopes the sign-in will ask (the server's own tokens, at most 40, each at most 200).
 */
export type DetectResult = {
  outcome: DetectOutcome; reason: string | null; era: ConnectionEra | null; destinations: ConnectionDestinations; connector: string | null
  redirectUri?: string; scopes?: string[]
}

/** Where a key goes on the request: a header name and a prefix (`Bearer `). */
export type ConnectionKeyPlace = { header: string; prefix: string }

/**
 * What an Admin confirmed at prepare: an address with the destinations detect found, or a built
 * connector by its id (its hosts come from its own config). `settings`: a known server's manifest settings.
 */
export type ConnectionBindingInput =
  | { transport: 'https'; path: ConnectionPath; destinations: ConnectionDestinations; key?: ConnectionKeyPlace; settings: Record<string, string> }
  | { transport: 'connector'; connector: string; settings: Record<string, string> }

/**
 * Route 161. `slug` names the account (`mcp:<slug>`) and its tools' `hubName`s. A removed slug may be prepared again:
 * its generation continues past the tombstone's, so nothing confirmed or approved for the removed connection holds.
 * `personal`: the connection is the actor's own ("Only me"): its record holds the actor as `owner`, and only the actor's
 * runs list or call it. Left out: everyone's. An actor can only make a connection their own, never another person's.
 */
/**
 * `rebind`: the connection exists at that generation and an Admin confirmed new sign-in details for the same endpoint
 * (its metadata changed since it was prepared). The record moves to a new generation under the same slug with every
 * credential dropped, so nothing approved or signed in under the old details holds.
 */
export type PrepareConnectionRequest = { actor: ConnectionActor; slug: string; binding: ConnectionBindingInput; personal?: boolean; rebind?: { generation: number } }

/** Route 163. Each field left out stays as it is; any change bumps `policyRev`. */
export type UpdateConnectionRequest = { actor: ConnectionActor; accountId: string; ifRev: number; settings?: Record<string, string> }

/** Route 166's credential: a key, or a hand-registered app (a sign-in connection only). */
export type ConnectionCredential = { kind: 'key'; key: string } | { kind: 'client'; clientId: string; clientSecret: string | null }

/** How fresh the stored list is. Null before a complete list was stored. */
export type ConnectionListFreshness = { fetchedAtMs: number; ttlMs: number; complete: boolean }

/**
 * One connection as the hub holds it, with no credential. `generation` is new on prepare and on any binding or
 * credential change; `policyRev` rises with a confirm, a trust flip, pause and a settings change.
 */
export type ConnectionView = {
  accountId: string
  slug: string
  generation: number
  policyRev: number
  transport: ConnectionTransport
  path: ConnectionPath
  /** A built connector's id (`transport: 'connector'`), else null. */
  connector: string | null
  /** An address's destinations; null for a built connector (its hosts are its own config). */
  destinations: ConnectionDestinations | null
  era: ConnectionEra | null
  settings: Record<string, string>
  trusted: boolean
  paused: boolean
  state: ConnectionState
  list: ConnectionListFreshness | null
  /**
   * A personal connection's owner (a member id), set at prepare and never changed; null for everyone's. The id is
   * never part of `accountId`. Only the owner's runs list or call it, and only the owner manages it (any Admin may remove
   * it); the hub decides, never the product's copy.
   */
  owner: string | null
  /** The failure the hub last recorded (a list that couldn't be read, a key or login the server refused), or null. Its code only. */
  lastError?: { code: HubErrorCode; atMs: number } | null
  /** The scopes a call was refused for (a 403 `insufficient_scope`): the next sign-in asks them. Empty or absent: none. */
  stepUp?: string[]
  /** When a read last succeeded; null or absent: never read. */
  lastReadAtMs?: number | null
  /** When its current login began (a sign-in again over a live login keeps it); null or absent: never signed in. */
  signedInAtMs?: number | null
  /**
   * The hand-registered app's client ID (route 166's `client`), never its secret. Null or absent: no app registered by
   * hand, or one saved before the ID was kept beside it.
   */
  clientId?: string | null
}

/**
 * A tool's review state: `new` until an Admin confirms it, and never listed while it is. A write tool is `write` (shown
 * as On: it runs on the switch, no per-call approval), `ask` (Ask each time: each call needs its own OK) or `off`. `ask`
 * counts as a write wherever `write` does (listing, the confirmed cap); only `write` takes a `switch` send.
 */
export type ConnectionToolMode = 'new' | 'read' | 'write' | 'ask' | 'off'
/** Why a tool is hidden: its hash isn't the confirmed one, it left the list, or it's outside the bounds. */
export type ConnectionToolHidden = 'changed' | 'gone' | 'rejected'
/**
 * Why a `rejected` tool can't be used as it's written: a closed set, so a reviewer reads the cause and the tool's own
 * text is never kept. `schema_*`: its input schema is too large, nested too deeply, has too many properties, points at
 * a definition that isn't local or can't be found, or isn't a schema the walk can read. `text_too_long`: its
 * description or title. `header_rule`: its `x-mcp-header` declarations break the 2026-07-28 rule. `name`: the server's
 * name for it isn't one a call can carry (it shows under the nearest name the record can hold).
 */
export type ToolRefusal = 'schema_too_large' | 'schema_too_deep' | 'schema_too_wide' | 'schema_ref' | 'schema_shape' | 'text_too_long' | 'header_rule' | 'name'
/**
 * What a tool does, as the hub classes it: a reviewed manifest's word for a known server (`send` reaches outside the
 * brand: an email, a public post, a share link), else the server's own hint (`readOnlyHint === true` is a `read`,
 * anything else a `write`). A tool a manifest doesn't name is a `write`.
 */
export type ToolClass = 'read' | 'write' | 'send' | 'destructive'
/** The mode a tool takes when the defaults apply (connections/defaults.ts): `read` On, `ask` Ask each time, `off` Off. */
export type ToolStart = 'read' | 'ask' | 'off'

/**
 * One tool of the stored snapshot, for the reviewer: exactly the text the model will see. `name` is the
 * server's (what the wire carries); `hubName` ours (`<slug>_<tool>`, at most 50). `readOnlyHint`: the server's own
 * label, a hint only. `confirmedHash`: the hash the mode was confirmed for, null while `new`.
 */
export type ConnectionTool = {
  name: string
  hubName: string
  title: string | null
  description: string
  inputSchema: Record<string, unknown>
  defHash: string
  mode: ConnectionToolMode
  confirmedHash: string | null
  hidden: ConnectionToolHidden | null
  readOnlyHint: boolean | null
  class: ToolClass
  /** What the defaults would set it to; null for a tool that can't be confirmed (`gone`, `rejected`, `changed`). */
  start: ToolStart | null
  /** Why it is `rejected`; null for any other tool, and for one rejected before the reason was kept. */
  rejectedWhy: ToolRefusal | null
  /** The server added it after connect and the hub set it to Needs approval: no Admin has set its level yet. */
  added: boolean
  /** The review says it spends the account's balance or real money, so it always asks and can't be set to Always allow. */
  spends?: true
}

/**
 * Route 168's answer. `manifest`: the classes are a reviewed manifest's, not the server's own hints. `notStored`: how
 * many tools the server listed past the snapshot cap (none of their text is kept).
 */
export type ConnectionTools = { generation: number; policyRev: number; list: ConnectionListFreshness | null; manifest: boolean; tools: ConnectionTool[]; notStored: number; /** Only on a `stored` read. */ stale?: boolean }
export type ListToolsRequest = { actor: ConnectionActor; accountId: string; stored?: true; tool?: string }

/** Route 169: each tool by name and the hash the reviewer saw, for this generation. */
export type ConfirmToolsRequest = {
  actor: ConnectionActor
  accountId: string
  generation: number
  ifRev: number
  tools: { name: string; defHash: string; mode: 'read' | 'write' | 'ask' | 'off' }[]
}

/**
 * Route 169's defaults: every tool the reviewer saw, by name and hash, takes its `start` mode in one confirm. Only on
 * connect: refused once any tool of the connection has been confirmed.
 */
export type ApplyDefaultsRequest = { actor: ConnectionActor; accountId: string; generation: number; ifRev: number; tools: { name: string; defHash: string }[] }
/** What the defaults set, counted by mode. */
export type DefaultsApplied = { policyRev: number; read: number; ask: number; off: number }

/** One connection as the sync reads it: the view, and each tool by name, title and hash only (no description, no schema). */
export type ConnectionSummary = ConnectionView & {
  tools: { name: string; hubName: string; title: string | null; defHash: string; mode: ConnectionToolMode; hidden: ConnectionToolHidden | null; added?: true }[]
  /** The tool's own icon's hash (`connectionIcon`), when one is kept. Absent: none yet, none found, or a hub from before icons. */
  icon?: string
  /** An icon should be fetched now (`refreshConnectionIcon`): none tried yet, or the last try or the kept icon is old enough. */
  iconDue?: true
}

/** A connection's icon as the product serves it: the type its bytes proved and the bytes as base64. */
export type ConnectionIconAnswer = { type: 'png' | 'jpeg' | 'webp' | 'gif' | 'ico'; data: string }

/** One entry of the sync's read: a connection's summary, or one the hub listed but couldn't read now, and why. */
export type ConnectionListEntry = ConnectionSummary | { accountId: string; unreadable: HubErrorCode }

/**
 * One confirmed `write` tool: what the `actions` server lists and what a write pins. `name` is the server's tool,
 * `hubName` the name the agent calls. `trusted`: the leak rule's word.
 */
export type WriteToolInfo = {
  accountId: string
  name: string
  hubName: string
  description: string
  inputSchema: Record<string, unknown>
  defHash: string
  generation: number
  policyRev: number
  trusted: boolean
  /** `write`: On (runs on the switch); `ask`: Ask each time (each call needs its own OK). */
  mode: 'write' | 'ask'
  /** The tool only reads, by a reviewed manifest or our own connector's code, never the server's word alone: the product words it as a read. Never whether it asks. Absent: a change, or not known. */
  reads?: true
  /** The tool spends the account's balance or real money, so it is always `ask`. Absent: the review doesn't say so. */
  spends?: ToolSpend
}

// ---- The facts an approval card shows ----

/**
 * `expect` is the write account's generation and store, as a write's (`WriteRequest.expect`): a store or connection that
 * changed since is refused, so a card never shows another store's customers.
 */
export type CardFactsRequest = {
  accountId: 'shopify:store'
  expect: { connectedAtMs: number; shop: string }
  orderIds: string[]
  /** Variants, or products as a whole (`gid://shopify/Product/…`), for their titles. */
  variantIds: string[]
  /** A refund about to be asked for: checked against the store as it is before the send, so nobody approves one it would refuse. */
  refund?: RefundAsk
}

/** A stock change's item and location; a refund's restock names the location alone. */
export type CardStockIds = { inventoryItemId?: string | undefined; locationId: string }

export type CardStockRequest = CardStockIds & { accountId: 'shopify:store'; shop: string }

/** The names read for `CardStockIds`: each absent when the store didn't answer for it. */
export type CardStockFacts = {
  item?: { id: string; product: string; variant: string; sku: string | null }
  location?: { id: string; name: string }
}

/**
 * How a restocked line goes back, as the person approves it: a `cancel` of units that haven't shipped, or a `return` of
 * units that have.
 */
export type RestockAs = 'cancel' | 'return'

/** What a refund's check reads of its arguments. */
export type RefundAsk = {
  orderId: string
  lines: { lineItemId: string; quantity: number; restockAs?: RestockAs | undefined }[]
  shippingMinor?: number | undefined
  amount: { minor: number; currency: string }
  restock: boolean
}

/**
 * One order as the card shows it: its name ("#3901"), its customer's display name (null for a guest order, a deleted
 * customer, or a write app without `read_customers`) and its current total in the shop's currency (Shopify's decimal
 * string). `found: false`: no order has that id (deleted, or never existed).
 */
export type CardOrderFacts =
  | { id: string; found: true; name: string; customer: string | null; total: { amount: string; currencyCode: string } | null }
  | { id: string; found: false }

/**
 * One product variant: its product's title, its own title and its SKU; or a product as a whole, its title alone (`variant`
 * is empty). `found: false`: nothing has that id.
 */
export type CardVariantFacts =
  | { id: string; found: true; product: string; variant: string; sku: string | null }
  | { id: string; found: false }

/**
 * Upstream text, capped (`CARD_FACTS_CAPS`) and otherwise as Shopify holds it: the product runs its own text rules on
 * every string before it stores one. A list is `null` when it wasn't read: none asked, or (variants) the write app lacks
 * `read_products`. Orders need only `write_orders` (it grants reads); their customers need `read_customers` as well,
 * and Shopify's protected customer data access for the name.
 */
export type CardFacts = { orders: CardOrderFacts[] | null; variants: CardVariantFacts[] | null; refund?: CardRefundFacts }

/** One line of an order, as it was sold, and the units `left` to refund. `found: false`: the store answered nothing for that id. */
export type CardLineFacts =
  | { id: string; found: true; product: string; variant: string; sku: string | null; left: number }
  | { id: string; found: false }

/**
 * Why the store would refuse a refund as it's asked. `order`: no such order. `currency`: it wasn't paid in the shop's
 * currency. `quantity`: more units than are left. `amount_changed`: another amount than Shopify's own for these lines.
 * `transactions`: no payment to refund it to. `restock_part_fulfilled`: a line to restock has shipped and unshipped units.
 * `shipping_changed`: a line to restock isn't as its `restockAs` says (it shipped since, or hasn't yet).
 */
export type RefundProblem = 'order' | 'currency' | 'quantity' | 'amount_changed' | 'transactions' | 'restock_part_fulfilled' | 'shipping_changed'

/**
 * One of the order's payments a refund goes back to: its name as Shopify shows it and how much of the refund it takes.
 * `manual`: it was paid outside Shopify (cash on delivery, a bank transfer), so Shopify only records the refund.
 */
export type CardPaymentFacts = { name: string; minor: number; manual: boolean }

/**
 * `suggestedMinor`: what Shopify would refund for these lines and this shipping, tax and discounts counted, in the asked
 * currency. `payments`: where it would go; empty with a `problem`.
 */
export type CardRefundFacts = { problem: RefundProblem | null; suggestedMinor: number | null; lines: CardLineFacts[]; payments: CardPaymentFacts[] }

/** The longest string `cardFacts` answers, in UTF-8 bytes of its JSON (as the read tools' caps). */
export const CARD_FACTS_CAPS = { orderName: 40, customer: 120, product: 120, variant: 40, sku: 64, payment: 60, location: 60 } as const

// ---- Notices to listed Slack channels ----

/** The app link kinds (app/shared/notify/links.ts `LINK_KINDS`, written out here; a hub test checks they agree). */
export type NoticeLinkKind = 'approval' | 'chat' | 'today' | 'activity' | 'routine'

export type SlackChannel = { id: string; name: string; isMember: boolean; shared: boolean; archived: boolean; private: boolean }

/** The account is the brand's Slack connection, the hub's word (connectors/slack/connection.ts): the caller names none. */
export type PostNoticeRequest = {
  channelId: string
  /** Bounded but unescaped (the hub escapes once). */
  title: string
  text: string
  link?: { kind: NoticeLinkKind; id?: string }
  /** The server's notice id, `n_` + 128 random bits. */
  noticeId: string
}

/**
 * Product Worker server code only, bound as `HUB_DELIVERY`; re-exported from index.ts by an orchestrator line.
 * `scope.kind` must be `server`. Each runs on the brand's Slack connection (ConnectGateway.listAccounts' `slack` row);
 * with none, `not_configured`. A refused channel is `connect_refused` with one of `shared_channel`, `archived`,
 * `not_public`, `not_member`, `not_found` after the message's `: `. Nothing here returns a token or an upstream body.
 */
export interface DeliveryGateway {
  postNotice(scope: CallerScope, req: PostNoticeRequest): Promise<HubResult<{ ts: string }>>
  listChannels(scope: CallerScope, req: { cursor?: string }): Promise<HubResult<{ channels: SlackChannel[]; nextCursor: string | null }>>
  checkChannel(scope: CallerScope, req: { channelId: string }): Promise<HubResult<SlackChannel>>
  /** The teammate in Slack: one call as Inhouse's own bot (connectors/slack/bot.ts). */
  slackBot<K extends SlackBotDo>(scope: CallerScope, call: SlackBotCall<K>): Promise<HubResult<SlackBotAnswers[K]>>
}

/**
 * What the bot can be asked, and nothing else: each call's arguments are checked by the hub, and each answer holds only the
 * named fields, never a token or a Slack body. `text` is what a notification shows; `blocks` are Slack's own (checked here
 * only for size: the product builds them). `not_configured`: this brand has no Slack app for the teammate.
 */
export type SlackBotAsks = {
  /** The workspace the bot is in, and this brand's address. Refused `workspace_mismatch` when it isn't the one this brand is pinned to. */
  whoami: Record<never, never>
  channels: { cursor?: string }
  channel: { channelId: string }
  /** Joins a public channel, so its messages reach us. */
  join: { channelId: string }
  person: { userId: string }
  post: { channelId: string; threadTs?: string; text: string; blocks: unknown[] }
  /** Shown to one person only, and gone when they reload Slack. */
  whisper: { channelId: string; userId: string; threadTs?: string; text: string; blocks: unknown[] }
  edit: { channelId: string; ts: string; text: string; blocks: unknown[] }
  remove: { channelId: string; ts: string }
  /** Opens a form, within 3 seconds of the click `triggerId` came from. */
  form: { triggerId: string; view: Record<string, unknown> }
  /** The messages of a thread before `beforeTs`, oldest first, the last 30 read at most. */
  thread: { channelId: string; threadTs: string; beforeTs: string }
  sendFile: { channelId: string; threadTs: string; name: string; bytes: ArrayBuffer }
  readFile: { fileId: string; maxBytes: number }
  /** Sign in with Slack, for linking a person: the address to send their browser to. */
  linkStart: { state: string; nonce: string }
  /** The person the returned `code` proves, only when it was made for `nonce` and is in this brand's workspace. */
  linkFinish: { code: string; nonce: string }
}
export type SlackPerson = {
  userId: string
  /** The name shown in Slack: for display, never to tell who someone is. */
  name: string
  /** `member`: a full member of the brand's own workspace. Anything Slack doesn't say plainly is not one. */
  kind: 'member' | 'guest' | 'bot' | 'outside' | 'gone'
}
export type SlackBotAnswers = {
  whoami: { teamId: string; userId: string; origin: string }
  channels: { channels: SlackChannel[]; nextCursor: string | null }
  channel: SlackChannel
  join: SlackChannel
  person: SlackPerson
  post: { ts: string }
  whisper: Record<never, never>
  edit: Record<never, never>
  remove: Record<never, never>
  form: Record<never, never>
  /** `cut`: the thread is too long to read to `beforeTs`, so the messages just before it are missing. */
  thread: { messages: { userId: string | null; text: string; ts: string }[]; cut: boolean }
  sendFile: { fileId: string }
  readFile: { name: string; type: string; bytes: ArrayBuffer }
  linkStart: { url: string }
  linkFinish: { teamId: string; person: SlackPerson }
}
export type SlackBotDo = keyof SlackBotAsks
export type SlackBotCall<K extends SlackBotDo = SlackBotDo> = { [D in K]: { do: D } & SlackBotAsks[D] }[K]

// ---- The write entrypoint's contract ----

/**
 * The writes the hub runs: defined once, in `shared/packs/installed.ts` (the core's two and every
 * installed pack's, in their `order`), and re-exported here so no import site changes. The product may only
 * `import type` from this file, so the list can't live here. The server's operation table is typed
 * `Record<WriteOperationKey, OperationEntry>`.
 */
export { HUB_OPERATIONS as WRITE_OPERATIONS } from '../../shared/packs/installed.ts'
export type { HubOperationKey as WriteOperationKey } from '../../shared/packs/installed.ts'

/**
 * One send from the outbox dispatcher (`app/server/outbox/dispatch.ts`, the only holder of `HUB_WRITE`). `actionId` and
 * `attempt` name the outbox row and its claim; `expect.connectedAtMs` is the account generation the action was approved
 * on (the hub refuses when it changed). `expect.shop`: for a Shopify write, the store
 * handle the action was approved for (its permission scope); the hub refuses when its write app now points at another
 * store, even with no request since. `args` is checked per operation by the hub, strictly.
 *
 * For batches and retries:
 * - `item`: one item of a batch, `n` of `of` (1-based; `of` is the batch's `approved_upto`, at most the ceiling's
 *   `batch_max`, 500); `requestId` is then `<actionId>:<n>` and `args` are that item's own arguments (one hub call per
 *   item). Absent for a single action.
 * - `idempotencyKey`: the upstream idempotency key, `<actionId>:<n>` (`n` = 1 for a single action), the same on every
 *   attempt, so a person's later "try again" can't apply twice. Sent for an operation whose mutation takes one
 *   (`inventoryAdjustQuantities`, `refundCreate`); the hub ignores it elsewhere. Never a reason to resend by itself.
 *
 * `expect.generation`, `expect.defHash` and `expect.policyRev` pin an MCP write to the connection's
 * generation, the tool's confirmed hash and the connection's policy revision it was approved under; the hub checks all
 * three against the record at the send (a change is `sent: 'no'`). `expect.authority` says what let it out: `switch` (the
 * tool is On, no per-call approval), accepted only while the tool is still `write`; `approval` (a person's OK), accepted
 * while it is `write` or `ask`. All four or none.
 */
export type WriteRequest = {
  actionId: string
  attempt: number
  requestId: string
  accountId: string
  expect: { connectedAtMs: number; shop?: string; generation?: number; defHash?: string; policyRev?: number; authority?: 'switch' | 'approval' }
  operation: WriteOperationKey
  args: unknown
  item?: { n: number; of: number }
  idempotencyKey?: string
  /**
   * The person the write acts for (the row's asker): a personal connection's write goes out only when it is the
   * connection's `owner`. Absent: no personal connection's write goes out (fails closed).
   */
  actingMemberId?: string
}

export type SlackPosted = { ts: string; bot: boolean }

/**
 * `value.ref` is a safe ref only (tag names, a channel name, a message time), never an upstream body; a connected
 * write's `value.result` is the server's text (`WRITE_RESULT_MAX_BYTES`). `sent: 'no'` only
 * when the hub is sure nothing went out; everything else is `'unknown'`.
 *
 * Throttled: an upstream that throttled the call and ran nothing (Shopify's `THROTTLED`, HTTP 429) is
 * `{ code: 'rate_limited', retryAfterMs?, sent: 'no' }`. `retryAfterMs` is optional (Shopify's GraphQL `THROTTLED` names
 * no wait) and, when present, a whole number of milliseconds up to a day. The batch tries that item again after
 * `THROTTLE_WAIT_MS.default` when it's absent, and clamps any value to `THROTTLE_WAIT_MS.min` to `.max`. A throttle
 * that may have run something is `sent: 'unknown'` like any other unclear answer.
 *
 * `value.post`: a Slack post's own answer, which message it is and whether Inhouse's bot posted it (only the bot can edit
 * it later) or the brand's Slack connection did.
 */
export type WriteResult = { ok: true; value: { ref: string; result?: string; isError?: true; links?: string[]; post?: SlackPosted } } | { ok: false; error: HubError; sent: 'no' | 'unknown' }

/**
 * A connected write's `value.result`: the server's answer (its text parts and `structuredContent`), joined, at most this
 * many UTF-8 bytes, cut as a read's answer is (registry/cut.ts; the same 128 KB as `MAX_RESULT_BYTES`). Outside data: the product hands it only to the waiting turn, framed as such, after its taint
 * capture; a card, the audit log, Activity and a resume turn keep `ref` only.
 */
export const WRITE_RESULT_MAX_BYTES = 128 * 1024

/** How long a batch waits before it tries a throttled item again (see `WriteResult`). */
export const THROTTLE_WAIT_MS = { default: 2_000, min: 1_000, max: 60_000 } as const

/** Bound as `HUB_WRITE`, its own named entrypoint. `ReadGateway` never writes. */
export interface WriteGateway {
  runAction(req: WriteRequest): Promise<WriteResult>
}

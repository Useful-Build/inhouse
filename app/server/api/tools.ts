// The Tools page's server side: route C reads the tools (the hub's accounts, the product's
// `connector_accounts` rows and the catalog, merged, never inventing a tool), route D pauses or resumes one, route E
// disconnects a connection (a built-in tool's credentials are the deployment's config: not disconnectable). Routes D
// and E take the hub's account id (`:accountId`). A sign-in's return is in `api/connect.ts`, not here. Writes are an
// Admin's; a Member reads (the composer needs the list).
//
// Slack (open-tools T3b) is a connection by address: it is listed with the connections below, and the hub's accounts
// name the brand's Slack connection (connector `slack`), whose channel route C lists where notices reach the team.
//
// The gateway and the D1 side arrive as ports (`ToolsDeps`), built per request by the wiring
// (`toolsHandlers(resolve)`), so the merge rules and the guards run in plain tests with a fake hub.
//
// Route C also runs the connections' sync (db/tool-connections.ts) and lists each tool connected
// by address that the hub's answer names, in `details` under its account id (`mcp:<slug>`), with the hub's state, path,
// trust, pause and how many of its confirmed tools changed (`connection`). It isn't put in `connected`: the hub gives a
// connection no connect date, and a connected tool needs one. A sync that fails never takes the page down: it's logged,
// the page lists the built-in tools alone and says so (`connectionsUnreadable`), and the copy's rows are never shown instead.
//
// Routes D and E also take a connection's id (`mcp:<slug>`), by the same callers. Its
// "before" state is the hub's own record (`getConnection`); pause is a policy change there (any call in flight stops),
// and disconnect drops the credential it holds (a connection with none, or none yet, has nothing to disconnect: 409).
import { ToolPausedInputSchema } from '../../shared/contract/tools.ts'
import type { ToolChannel, ToolConnectionDetail, ToolDetail, ToolsData } from '../../shared/contract/tools.ts'
import type { StageIndex } from '../../shared/contract/common.ts'
import { z } from 'zod'
import { readBody, writer } from '../db/handler-kit.ts'
import type { At } from '../db/members.ts'
import { apiError, apiJson } from '../http.ts'
import type { Handler, HandlerContext } from '../routes.ts'
import type { AccountSummary, ConnectGateway, ConnectionPath, ConnectionState, ConnectionView, HubError } from '../../hub/index/contract.ts'
import { ConnectionIdSchema } from '../../shared/contract/connections.ts'
import type { LogoKey } from '../../shared/known-logo.ts'
import { catalogEntry } from '../../shared/catalog.ts'
import type { ConnectorAccount } from '../db/connector-accounts.ts'
import type { ToolConnectionStore, UnreadableConnection } from '../db/tool-connections.ts'
import { safeError } from '../safe-error.ts'
import { actorOf } from './tool-connections/kit.ts'
import { askIcons } from './tool-connections/icon.ts'
import { TOOL_CATALOG, catalogByAccount } from './tools-catalog.ts'
import { withTestShopConnectInWorker } from '@test-shop'
import type { CatalogEntry } from './tools-catalog.ts'

/**
 * The ConnectGateway methods these routes call (contract in app/hub/index/contract.ts). `getConnection`:
 * routes D and E read a connection's "before" state with it; absent, they refuse a connection's id (404).
 */
export type ToolsGateway = Pick<ConnectGateway, 'listAccounts' | 'setPaused' | 'disconnect'> & Partial<Pick<ConnectGateway, 'getConnection'>>

/**
 * Route 70's ports over the env's `HUB_CONNECT`: `gateway` is the binding as it is, and `listView`
 * is route C's read. In the test and eval builds only, that read carries the test shop override the turns' reads and
 * prompt carry (`@test-shop` withTestShopConnectInWorker), so the graded runners' store check reads exactly the account
 * the turns use; every other build gets the off module (the binding as it is). It takes no options of its own (route C
 * sends none; the override is the only one). Pause and disconnect keep the binding's own read and write.
 */
export function toolsDepsOf(env: { HUB_CONNECT?: unknown; INHOUSE_TEST_BUILD?: string }): { gateway: ToolsGateway; listView: Pick<ToolsGateway, 'listAccounts'> } {
  const gateway = env.HUB_CONNECT as ToolsGateway
  const view = withTestShopConnectInWorker(gateway, env)
  return { gateway, listView: { listAccounts: scope => view.listAccounts(scope) } }
}
// `disconnect` must be idempotent: route E calls it again on a retry after a failed row write (the hub is already
// `disconnected`).

/** What the page reads of a `connector_accounts` row (the connector-account store's `ConnectorAccount`). */
export type ConnectorAccountRow = Pick<ConnectorAccount, 'accountId' | 'connector' | 'lastState' | 'lastStateAtMs' | 'connectedBy' | 'connectedAtMs'>

/** What route D and route E write to the audit log (`app/shared/contract/audit.ts`'s two new actions). */
export type ToolsAuditArgs =
  | { action: 'tools.pause'; accountId: string; paused: boolean }
  | { action: 'tools.disconnect'; accountId: string; revoked: boolean }

/** Who paused a tool and when, from its newest `tools.pause` audit line. */
export interface ToolPause { by: string; atMs: number }

/** The D1 side. Implemented over the stores by `tools-accounts.ts` (the connector-account store owns the table). */
export interface ToolsAccounts {
  list(): Promise<ConnectorAccountRow[]>
  /** The write operations enabled for the brand (`permission_ceiling`); a tool with one `acts`. */
  enabledOperations(): Promise<readonly string[]>
  /** When the agent last made an allowed read of the store, from its own tool calls; null: none kept. */
  lastStoreRead(): Promise<number | null>
  /** The audit line for a pause that changed something, target kind `connector`. */
  recordPause(at: At, accountId: string, line: ToolsAuditArgs): Promise<void>
  /** Each currently paused connector account's newest pause line: who paused it and when. */
  lastPauses(): Promise<Readonly<Record<string, ToolPause>>>
  /**
   * Route E's write in one batch: the row's `last_state = 'disconnected'`, `disconnected_by`, `disconnected_at_ms`,
   * `rev + 1` (an upsert: the row may not exist yet), and the audit line.
   */
  recordDisconnect(at: At, accountId: string, connector: string, line: ToolsAuditArgs): Promise<void>
}

/** One tool connected by address, as route C's sync read it now (the hub's word, the copy's text). */
export interface RuntimeConnection {
  id: string
  name: string
  about: string
  state: ConnectionState
  path: ConnectionPath
  trusted: boolean
  paused: boolean
  /** How many of its tools the hub hides because they changed since they were confirmed. */
  changed: number
  /** A personal connection's owner (the hub's word); null for everyone's. */
  owner: string | null
  /** The vendor logo (a key in public/logos) its exact address earns; absent for an unknown address. */
  logo?: LogoKey
  /** The tool's own icon's hash (route 176), only without a logo. Absent: none. `iconDue`: the hub should fetch one now. */
  icon?: string
  iconDue?: true
  /** Why the hub's last try failed (`failureReason`); absent: none recorded. */
  lastError?: ToolConnectionDetail['lastError']
  /** The hub remembers scopes a call was refused for: the next sign-in asks them. */
  stepUp?: true
  /** When the hub last answered a read, in ms; absent: never. */
  lastReadAtMs?: number
  /** The leak guard left its tools out of the agent's list (the copy's `tools_left_out`); absent: offered. */
  toolsLeftOut?: true
  /** The hub reaches it through a connector Inhouse builds, not an address. */
  built?: true
  /** Never connected, at a server the catalog has closed: nobody can finish it, so route C doesn't list it. */
  closedUnfinished?: true
}

/**
 * The hub's recorded failure as the Tools page words it: a reason from the connect list where one fits (so the page says it
 * in the same sentence as the connect screens), `other` for a code with no reason of its own. Never text from the server.
 */
export function failureReason(code: string): NonNullable<ToolConnectionDetail['lastError']> {
  switch (code) {
    case 'upstream_unavailable': return 'unreachable'
    case 'rate_limited': return 'rate_limited'
    case 'upstream_malformed': return 'list_unreadable'
    case 'upstream_version_mismatch': return 'version_unsupported'
    case 'upstream_rejected': return 'server_refused'
    case 'credentials_rejected': case 'needs_key': return 'credential_rejected'
    case 'client_fault': return 'client_not_accepted'
    case 'connect_refused': return 'signin_refused'
    case 'result_too_large': return 'answer_too_large'
    default: return 'other'
  }
}

/** Route C's sync of the connections (the hub's list into the copy), and what it read. */
export interface ToolsConnections {
  /** `now`: the clock, read by the sync once the hub has answered (its freshness stamp). */
  sync(at: { requestId: string; now(): number }): Promise<{ ok: true; listed: RuntimeConnection[]; unreadable?: readonly UnreadableConnection[] } | { ok: false; code: string }>
  /**
   * Finishes a removed member's personal connections that the removal left (its hub call failed), for the connections
   * this sync listed and those it named unreadable. Absent: nothing is retried.
   */
  removeLeft?(c: HandlerContext, listed: readonly RuntimeConnection[], unreadable: readonly UnreadableConnection[]): Promise<void>
  /** Asks the hub, in the background, for the icons these connections lack (tool-connections/icon.ts). Absent: never asked. */
  askIcons?(c: HandlerContext, listed: readonly RuntimeConnection[]): void
}

/** The connections port over the env's `HUB_CONNECT` and the request's copy store (route C's wiring line). */
export function toolsConnectionsOf(env: { HUB_CONNECT?: unknown }, store: Pick<ToolConnectionStore, 'sync'>): ToolsConnections {
  return {
    async sync({ requestId, now }) {
      const r = await store.sync({
        hub: env.HUB_CONNECT as Pick<ConnectGateway, 'listConnections'>, requestId, now,
        log: e => console.error({ ...e, requestId }),
      })
      if (!r.ok) return r
      return {
        ok: true,
        unreadable: r.unreadable ?? [],
        listed: r.listed.map(({ hub, text, toolsLeftOut }) => ({
          id: hub.accountId, name: text.name, about: text.about, state: hub.state, path: hub.path, trusted: hub.trusted,
          paused: hub.paused, changed: hub.tools.filter(t => t.hidden === 'changed').length, owner: hub.owner, ...(hub.logo === undefined ? {} : { logo: hub.logo }),
          ...(hub.lastError ? { lastError: failureReason(hub.lastError.code) } : {}),
          ...(hub.stepUp !== undefined && hub.stepUp.length > 0 ? { stepUp: true as const } : {}),
          ...(hub.lastReadAtMs != null ? { lastReadAtMs: hub.lastReadAtMs } : {}), ...(toolsLeftOut ? { toolsLeftOut: true as const } : {}),
          ...(hub.transport === 'connector' ? { built: true as const } : {}), ...(hub.closedUnfinished ? { closedUnfinished: true as const } : {}),
          ...(hub.icon === undefined ? {} : { icon: hub.icon }), ...(hub.iconDue ? { iconDue: true as const } : {}),
        })),
      }
    },
    askIcons: (c, listed) => askIcons(c, env.HUB_CONNECT, listed),
  }
}

export interface ToolsDeps {
  /** The hub's own accounts: pause and disconnect act on them, and read them for their "before" state. */
  gateway: ToolsGateway
  /**
   * Route C's list read, when it differs from `gateway`: in test and eval builds it carries the test shop
   * override (toolsDepsOf), so the graded runners' store check reads the account the turns use. Absent: `gateway`.
   */
  listView?: Pick<ToolsGateway, 'listAccounts'>
  accounts: ToolsAccounts
  /** The connections' sync, run by route C. */
  connections: ToolsConnections
}

/** The hub's state TTL for a connect in progress: an older `connecting` row is an abandoned connect. */
export const CONNECT_STATE_TTL_MS = 10 * 60 * 1000

const instant = (ms: number): { iso: string; ms: number } => ({ iso: new Date(ms).toISOString(), ms })
/** `lastRead.default`, for a tool with no read recorded: the page then has no "Last read". */
const NEVER_READ = instant(0)

const SLACK_CHANNEL_DESC = 'Notices reach your team in the channels your admin lists.'
/** The contract's legacy `need`: kept so the shape is unchanged, never read by the product, which has no stages. */
const SLACK_CHANNEL_NEED: StageIndex = 1

/**
 * `ToolsData` from the hub's accounts, the product's rows and the catalog, at `nowMs` (injected). A tool shows only when the
 * hub returned its account and says it's configured; every key in the lists names such an account. No timestamp is
 * invented: a time the hub and the row can't give is never replaced by the clock.
 */
export function buildToolsData(input: { accounts: readonly AccountSummary[]; rows: readonly ConnectorAccountRow[]; nowMs: number; enabled?: readonly string[]; connections?: readonly RuntimeConnection[]; connectionsUnreadable?: true; pauses?: Readonly<Record<string, ToolPause>>; lastStoreRead?: number | null }): ToolsData {
  const { nowMs } = input
  // An operation key starts with its connector (`shopify.order.tag_add`). None given: none enabled, the N2 default.
  const acting = new Set((input.enabled ?? []).map(op => op.split('.')[0]))
  const hub = new Map(input.accounts.map(a => [a.accountId, a] as const))
  const rows = new Map(input.rows.map(r => [r.accountId, r] as const))

  const connected: string[] = []
  const beingConnected: string[] = []
  const connection: ToolsData['connection'] = {}
  const catalog: ToolsData['catalog'] = []
  const details: ToolsData['details'] = {}
  const channels: ToolChannel[] = []
  let readable = 0

  for (const e of TOOL_CATALOG) {
    const a = hub.get(e.accountId)
    if (!a || !a.configured) continue
    const row = rows.get(e.accountId)
    const s = a.status
    const connectedAtMs = s.connectedAt?.ms ?? row?.connectedAtMs ?? null
    // The contract: connected implies `since` (the client throws on a connected tool with no date). The hub gives a
    // client-credentials account its first grant's time, an OAuth one its connect time; else a `connected` row's time (the
    // Slack channel below uses the same). A failed row's time is a failure, never a connect date. An account with none (a
    // first grant that failed, nothing ever connected) is not connected: it reads as a catalog entry, and its details say
    // when its login failed.
    const sinceMs = connectedAtMs ?? (row?.lastState === 'connected' ? row.lastStateAtMs : null)
    const isConnected = (s.state === 'active' || s.state === 'failed') && sinceMs !== null
    // A failed or reconnect-needing tool with a fresh connecting row is in `connected` (with its failed state) AND in
    // `beingConnected`: a reconnect is in progress.
    const connecting = row?.lastState === 'connecting' && nowMs - row.lastStateAtMs <= CONNECT_STATE_TTL_MS
    const connectedBy = s.connectedBy ?? row?.connectedBy ?? null

    if (isConnected) {
      connected.push(e.key)
      if (s.state === 'failed' || s.needsReconnect) {
        // The contract's `since` is required: the hub's error time, else the row's, else when it was connected (never the
        // clock). Rare: a failure the hub gave no time for.
        connection[e.key] = { status: 'disconnected', since: instant(s.lastError?.at.ms ?? row?.lastStateAtMs ?? sinceMs) }
      } else if (s.state === 'active' && !s.paused) {
        readable += 1
      }
    } else if (!connecting) {
      catalog.push({ k: e.key, name: e.name, desc: e.desc, category: e.category, need: e.need, accountId: e.accountId })
    }
    if (connecting) beingConnected.push(e.key)

    // Details for a tool with a history: connected, being connected, or that has an account row or a hub state of its own
    // (failed or refused first connect, disconnected, a failed revoke). A tool nobody has connected has none: it
    // is a catalog entry only, and the UI has no page for it.
    if (!isConnected && !connecting && s.state === 'empty' && row === undefined) continue
    const d: ToolDetail = { accountId: e.accountId, name: e.name, desc: e.desc, category: e.category, ex: e.ex, read: e.read, draft: e.draft, run: e.run, conn: e.conn, site: e.site }
    if (isConnected) d.since = instant(sinceMs)
    else if (s.state === 'failed' && s.lastError) d.loginFailedAt = s.lastError.at
    if (connecting && row) d.liveBy = instant(row.lastStateAtMs + CONNECT_STATE_TTL_MS)
    if (connectedBy !== null) d.connectedBy = connectedBy
    if (s.revokeFailedAt !== null) d.revokeFailed = true
    if (isConnected) d.paused = s.paused
    const pause = isConnected && s.paused ? input.pauses?.[e.accountId] : undefined
    if (pause !== undefined) { d.pausedBy = pause.by; d.pausedAt = instant(pause.atMs) }
    if (acting.has(e.key)) d.acts = true
    details[e.key] = d
  }

  // The brand's Slack connection is also a channel: where notices reach the team, once it's usable. `since` is required
  // by the contract: the hub's connection date, else Slack isn't listed as a channel yet.
  const slack = input.accounts.find(a => a.connector === 'slack')
  if (slack && slack.status.state === 'active' && !slack.status.needsReconnect && slack.status.connectedAt !== null) {
    channels.push({ key: 'slack', name: 'Slack', desc: SLACK_CHANNEL_DESC, need: SLACK_CHANNEL_NEED, since: instant(slack.status.connectedAt.ms), site: 'slack.com' })
  }

  // Each tool connected by address the hub listed, by its account id, with the hub's word. A paused one lists no tools, so
  // its left-out mark can't clear and isn't shown: "Access paused" says all there is. Never in
  // `connected` (no connect date), `catalog` or `channels`.
  for (const c of input.connections ?? []) {
    const pause = c.paused ? input.pauses?.[c.id] : undefined
    // The hub gives a logo to a known address only, by the catalog's key, so the logo says which entry this is.
    const known = c.logo === undefined ? null : catalogEntry(c.logo)
    details[c.id] = {
      accountId: c.id, name: c.name, desc: c.about, ...(known === null ? {} : { category: known.category }), ex: known === null ? [] : [...known.questions], read: '', draft: '', run: '', conn: '', site: '', paused: c.paused,
      ...(pause === undefined ? {} : { pausedBy: pause.by, pausedAt: instant(pause.atMs) }),
      connection: { id: c.id, state: c.state, path: c.path, trusted: c.trusted, changed: c.changed, ...(c.owner !== null ? { personal: true as const } : {}), ...(c.logo === undefined ? {} : { logo: c.logo }), ...(c.icon === undefined ? {} : { icon: c.icon }),
        ...(c.lastError === undefined ? {} : { lastError: c.lastError }), ...(c.stepUp ? { stepUp: true as const } : {}),
        ...(c.lastReadAtMs === undefined ? {} : { lastRead: instant(c.lastReadAtMs) }), ...(c.toolsLeftOut && !c.paused ? { leftOut: true as const } : {}), ...(c.built ? { built: true as const } : {}) },
    }
  }

  // A call made since the login failed read nothing, and one from before this connection read another one, maybe another store.
  const storeRead = input.lastStoreRead ?? null
  const lost = connection.shopify
  const since = details.shopify?.since
  const lastRead: ToolsData['lastRead'] = { default: NEVER_READ, ...(storeRead !== null && connected.includes('shopify') && (since === undefined || storeRead >= since.ms) && (lost === undefined || storeRead < lost.since.ms) ? { shopify: instant(storeRead) } : {}) }

  // `readDone` is a STUB: the tools the agent can read now (active, not paused, no reconnect needed),
  // until the morning check records what it has read.
  return {
    connected, channels, beingConnected, lastRead, catalog, details, connection, setup: {}, readDone: readable,
    ...(input.connectionsUnreadable ? { connectionsUnreadable: true as const } : {}),
  }
}

// ---- Handlers ----

const NoBody = z.object({}).strict()

const scopeOf = (c: HandlerContext, job: string) => ({ kind: 'server' as const, job, requestId: c.requestId })

/**
 * The hub's failure as the API's: `not_configured` is a 409 with its reason, `rate_limited` a 429 (with `Retry-After`
 * when the hub gives one), an unreachable hub 503, the rest 500.
 */
export function hubFailure(error: HubError): Response {
  switch (error.code) {
    case 'not_configured': return apiError('conflict', { reason: 'not_configured' })
    case 'rate_limited': return apiError('rate_limited', error.retryAfterMs === undefined ? {} : { headers: { 'Retry-After': String(Math.max(1, Math.ceil(error.retryAfterMs / 1000))) } })
    case 'upstream_unavailable': return apiError('unavailable')
    case 'upstream_malformed': return apiError('bad_answer')
    default: return apiError('unknown')
  }
}

/** The catalog entry a path's `:accountId` names: the hub's account id only (a connector key is unknown, 404). */
const entryOf = (param: string | undefined): CatalogEntry | undefined => (param === undefined ? undefined : catalogByAccount(param))

/**
 * The connections the sync read now, or null when it failed (the hub refused or its answer couldn't be read, or D1
 * threw). A failure is logged and never takes the page down: the page lists the built-in tools and says the
 * connections couldn't be read (`connectionsUnreadable`), and never falls back to the copy's rows.
 */
async function syncedConnections(deps: ToolsDeps, c: HandlerContext): Promise<{ listed: RuntimeConnection[]; unreadable: readonly UnreadableConnection[] } | null> {
  try {
    const r = await deps.connections.sync({ requestId: c.requestId, now: () => Date.now() })
    if (r.ok) return { listed: r.listed, unreadable: r.unreadable ?? [] }
    console.error({ event: 'tool_connections_unreadable', requestId: c.requestId, code: r.code })
  } catch (err) {
    console.error({ event: 'tool_connections_unreadable', requestId: c.requestId, error: safeError(err) })
  }
  return null
}

export function toolsHandlers(resolve: (c: HandlerContext) => ToolsDeps): { listTools: Handler; setToolPaused: Handler; disconnectTool: Handler } {
  /** Route C, `GET /api/tools`. A query string is ignored. */
  const listTools: Handler = async c => {
    const deps = resolve(c)
    // The connections' copy is synced when the Tools page loads, beside the other reads.
    const [hub, rows, enabled, pauses, synced, lastStoreRead] = await Promise.all([
      (deps.listView ?? deps.gateway).listAccounts(scopeOf(c, 'tools.list')), deps.accounts.list(), deps.accounts.enabledOperations(), deps.accounts.lastPauses(), syncedConnections(deps, c), deps.accounts.lastStoreRead(),
    ])
    if (!hub.ok) return hubFailure(hub.error)
    if (synced !== null) {
      // After the answer: a retry that fails is logged and never takes the page down, and the next load tries again.
      const retry = deps.connections.removeLeft?.(c, synced.listed, synced.unreadable)
      if (retry !== undefined) {
        c.ctx.waitUntil(retry.catch(err => {
          console.error({ event: 'owned_connections_retry_failed', requestId: c.requestId, error: safeError(err) })
        }))
      }
    }
    // A personal connection is listed to its owner only: another person, an Admin included, never sees it here. The hub
    // refuses them every call on it anyway; any Admin can still remove it (route 171) by its id.
    const me = c.principal.kind === 'person' ? c.principal.memberId : null
    const visible = synced?.listed.filter(x => (x.owner === null || x.owner === me) && x.closedUnfinished !== true)
    if (visible !== undefined) deps.connections.askIcons?.(c, visible)
    return apiJson(buildToolsData({ accounts: hub.value, rows, nowMs: c.nowMs, enabled, pauses, lastStoreRead, ...(visible === undefined ? { connectionsUnreadable: true } : { connections: visible }) }))
  }

  /**
   * Route D, `PUT /api/tools/:accountId/paused` `{ paused }`: an Admin. Last write wins, no `ifRev`. A repeat that
   * changes nothing (the hub already held that state) writes no audit line.
   */
  const setToolPaused: Handler = async c => {
    if (!actorOf(c)) return apiError('forbidden')
    if (isConnectionId(c.params.accountId)) return setConnectionPaused(c, c.params.accountId)
    const entry = entryOf(c.params.accountId)
    if (!entry) return apiError('not_found')
    const body = await readBody(c.request, ToolPausedInputSchema)
    if ('error' in body) return body.error
    const deps = resolve(c)
    const before = await deps.gateway.listAccounts(scopeOf(c, 'tools.pause'))
    if (!before.ok) return hubFailure(before.error)
    const was = before.value.find(a => a.accountId === entry.accountId)
    if (!was || !was.configured) return apiError('conflict', { reason: 'not_configured' })
    const r = await deps.gateway.setPaused(scopeOf(c, 'tools.pause'), entry.accountId, body.ok.paused)
    if (!r.ok) return hubFailure(r.error)
    // The line follows the change: a failed write answers 5xx with the change made (a retry then sees no change and
    // writes no line, so a lost line is the stated residual).
    if (was.status.paused !== r.value.paused) {
      await deps.accounts.recordPause(writer(c), entry.accountId, { action: 'tools.pause', accountId: entry.accountId, paused: r.value.paused })
    }
    return apiJson({ paused: r.value.paused })
  }

  /**
   * Route E, `POST /api/tools/:accountId/disconnect`: an Admin, a connection only. A built-in tool's credentials are the
   * deployment's config, so its id answers 409 `not_disconnectable`.
   */
  const disconnectTool: Handler = async c => {
    if (!actorOf(c)) return apiError('forbidden')
    if (isConnectionId(c.params.accountId)) return disconnectConnection(c, c.params.accountId)
    if (!entryOf(c.params.accountId)) return apiError('not_found')
    const body = await readBody(c.request, NoBody)
    if ('error' in body) return body.error
    return apiError('conflict', { reason: 'not_disconnectable' })
  }

  /** The hub's record of a connection now, by the caller's actor: the view, or the answer that refuses the route. */
  const connectionNow = async (c: HandlerContext, deps: ToolsDeps, accountId: string, job: string): Promise<{ view: ConnectionView; scope: ReturnType<typeof scopeOf> & { actingMemberId: string } } | { refused: Response }> => {
    const actor = actorOf(c)
    if (!deps.gateway.getConnection || !actor) return { refused: apiError('not_found') }
    const r = await deps.gateway.getConnection(scopeOf(c, job), { actor, accountId })
    if (!r.ok) return { refused: r.error.code === 'unknown_tool' ? apiError('not_found') : hubFailure(r.error) }
    // The hub checks a personal connection's owner again on the change itself, against this acting member.
    return { view: r.value, scope: { ...scopeOf(c, job), actingMemberId: actor.memberId } }
  }

  /** Route D on a connection: the hub's record is the "before" state; a change writes one line, as for a tool. */
  const setConnectionPaused = async (c: HandlerContext, accountId: string): Promise<Response> => {
    const body = await readBody(c.request, ToolPausedInputSchema)
    if ('error' in body) return body.error
    const deps = resolve(c)
    const was = await connectionNow(c, deps, accountId, 'tools.pause')
    if ('refused' in was) return was.refused
    const r = await deps.gateway.setPaused(was.scope, accountId, body.ok.paused)
    if (!r.ok) return r.error.code === 'unknown_tool' ? apiError('not_found') : hubFailure(r.error)
    if (was.view.paused !== r.value.paused) {
      await deps.accounts.recordPause(writer(c), accountId, { action: 'tools.pause', accountId, paused: r.value.paused })
    }
    return apiJson({ paused: r.value.paused })
  }

  /**
   * Route E on a connection: only one that holds a credential (a sign-in or a key in use). An open
   * connection has none (`not_disconnectable`); one still waiting for its first has none yet (`not_connected`).
   */
  const disconnectConnection = async (c: HandlerContext, accountId: string): Promise<Response> => {
    const body = await readBody(c.request, NoBody)
    if ('error' in body) return body.error
    const deps = resolve(c)
    const was = await connectionNow(c, deps, accountId, 'tools.disconnect')
    if ('refused' in was) return was.refused
    if (was.view.path === 'none') return apiError('conflict', { reason: 'not_disconnectable' })
    if (was.view.state === 'waiting_signin' || was.view.state === 'waiting_key') return apiError('conflict', { reason: 'not_connected' })
    const r = await deps.gateway.disconnect(was.scope, accountId)
    if (!r.ok) return r.error.code === 'unknown_tool' ? apiError('not_found') : hubFailure(r.error)
    // If this row write fails (5xx), the hub has already dropped the credential (the connection is waiting again), so a
    // retry answers 409 `not_connected` and this row and line are never written. The grants it would revoke can't
    // outlive that: while signed out the hub's row isn't active, so a write is refused (`account_unavailable`), and the
    // next sign-in moves the connect time (hub record.ts `signedInAtMs`), so the first sync revokes every grant and
    // stops every card dated to the old login (notify-slack/routes.test.ts "a disconnect whose row write was lost").
    await deps.accounts.recordDisconnect(writer(c), accountId, CONNECTION_CONNECTOR, { action: 'tools.disconnect', accountId, revoked: r.value.revoked })
    // The copy follows the hub now, as after a confirm or a trust change (kit.ts `refreshCopy`): the prompt reads the copy,
    // and a connection signed out must stop being named by the next turn, not by the next sync. A failure is logged only.
    await syncedConnections(deps, c)
    return apiJson({ revoked: r.value.revoked })
  }

  return { listTools, setToolPaused, disconnectTool }
}

/** A connection's id (`mcp:<slug>`, the hub's `CONNECTION_ACCOUNT_ID`): routes D and E take it beside the catalog's. */
const isConnectionId = (param: string | undefined): param is string => param !== undefined && ConnectionIdSchema.safeParse(param).success
/** The `connector` a connection's lifecycle row names in `connector_accounts`. */
const CONNECTION_CONNECTOR = 'mcp'

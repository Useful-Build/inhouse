// ConnectGateway's logic (connect plan section 3), as plain functions over the registry and the account's SignIn, so the
// Node project tests it without workerd. entry.ts is the WorkerEntrypoint over these.
// - `scope.kind` must be `server` on every method (the runner's `run` scope is refused).
// - Every argument is parsed; the state's prefix only routes to the right SignIn, the binding is the stored item.
// - listAccounts gives one row per account id, whatever number of modules name it, plus the brand's Slack connection
//   (connector `slack`, connectors/slack/connection.ts) when it has one.
// - Every SignIn answer is read through `settledAnswer`: copied as plain data and released, never passed on as is (an
//   answer passed on as is carries its disposer, which keeps the call open until the product's caller, maybe a Durable
//   Object, disposes it).
// - The connection methods are connections/gateway.ts's, re-exported here; pause and disconnect
//   (routes 71, 72) take a connection's account id (`mcp:<slug>`); pause also takes a registry module's.
// - The return's `iss` is parsed with `ConnectReturnSchema` on every
//   completeConnect and failConnect, before the state is routed or taken: a missing or malformed one is `invalid_args`,
//   never read as "none". Only a connection's state (`mcp:<slug>` prefix) routes, to that connection's object, which
//   checks it against its pending item. Every refusal here comes before the take, so none is one of the product's `PROVEN`.
import type { AccountStatus, AccountSummary, CallerScope, ConnectReturn, HubResult } from '../index/contract'
import { err, ok } from '../index/errors'
import { log } from '../index/log'
import { AccountIdSchema, AuthCodeSchema, CallerScopeSchema, ConnectErrorSchema, ConnectReturnSchema, ConnectStateSchema, MemberIdSchema } from '../index/schemas'
import type { HubConnector, Registry } from '../registry/registry'
import { stateAccount } from './protocol'
import { settledAnswer } from '../../shared/rpc-answer'
import { isConnectionAccount } from '../signin/core'
import { findBrandSlack, settledValue } from '../connectors/slack/connection'

export {
  applyConnectionDefaults, checkConnection, confirmConnectionTools, connectionIcon, detectConnection, getConnection, listConnections, listConnectionTools, listWriteTools, prepareConnection,
  reencryptConnections, refreshConnectionIcon, removeConnection, setConnectionCredential, setTrusted, startConnectionSignIn, teardownConnections, updateConnection,
} from '../connections/gateway'

/** The SignIn stub methods the gateway calls. */
export type ConnectStub = {
  completeConnect(req: { state: string; code: string; memberId: string } & ConnectReturn): Promise<HubResult<{ accountId: string }>>
  failConnect(req: { state: string; memberId: string } & ConnectReturn): Promise<HubResult<{ accountId: string | null }>>
  /** `as`: the acting member; a personal connection answers `unknown_tool` to anyone but its owner. */
  disconnect(accountId: string, as?: string): Promise<HubResult<{ generation: number; revoked?: boolean }>>
  setPaused(accountId: string, paused: boolean, as?: string): Promise<HubResult<{ paused: boolean }>>
  status(accountId: string, as?: string): Promise<HubResult<AccountStatus>>
  /** A connection's status when it is bound to Slack's endpoint, else null (connectors/slack/connection.ts). */
  slackStatus(accountId: string): Promise<HubResult<AccountStatus | null>>
}

export type ConnectDeps = {
  registry: Registry
  isConfigured(connector: HubConnector): boolean
  signIn(accountId: string): ConnectStub
  /** The store handle a connector's writes go to (Shopify's write app), or null. */
  shopOf?(connector: HubConnector): string | null
  /**
   * The currency of the store a connector's writes go to, asked only for a row that names a store;
   * null when unknown. Read through the write SignIn's `shopCurrency` when the write app is configured.
   */
  currencyOf?(connector: HubConnector): Promise<string | null>
  /** The permissions that store has given the write app, asked only for a row that names a store; null when unknown. */
  writeScopesOf?(connector: HubConnector): Promise<string[] | null>
  /**
   * Whether the connections index (`__connections__`: the one list of connections) lists this
   * connection. A sign-in's return for one it doesn't list is refused before that connection's object is addressed, so a
   * forged `mcp:<slug>` state wakes no object. Absent: every connection return is refused (fail closed).
   */
  connectionListed?(accountId: string): Promise<boolean>
  /** The connections the index lists now (listAccounts' Slack row). Absent: none, so no Slack row. */
  listedConnections?(): Promise<HubResult<readonly { accountId: string }[]>>
}

export function serverScope(scope: unknown): boolean {
  const parsed = CallerScopeSchema.safeParse(scope)
  return parsed.success && parsed.data.kind === 'server'
}

const modulesFor = (deps: ConnectDeps, accountId: string) => deps.registry.modules.filter(m => m.accountId === accountId)

/**
 * The state's account when it routes to a connection (`mcp:<slug>`) the index lists (a made-up slug wakes no object).
 * A routing hint only: the object takes the state and decides.
 */
async function routedAccount(deps: ConnectDeps, state: unknown): Promise<string | null> {
  if (!ConnectStateSchema.safeParse(state).success) return null
  const accountId = stateAccount(state as string)
  if (!accountId || !isConnectionAccount(accountId)) return null
  return deps.connectionListed !== undefined && (await deps.connectionListed(accountId)) ? accountId : null
}

/** The return's field, required: exactly `ConnectReturnSchema`'s, or null. */
function connectReturnOf(req: { iss?: unknown }): ConnectReturn | null {
  const parsed = ConnectReturnSchema.safeParse({ iss: req.iss })
  return parsed.success ? parsed.data : null
}

export async function completeConnect(deps: ConnectDeps, scope: CallerScope, req: { state: string; code: string; memberId: string } & ConnectReturn): Promise<HubResult<{ accountId: string }>> {
  if (!serverScope(scope)) return err('invalid_args', 'scope')
  if (typeof req !== 'object' || req === null) return err('invalid_args')
  if (!MemberIdSchema.safeParse(req.memberId).success) return err('invalid_args', 'memberId')
  if (!AuthCodeSchema.safeParse(req.code).success) return err('invalid_args', 'code')
  const back = connectReturnOf(req)
  if (!back) return err('invalid_args', 'return')
  const accountId = await routedAccount(deps, req.state)
  if (!accountId) return err('state_invalid')
  return settledAnswer(deps.signIn(accountId).completeConnect({ state: req.state, code: req.code, memberId: req.memberId, ...back }))
}

/** The AS answered `?error=`. Its value is validated and dropped: never echoed, logged or stored. */
export async function failConnect(deps: ConnectDeps, scope: CallerScope, req: { state: string; memberId: string; error: string } & ConnectReturn): Promise<HubResult<{ accountId: string | null }>> {
  if (!serverScope(scope)) return err('invalid_args', 'scope')
  if (typeof req !== 'object' || req === null) return err('invalid_args')
  if (!MemberIdSchema.safeParse(req.memberId).success) return err('invalid_args', 'memberId')
  if (!ConnectErrorSchema.safeParse(req.error).success) return err('invalid_args', 'error')
  const back = connectReturnOf(req)
  if (!back) return err('invalid_args', 'return')
  const accountId = await routedAccount(deps, req.state)
  if (!accountId) return ok({ accountId: null })
  return settledAnswer(deps.signIn(accountId).failConnect({ state: req.state, memberId: req.memberId, ...back }))
}

/** Connections only: Shopify's credentials are deployment config with no connect flow to bring it back. */
export async function disconnect(deps: ConnectDeps, scope: CallerScope, accountId: string): Promise<HubResult<{ revoked: boolean }>> {
  if (!serverScope(scope)) return err('invalid_args', 'scope')
  if (!AccountIdSchema.safeParse(accountId).success) return err('invalid_args', 'accountId')
  if (!isConnectionAccount(accountId)) return modulesFor(deps, accountId).length === 0 ? err('unknown_tool') : err('invalid_args', 'accountId')
  // A personal connection only to its owner: the scope's acting member is the hub's word on who asks.
  const r = await settledAnswer(deps.signIn(accountId).disconnect(accountId, scope.actingMemberId))
  if (!r.ok) return r
  return ok({ revoked: r.value.revoked === true })
}

export async function setPaused(deps: ConnectDeps, scope: CallerScope, accountId: string, paused: boolean): Promise<HubResult<{ paused: boolean }>> {
  if (!serverScope(scope)) return err('invalid_args', 'scope')
  if (!AccountIdSchema.safeParse(accountId).success) return err('invalid_args', 'accountId')
  if (typeof paused !== 'boolean') return err('invalid_args', 'paused')
  if (modulesFor(deps, accountId).length === 0 && !isConnectionAccount(accountId)) return err('unknown_tool')
  return settledAnswer(deps.signIn(accountId).setPaused(accountId, paused, scope.actingMemberId))
}

/**
 * A currency that can't be read is no currency (every refund is then refused at the product's `resolve`), logged, never
 * a failed account list: the other operations and accounts don't depend on it.
 */
async function currencyOrNull(currencyOf: NonNullable<ConnectDeps['currencyOf']>, m: HubConnector): Promise<string | null> {
  try {
    const c = await currencyOf(m)
    return typeof c === 'string' && /^[A-Z]{3}$/.test(c) ? c : null
  } catch {
    log('hub_internal', { code: 'shop_currency_unread' })
    return null
  }
}

/** Permissions that can't be read are unknown, logged, never a failed account list, as for the currency. */
async function scopesOrNull(writeScopesOf: NonNullable<ConnectDeps['writeScopesOf']>, m: HubConnector): Promise<string[] | null> {
  try {
    return await writeScopesOf(m)
  } catch {
    log('hub_internal', { code: 'write_scopes_unread' })
    return null
  }
}

export async function listAccounts(deps: ConnectDeps, scope: CallerScope): Promise<HubResult<AccountSummary[]>> {
  if (!serverScope(scope)) return err('invalid_args', 'scope')
  const first = new Map<string, HubConnector>()
  for (const m of deps.registry.modules) if (!first.has(m.accountId)) first.set(m.accountId, m)
  // Every account and the brand's Slack connection are asked together (each ask is a round trip to its own object), then
  // read in the order they were once asked in a row: the first account that fails answers, and Slack is read only when
  // none did, so the answer is the one the asks in a row gave.
  const accounts = [...first].map(async ([accountId, m]) => {
    const status = settledAnswer(deps.signIn(accountId).status(accountId))
    const shop = deps.shopOf?.(m) ?? null
    const currency = shop !== null && deps.currencyOf ? currencyOrNull(deps.currencyOf, m) : null
    // After the currency: its read gets a new store's first grant, which is where the permissions are read from.
    const writeScopes = Promise.resolve(currency).then(() => (shop !== null && deps.writeScopesOf ? scopesOrNull(deps.writeScopesOf, m) : null))
    return { accountId, m, shop, status: await status, currency: await currency, writeScopes: await writeScopes }
  })
  // No index to read: no Slack row.
  const slack = deps.listedConnections ? findBrandSlack(deps.listedConnections, accountId => settledAnswer(deps.signIn(accountId).slackStatus(accountId))) : Promise.resolve(ok(null))
  const [asked, [slackAsked]] = await Promise.all([Promise.allSettled(accounts), Promise.allSettled([slack])])
  const rows: AccountSummary[] = []
  for (const a of asked) {
    const { accountId, m, shop, status, currency, writeScopes } = settledValue(a)
    if (!status.ok) return status
    const configured = modulesFor(deps, accountId).some(x => deps.isConfigured(x))
    rows.push({ accountId, connector: m.id, configured, status: status.value, ...(shop !== null ? { shop } : {}), ...(currency !== null ? { currency } : {}), ...(writeScopes !== null ? { writeScopes } : {}) })
  }
  // The brand's Slack connection (open-tools T3b): the built-in Slack's account, connector `slack`.
  const found = settledValue(slackAsked!)
  // A Slack connection that can't be read now drops only the Slack row (the built-in Slack then refuses, fail closed:
  // the product's `account_unavailable`), logged; Shopify's row and the Tools page never fail with it.
  if (!found.ok) log('hub_internal', { code: 'slack_status_unread', outcome: found.error.code })
  else if (found.value !== null) rows.push({ accountId: found.value.accountId, connector: 'slack', configured: true, status: found.value.status })
  return ok(rows)
}

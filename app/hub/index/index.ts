// The hub's main module (wrangler.hub.jsonc `main`). Typed RPC only (OC 8): no MCP, no HTTP.
// - Default export: 404 for every method and path. The config has no route, so nothing outside the account reaches it.
// - ReadGateway (named WorkerEntrypoint): listTools, callTool. Read tools only. Bound by the egress route.
// - ServerGateway (named): status, reencrypt. Product Worker server code only; the egress route never holds it (OC 9).
//   Also the two walks of the connections index: key rotation (`reencryptConnections`) and teardown
//   (`teardownConnections`). Both are outside contract.ts's frozen interface: ops code calls them by name, and the
//   product's typed binding doesn't name them.
// Every method parses its arguments (schemas.ts) and returns a HubResult; an unexpected exception is logged as
// `internal` without its text and returned as `internal`. RPC error serialization is never the contract.
// Docs read 2026-11-20: service bindings RPC (named entrypoints), RPC error handling.
//
// The test upstream seam (hub/testing/) is reached only from signin/signin.ts and this file's shopFor (the test shop
// override, test-shop.ts), each inside the guarded branch
// `__INHOUSE_HUB_TEST__ && env.INHOUSE_TEST_BUILD === '1'`; wrangler.hub.jsonc defines it "false", so esbuild drops it.
import { tracing, WorkerEntrypoint } from 'cloudflare:workers'
import type { AccountStatus, CallerScope, CallToolOptions, CallToolValue, HubResult, ListToolsResult, ReadGateway as ReadApi, ServerGateway as ServerApi } from './contract'
import { err } from './errors'
import { log } from './log'
import { AccountIdSchema, CallerScopeSchema, ListToolsOptionsSchema, ToolNameSchema } from './schemas'
import { callReadyTool, listReadyTools, toolNameForLog, type ReadyGatewayDeps } from '../registry/registry'
import { flushTestLogs, loadRegistry, readyGatewayDeps, signInFor, signInName } from '../signin/signin'
import { codeModeFor } from '../codemode/run'
import { decideTestShop } from './test-shop'
import { settledAnswer } from '../../shared/rpc-answer'
import { installTracing, markOutcome, withSpan } from '../../server/trace/span'
import { connectionDeps } from '../oauth/entry'
import { reencryptConnections, teardownConnections } from '../connections/gateway'
import { connectionReads } from '../connections/read'
import { guarded, scopeFields } from './guarded'

// Custom spans (server/trace/span.ts) on, for this Worker and every Durable Object and entrypoint it exports.
installTracing(tracing)

export { SignIn } from '../signin/signin'
export { ConnectGateway } from '../oauth/entry'
// Slack delivery for product server code only (HUB_DELIVERY).
export { DeliveryGateway } from '../connectors/slack/delivery'
// Outbox-only write entrypoint (HUB_WRITE) and write-scoped Shopify SignIn DO.
export { WriteGateway } from '../outbox-entry/entry'
// The pack's Durable Object class, by name, from its registry.
export { ShopifyWriteSignIn } from '../packs/do-exports'

const notFound = (): Response =>
  new Response(JSON.stringify({ error: 'not_found' }), {
    status: 404,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  })

export default {
  async fetch(): Promise<Response> {
    return notFound()
  },
} satisfies ExportedHandler<Env>

type HubEnv = Env & { INHOUSE_TEST_BUILD?: string }

/**
 * The call's shop (test-shop.ts): the hub's own unless a test build is asked for a host its seam registers. The guard is
 * written out in full (never behind a helper), so the deployable build drops the branch and its dynamic import.
 */
async function shopFor(env: HubEnv, options: unknown): Promise<HubResult<{ shop: string | null }>> {
  if (__INHOUSE_HUB_TEST__ && env.INHOUSE_TEST_BUILD === '1') {
    const { testUpstreams } = await import('../testing/index')
    return decideTestShop(options, true, host => testUpstreams.has(host))
  }
  return decideTestShop(options, false, () => false)
}

/**
 * The ready gateway's deps, plus the scopes an account's live grant holds. They aren't known (null) before the first
 * grant, after a failed one, or when the status can't be read: a listing then never says a permission is missing, and a
 * call that needs one asks the account (`grantedFor`), which grants first and answers its own failure.
 */
async function gatewayDeps(env: Env, testShop: string | null = null): Promise<ReadyGatewayDeps> {
  const signIn = (accountId: string) => signInFor(env, signInName(accountId, testShop))
  return {
    ...(await readyGatewayDeps(env, testShop)),
    grantedScopes: async accountId => {
      const r = (await settledAnswer(signIn(accountId).status(accountId))) as HubResult<AccountStatus>
      return r.ok && r.value.state === 'active' ? r.value.scopes : null
    },
    grantedFor: async (accountId, scope) =>
      (await settledAnswer(signIn(accountId).grantedFor({ accountId, scope, ...(testShop === null ? {} : { testShop }) }))) as HubResult<{ scopes: string[] }>,
  }
}

/** Whether the call may read customer details: only a run whose scope says so (contract.ts `customerDetails`). */
const customerDetailsOf = (scope: CallerScope): boolean => scope.kind === 'run' && scope.customerDetails === true

/** The accounts (connections and built-in tools) a run's scope switched off for its turn; none for any other caller. */
const offOf = (scope: CallerScope): ReadonlySet<string> => new Set(scope.kind === 'run' ? scope.connectionsOff ?? [] : [])

export class ReadGateway extends WorkerEntrypoint<Env> implements ReadApi {
  async listTools(scope: CallerScope, options?: CallToolOptions): Promise<ListToolsResult> {
    return guarded(this.env, async (): Promise<ListToolsResult> => {
      const parsedScope = CallerScopeSchema.safeParse(scope)
      if (!parsedScope.success) return err('invalid_args', 'scope')
      // `name` only (the egress's per-call check); any other option is refused, never ignored.
      let name: string | undefined
      if (options !== undefined) {
        const opts = ListToolsOptionsSchema.safeParse(options)
        if (!opts.success) return err('invalid_args', 'options')
        name = opts.data.name
      }
      // The connections as the run's acting member: someone else's personal connection is never listed.
      const acting = parsedScope.data.actingMemberId
      const off = offOf(parsedScope.data)
      let short = false
      const connections = connectionReads(await connectionDeps(this.env), acting, off, undefined, () => { short = true })
      const deps = { ...(await gatewayDeps(this.env)), connections, off, customerDetails: customerDetailsOf(parsedScope.data) }
      const value = await listReadyTools(deps, name === undefined ? { scope } : { name, scope })
      if (name === undefined) return { ok: true, value, ...(short ? { partial: true as const } : {}) }
      // The per-call check found nothing: why, when the name is a connection's read tool the hub can speak of.
      if (value.length > 0 || deps.registry.tools.has(name)) return { ok: true, value }
      const notListed = await connections.whyNotListed(name)
      return { ok: true, value, ...(notListed ? { notListed } : {}) }
    }, scope)
  }

  /** One read, in a span with the hub's own code for it and the caller's request id (never the arguments or the answer). */
  callTool(scope: CallerScope, name: string, args: unknown, options?: CallToolOptions): Promise<HubResult<CallToolValue>> {
    const parsed = CallerScopeSchema.safeParse(scope)
    return withSpan('hub.call', {
      'inhouse.request_id': parsed.success ? parsed.data.requestId : undefined, 'inhouse.run_id': parsed.success && parsed.data.kind === 'run' ? parsed.data.runId : undefined,
    }, async span => {
      const result = await this.#callTool(scope, name, args, options)
      markOutcome(span, result.ok ? 'ok' : result.error.code, !result.ok)
      return result
    })
  }

  async #callTool(scope: CallerScope, name: string, args: unknown, options?: CallToolOptions): Promise<HubResult<CallToolValue>> {
    const started = Date.now()
    const parsedScope = CallerScopeSchema.safeParse(scope)
    const parsedName = ToolNameSchema.safeParse(name)
    // Only the called name counts: a script's own reads report theirs here too.
    let held = false
    const result = await guarded(this.env, async () => {
      if (!parsedScope.success) return err('invalid_args', 'scope')
      if (!parsedName.success) return err('invalid_args', 'name')
      const shop = await shopFor(this.env, options)
      if (!shop.ok) return shop
      // `propose` (checked by shopFor's strict parse) lets a code_run script record writes as proposals;
      // they come back in their own field (registry.ts), never inside `data`.
      const propose = (options as CallToolOptions | undefined)?.propose === true
      // Code mode over env.LOADER, read only by code_run. Its reads go through the same shopifyFor,
      // so a test shop (shopFor) holds for scripts too and the hub's SHOPIFY_SHOP is never read while one is set.
      // Also the tools connected by address (connections/read.ts), each run inside its own object.
      // As the run's acting member (a script's reads and proposals too): someone else's personal connection is not there.
      const off = offOf(parsedScope.data)
      return callReadyTool({ ...(await gatewayDeps(this.env, shop.value.shop)), codemode: codeModeFor(this.env), connections: connectionReads(await connectionDeps(this.env), parsedScope.data.actingMemberId, off, parsedScope.data.requestId, undefined, n => { held ||= n === parsedName.data }), off, customerDetails: customerDetailsOf(parsedScope.data) }, parsedScope.data, parsedName.data, args, propose ? { propose } : {})
    }, scope)
    // A malformed registry already logged hub_config_invalid; this line then names no tool.
    const registry = await loadRegistry(this.env).catch(() => null)
    log('hub_call', {
      ...(parsedScope.success ? scopeFields(parsedScope.data) : {}),
      tool: registry && parsedName.success ? toolNameForLog(registry, parsedName.data, held) : 'unknown',
      code: result.ok ? 'ok' : result.error.code,
      ms: Date.now() - started,
    })
    await flushTestLogs(this.env)
    return result
  }
}

// Each SignIn answer is returned as plain data and released (`settledAnswer`), never passed on as is.
export class ServerGateway extends WorkerEntrypoint<Env> implements ServerApi {
  async status(scope: CallerScope, accountId: string): Promise<HubResult<AccountStatus>> {
    return guarded(this.env, async () => {
      const parsed = CallerScopeSchema.safeParse(scope)
      if (!parsed.success) return err('invalid_args', 'scope')
      if (!AccountIdSchema.safeParse(accountId).success) return err('invalid_args', 'accountId')
      // A personal connection's status only to its owner (the scope's acting member).
      return (await settledAnswer(signInFor(this.env, accountId).status(accountId, parsed.data.actingMemberId))) as HubResult<AccountStatus>
    }, scope)
  }

  async reencrypt(scope: CallerScope, accountId: string): Promise<HubResult<{ kid: string; changed: boolean }>> {
    return guarded(this.env, async () => {
      if (!CallerScopeSchema.safeParse(scope).success) return err('invalid_args', 'scope')
      if (!AccountIdSchema.safeParse(accountId).success) return err('invalid_args', 'accountId')
      return (await settledAnswer(signInFor(this.env, accountId).reencrypt(accountId))) as HubResult<{ kid: string; changed: boolean }>
    }, scope)
  }

  /**
   * Key rotation: every connection the index lists, re-sealed under the current key (the runbook's
   * `reencrypt` per account, for the accounts no registry module names). A `server` scope only. One failure doesn't stop
   * the walk; each row names its account and its code.
   */
  async reencryptConnections(scope: CallerScope): Promise<HubResult<{ accountId: string; kid: string | null; changed: boolean; code: string | null }[]>> {
    return guarded(this.env, async () => reencryptConnections(await connectionDeps(this.env), scope), scope)
  }

  /**
   * Teardown: every connection the index lists, removed (revoked where it can be, tombstoned,
   * unlisted) before the deployment goes. A `server` scope only. One failure doesn't stop the walk.
   */
  async teardownConnections(scope: CallerScope): Promise<HubResult<{ accountId: string; revoked: boolean; code: string | null }[]>> {
    return guarded(this.env, async () => teardownConnections(await connectionDeps(this.env), scope), scope)
  }
}

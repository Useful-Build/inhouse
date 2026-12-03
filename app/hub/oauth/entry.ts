// ConnectGateway (P5 W1): a named WorkerEntrypoint for product Worker server code only, re-exported from index.ts by
// an orchestrator line (`export { ConnectGateway } from '../oauth/entry'`). The logic is gateway.ts. Every method
// returns a HubResult; an unexpected exception is logged as `internal` without its text.
// Keeping the runner off this binding is code discipline plus checks, not structure (brief section 3): this entrypoint
// refuses a `run` scope, the import-boundary lint and the product config check are the orchestrator's.
import { safeError } from '../../server/safe-error'
import { WorkerEntrypoint } from 'cloudflare:workers'
import type {
  AccountSummary, CallToolOptions, CallerScope, CardFacts, CardFactsRequest, ConfirmToolsRequest, ConnectGateway as ConnectApi, ConnectReturn, ConnectionActor,
  ConnectionCredential, ConnectionListEntry, ConnectionState, ConnectionTools, ConnectionView, DetectResult, HubResult, Instant, PrepareConnectionRequest,
  UpdateConnectionRequest, WriteToolInfo,
} from '../index/contract'
import { CardFactsRequestSchema } from '../index/schemas'
import { err } from '../index/errors'
import { log } from '../index/log'
import { connectionsIndexFor, resolverFor, upstreamFor, envRecord, flushTestLogs, isConfiguredFrom, loadRegistry, signInFor, signInName, TEST_FAKES_DO_NAME } from '../signin/signin'
import { methodHooks } from '../connections/hooks'
import type { ConnectionGatewayDeps, ConnectionObjectStub, IndexStub } from '../connections/gateway'
import { BUILT_CONNECTORS, builtConnector, builtConnectorForHost } from '../connections/connector'
import type { BuiltConnector } from '../connections/connector-gate'
import { guardedSender } from '../connections/send'
import { hubMcpWritesOn } from '../connections/mcp-writes'
import { isMcpConnector, type HubConnector } from '../registry/registry'
import { decideTestShop } from '../index/test-shop'
import { refuseTestFakes } from './test-gate'
import { WRITE_SIDES, writeSideOfAccount } from '../packs/writes'
import * as G from './gateway'
import { settledAnswer } from '../../shared/rpc-answer'

type HubEnv = Env & { INHOUSE_TEST_BUILD?: string }

async function guarded<T>(env: Env, fn: () => Promise<HubResult<T>>): Promise<HubResult<T>> {
  try {
    return await fn()
  } catch {
    log('hub_internal', { code: 'internal' })
    return err('internal')
  } finally {
    await flushTestLogs(env)
  }
}

/**
 * `guarded`, and in the hub's TEST bundle only, each answer's JSON also kept in a bounded list in the singleton
 * `__test-fakes__` DO (hub/testing/fakes.ts, `state.connect.bodies`, for W5's strict-parse check). The deployable
 * bundle drops the branch (the define is "false").
 */
async function answered<T>(env: Env, fn: () => Promise<HubResult<T>>): Promise<HubResult<T>> {
  const r = await guarded(env, fn)
  if (__INHOUSE_HUB_TEST__ && (env as HubEnv).INHOUSE_TEST_BUILD === '1') {
    // Must not turn a HubResult into a throw: a failed record is logged loudly (error name only) and the answer still returns.
    try {
      await env.SIGNIN.get(env.SIGNIN.idFromName(TEST_FAKES_DO_NAME)).testRecordConnectBody(JSON.stringify(r))
    } catch (e) {
      console.error(`hub test: recording a ConnectGateway answer failed and it is lost (${safeError(e)})`)
    }
  }
  return r
}

async function deps(env: Env): Promise<G.ConnectDeps> {
  const [registry, record] = await Promise.all([loadRegistry(env), envRecord(env)])
  return {
    registry,
    isConfigured: c => isConfiguredFrom(env, record, c),
    signIn: accountId => signInFor(env, accountId) as unknown as G.ConnectStub,
    // Stage 1 M4-X (#813): a sign-in's return names a connection the index lists, or wakes no object (N35's one list).
    connectionListed: async accountId => {
      const listed = await settledAnswer((connectionsIndexFor(env) as unknown as IndexStub).indexList())
      return listed.ok && listed.value.some(e => e.accountId === accountId)
    },
    // Stage 1 M2-D: the store the write app writes to (its handle only), when the write app is configured; else none, so
    // the product refuses a Shopify write (fail closed). Stage 1 M7-H1 (N79): the connector's write side, if it has one.
    shopOf: c => WRITE_SIDES.get(c.id)?.shopOf(env) ?? null,
    // Stage 1 M3-S2 (N21): the write store's currency, read by the write SignIn. Stage 2 A0: in every build, asked only
    // for a connector whose write app is configured (gateway.ts asks only when `shopOf` names a store), and the write
    // SignIn reads nothing without its config.
    currencyOf: async (c: HubConnector) => {
      const side = WRITE_SIDES.get(c.id)
      if (!side || side.shopOf(env) === null) return null
      return (await settledAnswer(side.writeSignIn(env).shopCurrency())) as string | null
    },
  }
}

/** Stage 1 M4-R1 (N35): the connection methods' deps (connections/gateway.ts): the objects, the index and the hooks. */
/**
 * Stage 2 A6: the hub's half of the master switch for connected tools' writes in this build, as the WriteGateway reads it
 * (outbox-entry/entry.ts): the `MCP_WRITES` variable (connections/mcp-writes.ts), or the test build compiled in and
 * switched on (written out in full, as `connectionDeps` does, so the deployable bundle drops the branch).
 */
export function hubWritesOnFor(env: Env): boolean {
  const hubEnv = env as Env & { INHOUSE_TEST_BUILD?: string; MCP_WRITES?: string }
  return (__INHOUSE_HUB_TEST__ && hubEnv.INHOUSE_TEST_BUILD === '1') || hubMcpWritesOn(hubEnv)
}

export async function connectionDeps(env: Env): Promise<ConnectionGatewayDeps> {
  const resolvePublic = resolverFor(env)
  // Stage 1 M4-P2 (N50): the built connectors prepare may name. The test build adds the kit's worked example (the guard is
  // written out in full, so the deployable bundle drops the branch and its import).
  let carried: readonly BuiltConnector[] = BUILT_CONNECTORS
  if (__INHOUSE_HUB_TEST__ && (env as Env & { INHOUSE_TEST_BUILD?: string }).INHOUSE_TEST_BUILD === '1') {
    const { TEST_CONNECTORS } = await import('../testing/connectors')
    carried = [...BUILT_CONNECTORS, ...TEST_CONNECTORS]
  }
  return {
    connectors: { find: id => builtConnector(id, carried), forHost: host => builtConnectorForHost(host, carried) },
    registry: await loadRegistry(env),
    object: accountId => signInFor(env, accountId) as unknown as ConnectionObjectStub,
    index: () => connectionsIndexFor(env) as unknown as IndexStub,
    hooks: methodHooks,
    send: guardedSender({ destinations: () => null, upstream: () => upstreamFor(env), resolvePublic, bound: false }),
    resolvePublic,
  }
}

export class ConnectGateway extends WorkerEntrypoint<Env> implements ConnectApi {
  async startConnect(scope: CallerScope, req: { accountId: string; memberId: string }): Promise<HubResult<{ authorizeUrl: string; expiresAt: Instant }>> {
    return answered(this.env, async () => G.startConnect(await deps(this.env), scope, req))
  }
  async completeConnect(scope: CallerScope, req: { state: string; code: string; memberId: string } & ConnectReturn): Promise<HubResult<{ accountId: string }>> {
    return answered(this.env, async () => G.completeConnect(await deps(this.env), scope, req))
  }
  async failConnect(scope: CallerScope, req: { state: string; memberId: string; error: string } & ConnectReturn): Promise<HubResult<{ accountId: string | null }>> {
    return answered(this.env, async () => G.failConnect(await deps(this.env), scope, req))
  }
  async disconnect(scope: CallerScope, accountId: string): Promise<HubResult<{ revoked: boolean }>> {
    return answered(this.env, async () => G.disconnect(await deps(this.env), scope, accountId))
  }
  async setPaused(scope: CallerScope, accountId: string, paused: boolean): Promise<HubResult<{ paused: boolean }>> {
    return answered(this.env, async () => G.setPaused(await deps(this.env), scope, accountId, paused))
  }
  /**
   * `options.testShopHost` (P5 #337): in the hub's test build only, for a host its seam registers, a Shopify account's row
   * comes from that test shop's own SignIn object, granted first (its token endpoint), as the turn's reads will use it.
   * Anything else with an override is refused (`invalid_args`), never answered from the real account. The guard is written
   * out in full (as index.ts shopFor), so the deployable bundle drops the branch and its imports.
   */
  async listAccounts(scope: CallerScope, options?: CallToolOptions): Promise<HubResult<AccountSummary[]>> {
    return answered(this.env, async () => {
      // The caller's scope first (#337 round 3): nothing is granted for a caller G.listAccounts would refuse.
      if (!G.serverScope(scope)) return err('invalid_args', 'scope')
      let shop: HubResult<{ shop: string | null }>
      if (__INHOUSE_HUB_TEST__ && (this.env as Env & { INHOUSE_TEST_BUILD?: string }).INHOUSE_TEST_BUILD === '1') {
        const { testUpstreams } = await import('../testing/index')
        shop = decideTestShop(options, true, host => testUpstreams.has(host))
      } else shop = decideTestShop(options, false, () => false)
      if (!shop.ok) return shop
      const d = await deps(this.env)
      const testShop = shop.value.shop
      if (testShop === null) return G.listAccounts(d, scope)
      const shopifyAccounts = new Set(d.registry.modules.filter(c => !isMcpConnector(c)).map(c => c.accountId))
      const stubFor = (accountId: string) => this.env.SIGNIN.get(this.env.SIGNIN.idFromName(signInName(accountId, testShop)))
      for (const accountId of shopifyAccounts) {
        // A failed grant leaves the row as the object has it (`failed`): the prompt then doesn't claim the app.
        await settledAnswer(stubFor(accountId).warmTestShop({ accountId, testShop }))
      }
      return G.listAccounts({ ...d, signIn: accountId => (shopifyAccounts.has(accountId) ? stubFor(accountId) : d.signIn(accountId)) as unknown as G.ConnectStub }, scope)
    })
  }
  /**
   * Stage 1 M3 (card details, #488; contract.ts `cardFacts`): a `server` scope only, its request parsed strictly, then the
   * write SignIn's read. Stage 2 A0: in every build, only when the pack's write app is configured; else `not_configured`
   * and nothing is read. Not `answered`: no customer's name is kept in the test hook's list of answers.
   */
  async cardFacts(scope: CallerScope, req: CardFactsRequest): Promise<HubResult<CardFacts>> {
    return guarded(this.env, async () => {
      if (!G.serverScope(scope)) return err('invalid_args', 'scope')
      const parsed = CardFactsRequestSchema.safeParse(req)
      if (!parsed.success) return err('invalid_args', 'req')
      // Stage 1 M7-H1 (N79): the write SignIn of the pack whose account the request names (hub/packs/writes.ts).
      const side = writeSideOfAccount(parsed.data.accountId)
      if (side.shopOf(this.env) === null) return err('not_configured', 'shopify_write')
      return (await settledAnswer(side.writeSignIn(this.env).cardFacts(parsed.data))) as HubResult<CardFacts>
    })
  }
  // Stage 1 M4-R1 (N35): every connection method, each parsed and scope-checked in connections/gateway.ts. Prepare, get,
  // update, remove and the list are built here; the rest delegate to connections/hooks.ts, `not_built` until filled.
  async detectConnection(scope: CallerScope, req: { actor: ConnectionActor; url: string }): Promise<HubResult<DetectResult>> {
    return answered(this.env, async () => G.detectConnection(await connectionDeps(this.env), scope, req))
  }
  async prepareConnection(scope: CallerScope, req: PrepareConnectionRequest): Promise<HubResult<ConnectionView>> {
    return answered(this.env, async () => G.prepareConnection(await connectionDeps(this.env), scope, req))
  }
  async getConnection(scope: CallerScope, req: { actor: ConnectionActor; accountId: string }): Promise<HubResult<ConnectionView>> {
    return answered(this.env, async () => G.getConnection(await connectionDeps(this.env), scope, req))
  }
  async updateConnection(scope: CallerScope, req: UpdateConnectionRequest): Promise<HubResult<ConnectionView>> {
    return answered(this.env, async () => G.updateConnection(await connectionDeps(this.env), scope, req))
  }
  async setTrusted(scope: CallerScope, req: { actor: ConnectionActor; accountId: string; trusted: boolean; ifRev: number }): Promise<HubResult<{ trusted: boolean; policyRev: number }>> {
    return answered(this.env, async () => G.setTrusted(await connectionDeps(this.env), scope, req))
  }
  async startConnectionSignIn(scope: CallerScope, req: { actor: ConnectionActor; accountId: string }): Promise<HubResult<{ authorizeUrl: string; host: string; expiresAt: Instant }>> {
    return answered(this.env, async () => G.startConnectionSignIn(await connectionDeps(this.env), scope, req))
  }
  /** Not `answered`: a credential's request never lands in the test hook's list of answers, even refused. */
  async setConnectionCredential(scope: CallerScope, req: { actor: ConnectionActor; accountId: string; credential: ConnectionCredential }): Promise<HubResult<{ state: ConnectionState }>> {
    return guarded(this.env, async () => G.setConnectionCredential(await connectionDeps(this.env), scope, req))
  }
  async checkConnection(scope: CallerScope, req: { actor: ConnectionActor; accountId: string }): Promise<HubResult<{ listed: number }>> {
    return answered(this.env, async () => G.checkConnection(await connectionDeps(this.env), scope, req))
  }
  async listConnectionTools(scope: CallerScope, req: { actor: ConnectionActor; accountId: string }): Promise<HubResult<ConnectionTools>> {
    return answered(this.env, async () => G.listConnectionTools(await connectionDeps(this.env), scope, req))
  }
  async confirmConnectionTools(scope: CallerScope, req: ConfirmToolsRequest): Promise<HubResult<{ policyRev: number }>> {
    return answered(this.env, async () => G.confirmConnectionTools(await connectionDeps(this.env), scope, req))
  }
  async removeConnection(scope: CallerScope, req: { actor: ConnectionActor; accountId: string }): Promise<HubResult<{ revoked: boolean }>> {
    return answered(this.env, async () => G.removeConnection(await connectionDeps(this.env), scope, req))
  }
  async listConnections(scope: CallerScope): Promise<HubResult<ConnectionListEntry[]>> {
    return answered(this.env, async () => G.listConnections(await connectionDeps(this.env), scope))
  }
  async listWriteTools(scope: CallerScope): Promise<HubResult<WriteToolInfo[]>> {
    return answered(this.env, async () => G.listWriteTools(await connectionDeps(this.env), scope, hubWritesOnFor(this.env)))
  }
  /**
   * TEST BUILD ONLY (contract.ts `testFakes`): refused with `not_configured` outside the test bundle whatever the scope,
   * and with `invalid_args` for any scope but `server` inside it (test-gate.ts). The import sits inside the guard written
   * out in full, so the deployable bundle (define "false") never bundles the hook.
   */
  async testFakes(scope: CallerScope, op: unknown): Promise<HubResult<unknown>> {
    return guarded(this.env, async () => {
      const testBuild = __INHOUSE_HUB_TEST__ && (this.env as Env & { INHOUSE_TEST_BUILD?: string }).INHOUSE_TEST_BUILD === '1'
      const refused = refuseTestFakes(testBuild, scope)
      if (refused) return refused
      if (__INHOUSE_HUB_TEST__ && (this.env as Env & { INHOUSE_TEST_BUILD?: string }).INHOUSE_TEST_BUILD === '1') {
        const { runHubFakesOp } = await import('../testing/fakes')
        return runHubFakesOp(this.env, op)
      }
      return err('not_configured', 'testFakes')
    })
  }
}

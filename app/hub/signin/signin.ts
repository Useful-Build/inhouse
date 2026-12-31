// The SignIn Durable Object: one per connector account (reached by `movedName(accountId)`, move.ts), SQLite backed. A thin
// wrapper: the state machine is core.ts over ctx.storage.kv (synchronous), ctx.storage.setAlarm and Date.now().
// This module also holds the runtime glue the entrypoints share (the registry load and the upstream), since it's the
// one place that may hold the guarded test branch: node tests never import this file (it imports cloudflare:workers).
// Docs read 2026-11-20: SQLite storage API (ctx.storage.kv, transactionSync), Alarms, Durable Objects rules, lifecycle.
import { homeObject } from '../../shared/home-region'
import { enabledPolicies } from '../connectors/mcp/manifests/index'
import { DurableObject } from 'cloudflare:workers'
import { safeError } from '../../server/safe-error'
import { markOutcome, setAttrs, withSpan } from '../../server/trace/span'
import { SIGNIN_START } from '../oauth/flow'
import { settledAnswer } from '../../shared/rpc-answer'
import { connectors } from '../connectors/index'
import type { CardStockIds, ConnectReturn, HubResult } from '../index/contract'
import { err } from '../index/errors'
import { drainPendingTestLogs, log } from '../index/log'
import { keyRingFor } from '../crypto/keyring'
import { buildRegistry, scopesFor, type HubConnector, type ReadyGatewayDeps, type Registry, type ShopifyReadClient } from '../registry/registry'
import type { ReadProvider, Upstream } from './provider'
import type { SlackPostExpect, SlackPostRequest } from '../connectors/slack/contract'
import { SignInCore, type ProtectedReadRequest, type QueryRequest, type SyncStore } from './core'
import type { ConnectionBindingInput } from '../index/contract'
import type { ConnectionCallRequest } from '../connections/call'
import { dohResolver, type ResolvePublic } from '../connections/destinations'
import { connectionHooks, objectOps } from '../connections/hooks'
import { BUILT_CONNECTORS, builtConnector, connectorCall } from '../connections/connector'
import type { BuiltConnector } from '../connections/connector-gate'
import { INDEX_OBJECT } from '../connections/index'
import { FROZEN_KEY, MOVED_KEY, movedFrom, movedName, Running, signInFor, type Frozen, type Moved, type MoveOut } from './move'
import { addressVerdict } from '../../server/egress/ip'

type HubEnv = Env & { INHOUSE_TEST_BUILD?: string }

// The guard is written out in full at each use (never behind a helper call), so esbuild sees `false && ...` in the
// deployable build and drops the branch with its dynamic import.
let registry: Promise<Registry> | null = null

/** Built once per isolate. A malformed module rejects every call (loud, never half open). */
export function loadRegistry(env: HubEnv): Promise<Registry> {
  registry ??= (async () => {
    const modules: HubConnector[] = [...(connectors as readonly HubConnector[])]
    if (__INHOUSE_HUB_TEST__ && env.INHOUSE_TEST_BUILD === '1') {
      const { fixtureConnector } = await import('../registry/testing/fixture-connector')
      modules.push(fixtureConnector)
    }
    return buildRegistry(modules)
  })().catch((e: unknown) => {
    log('hub_config_invalid', { code: 'registry' })
    throw e
  })
  return registry
}

/**
 * The singleton SignIn Durable Object name holding the test build's fake upstreams, var overrides, ConnectGateway
 * answer log and hub log buffer. Cannot collide with any account id (`AccountIdSchema` starts with a letter).
 */
export const TEST_FAKES_DO_NAME = '__test-fakes__'
/** Storage key inside the singleton test-fakes DO holding `op: 'var'` overrides so they survive DO eviction. */
export const TEST_FAKES_VARS_KEY = 'test-fakes:vars'
const TEST_THROW_STATUS = 598
const TEST_THROW_HEADER = 'X-Inhouse-Test-Throw'

/**
 * globalThis.fetch, except in the test build, where PR0's seam answers from recorded upstreams. Routed through the one
 * singleton test-fakes DO so every SignIn DO and Worker isolate shares the exact same fake servers, switches, seeds and logs.
 */
export async function upstreamFor(env: HubEnv): Promise<Upstream> {
  if (__INHOUSE_HUB_TEST__ && env.INHOUSE_TEST_BUILD === '1') {
    const stub = homeObject(env.SIGNIN, TEST_FAKES_DO_NAME)
    return async req => {
      const res = await stub.fetch(req)
      if (res.status === TEST_THROW_STATUS && res.headers.get(TEST_THROW_HEADER) === '1') {
        throw new TypeError(await res.text())
      }
      return res
    }
  }
  return req => fetch(req)
}

/**
 * Flushes this isolate's queued hub test log lines to the singleton test-fakes DO (test build only). Each call drains the
 * queue and awaits its own send, inside its own request or Durable Object context: it never waits on another call's promise.
 * A promise kept at module level and chained on (as this once did) is shared by every request and every SignIn object in
 * the isolate, and workerd runs a `.then` callback in the context that resolves its predecessor, so the callback's stub call
 * was made on behalf of a different Durable Object or request ("Cannot perform I/O on behalf of a different ...") and the
 * error left the `finally` of an alarm or a hub call. Every caller awaits its own flush before it answers, so a finished
 * call's lines have been sent by the time the call returns (by that flush or a concurrent flush that drained the shared
 * queue), but not necessarily landed, and order across concurrent flushes isn't kept. Runs in `finally` blocks, so it
 * never throws; a failed append is logged loudly (error name and line count, never content).
 */
export function flushTestLogs(env: HubEnv): Promise<void> {
  // The whole test path sits inside the `if`, never after an early return: the deployable build folds the flag to
  // `false` and drops the block, so no test-fakes name or call reaches dist-hub (check-hub-build.mjs proves it).
  if (__INHOUSE_HUB_TEST__ && env.INHOUSE_TEST_BUILD === '1') {
    return (async () => {
      const lines = drainPendingTestLogs()
      if (lines.length === 0) return
      try {
        await homeObject(env.SIGNIN, TEST_FAKES_DO_NAME).testAppendLogs(lines)
      } catch (e) {
        console.error(`hub test logs: flushing ${lines.length} line${lines.length === 1 ? '' : 's'} failed and they are lost (${safeError(e)})`)
      }
    })()
  }
  return Promise.resolve()
}

/** Env with any test-build `op: 'var'` overrides read from the singleton test-fakes DO. */
export async function envRecord(env: HubEnv): Promise<Readonly<Record<string, unknown>>> {
  // The hub's TEST bundle only: the test-fakes hook's var overrides (hub/testing/fakes.ts, op `var`), held in the
  // singleton test-fakes DO's SQLite KV and cleared by its reset. The deployable bundle drops the branch (the define is "false").
  if (__INHOUSE_HUB_TEST__ && env.INHOUSE_TEST_BUILD === '1') {
    const vars = await homeObject(env.SIGNIN, TEST_FAKES_DO_NAME).testGetVars()
    if (Object.keys(vars).length > 0) return { ...(env as unknown as Record<string, unknown>), ...vars }
  }
  return env as unknown as Readonly<Record<string, unknown>>
}

/**
 * The one read provider this deployment's client credentials accounts grant and read through
 * (SignInDeps.readProvider). None, or more than one, is a broken connector list, so it throws (never a guess).
 */
export function readProviderOf(modules: readonly HubConnector[]): ReadProvider {
  const found = [...new Set(modules.flatMap(c => (c.provider !== undefined ? [c.provider] : [])))]
  if (found.length !== 1) throw new Error(`hub: the connector list carries ${found.length} read providers, not one`)
  return found[0]!
}

/** Checked when this module loads (connectors/index.ts never imports it back, so no cycle can leave the list empty here). */
const READ_PROVIDER = readProviderOf(connectors as readonly HubConnector[])

/** Env only: a connector is configured when its own read provider reads its settings (H0's three, for Shopify; none: unconfigured). */
export const isConfiguredFrom = (env: HubEnv, connector: HubConnector): boolean => (connector.provider?.readConfig(env) ?? null) !== null

export { signInFor }

/** The `__connections__` index object. */
export const connectionsIndexFor = (env: Env) => signInFor(env, INDEX_OBJECT)

/**
 * The DNS half of a connection's address check (connections/destinations.ts): the pinned DNS over HTTPS resolver. In the
 * test build, a host the test seam registers counts as public and every other name is refused, so no test resolves a
 * real name (an address literal is judged as anywhere: the private-address trap stays refused).
 */
export function resolverFor(env: HubEnv): ResolvePublic {
  if (__INHOUSE_HUB_TEST__ && env.INHOUSE_TEST_BUILD === '1') {
    return async host => {
      const literal = addressVerdict(host)
      if (literal !== null) return literal === 'public'
      const { testUpstreams } = await import('../testing/index')
      return testUpstreams.has(host)
    }
  }
  return dohResolver(req => fetch(req))
}

/** The ReadGateway's deps with readiness, every SignIn answer read as plain data (`settledAnswer`). */
export async function readyGatewayDeps(env: Env, testShop: string | null = null): Promise<ReadyGatewayDeps> {
  const registry = await loadRegistry(env)
  return {
    registry,
    isConfigured: c => isConfiguredFrom(env, c),
    // `testShop`: a test build's override handle (index.ts shopFor), read by its own SignIn object (signInName).
    // Every Shopify read (the read tools and code mode's shop.graphql) comes through here, so none reaches SHOPIFY_SHOP.
    shopifyFor: (c: HubConnector, customerDetails = false): ShopifyReadClient => ({
      graphql: async (document, variables, apiVersion) => {
        const version = apiVersion ?? c.apiVersion
        if (!version) return err('invalid_args', 'apiVersion')
        const query = { accountId: c.accountId, document, variables, apiVersion: version }
        if (testShop === null) return (await settledAnswer(signInFor(env, c.accountId).query(query))) as HubResult<{ data: unknown }>
        return (await settledAnswer(signInFor(env, signInName(c.accountId, testShop)).query({ ...query, testShop }))) as HubResult<{ data: unknown }>
      },
      // The provider's own fixed reads (provider.ts `ProtectedRead`). `customerDetails` is the registry's word for this one
      // tool and call; the SignIn refuses a read of them without it.
      protectedRead: async (name, args) => {
        if (!c.apiVersion) return err('invalid_args', 'apiVersion')
        const read = { accountId: c.accountId, name, args, apiVersion: c.apiVersion, customerDetails }
        if (testShop === null) return (await settledAnswer(signInFor(env, c.accountId).protectedRead(read))) as HubResult<{ data: unknown }>
        return (await settledAnswer(signInFor(env, signInName(c.accountId, testShop)).protectedRead({ ...read, testShop }))) as HubResult<{ data: unknown }>
      },
    }),
    nowMs: () => Date.now(),
    // With a test shop, a Shopify account's readiness is the test shop's own object's (#337 review): the real account's
    // pause or state never decides a test-shop read.
    isReady: async accountId => {
      const shopify = testShop !== null && registry.modules.some(c => c.accountId === accountId)
      const stub = signInFor(env, shopify ? signInName(accountId, testShop) : accountId)
      const r = await settledAnswer(stub.ready(accountId))
      return r.ok ? r.value : { ready: false, code: 'not_configured' }
    },
  }
}

/**
 * The SignIn object a call reaches: the account's own, or in a test build a test shop's (index.ts shopFor), named apart so
 * its token, grant and alarm never mix with the account's or another shop's.
 */
export const signInName = (accountId: string, testShop: string | null): string => (testShop === null ? accountId : `${accountId}|test-shop|${testShop}`)

/** The SignIn storage key holding a test shop object's handle (outside the core's `record` and `pending:` keys). */
const TEST_SHOP_KEY = 'test-shop'

/** A sign-in step in its span, with the account (given, or the one the answer names) and the outcome code. */
function signInSpan<T>(name: string, accountId: string | null, fn: () => Promise<HubResult<T>>): Promise<HubResult<T>> {
  return withSpan(name, { 'inhouse.account_id': accountId ?? undefined }, async span => {
    const r = await fn()
    const v: unknown = r.ok ? r.value : null
    const named = typeof v === 'object' && v !== null && 'accountId' in v && typeof v.accountId === 'string' ? v.accountId : undefined
    setAttrs(span, { 'inhouse.account_id': accountId === null ? named : undefined })
    markOutcome(span, r.ok ? 'ok' : r.error.code, !r.ok)
    return r
  })
}

export class SignIn extends DurableObject<Env> {
  readonly #core: SignInCore
  /** The test build's extra built connectors (hub/testing/connectors.ts), loaded before any call; always empty in a deployable build. */
  #testConnectors: readonly BuiltConnector[] = []
  /** Calls and alarms running now (`freezeForMove` waits for them). */
  readonly #running = new Running()

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    const storage = ctx.storage
    const hubEnv: HubEnv = env
    // The guard is written out in full here too (esbuild drops the branch and its import from the deployable bundle).
    if (__INHOUSE_HUB_TEST__ && hubEnv.INHOUSE_TEST_BUILD === '1') {
      ctx.blockConcurrencyWhile(async () => {
        const { TEST_CONNECTORS } = await import('../testing/connectors')
        this.#testConnectors = TEST_CONNECTORS
      })
    }
    const store: SyncStore = {
      get: key => storage.kv.get(key),
      put: (key, value) => storage.kv.put(key, value),
      delete: key => storage.kv.delete(key),
      list: prefix => storage.kv.list({ prefix }),
      transactionSync: fn => storage.transactionSync(fn),
    }
    const readProvider = READ_PROVIDER
    this.#core = new SignInCore({
      store,
      now: () => Date.now(),
      // Awaited by the core, which logs a failure and records it for status().
      alarm: {
        set: atMs => storage.setAlarm(atMs),
        delete: () => storage.deleteAlarm(),
        get: () => storage.getAlarm(),
      },
      upstream: () => upstreamFor(env),
      keyring: () => keyRingFor(env),
      // A test shop's object reads that shop (stored by its first query, so a refresh alarm in a new isolate still has it);
      // every other object, and every object in the deployable build, reads SHOPIFY_SHOP.
      shopify: () => {
        const config = readProvider.readConfig(env)
        if (__INHOUSE_HUB_TEST__ && hubEnv.INHOUSE_TEST_BUILD === '1') {
          const testShop = storage.kv.get(TEST_SHOP_KEY)
          if (config !== null && typeof testShop === 'string') return { ...config, shop: testShop }
        }
        return config
      },
      readProvider,
      scopesFor: async accountId => scopesFor(await loadRegistry(env), accountId),
      appOrigin: () => (env as HubEnv & { APP_ORIGIN?: unknown }).APP_ORIGIN,
      // The call's hooks, the object's operations and the address check's DNS half.
      connectionHooks,
      objectOps,
      resolvePublic: resolverFor(hubEnv),
      // The built connectors, run in Dynamic Workers over the hub's own loader.
      connectors: { find: id => builtConnector(id, [...BUILT_CONNECTORS, ...this.#testConnectors]), call: (host, req) => connectorCall({ ...host, loader: env.LOADER }, req) },
      // The one return address a sign-in may use, from hub config only.
      connectReturn: () => (env as HubEnv & { CONNECT_REDIRECT_URI?: unknown }).CONNECT_REDIRECT_URI,
      // The policies a reviewed server's manifest widens under (Slack's `privateSearch`), from hub config.
      policies: async () => enabledPolicies(await envRecord(env)),
    })
    // A moved name's first wake copies the old object in before any call or alarm runs here (move.ts); a later wake,
    // the move confirmed, empties the old object once.
    const from = movedFrom(ctx.id.name)
    if (from !== null) {
      const moved = storage.kv.get<Moved>(MOVED_KEY)
      if (moved === undefined) ctx.blockConcurrencyWhile(() => this.#moveIn(from))
      else if (moved.emptiedAtMs === undefined) ctx.blockConcurrencyWhile(() => this.#emptyOld(moved))
    }
  }

  /**
   * Freezes the object at `from` and copies its entries in, byte for byte, with the alarm it had, in one transaction
   * with the moved mark. A failure throws (this wake's calls fail) and the next wake tries again: the old object stays
   * frozen, and freezing it again answers the same entries.
   */
  async #moveIn(from: string): Promise<void> {
    const startMs = Date.now()
    const storage = this.ctx.storage
    try {
      const frozen = (await homeObject(this.env.SIGNIN, from).freezeForMove()) as HubResult<MoveOut>
      if (!frozen.ok) throw new Error(`the old object refused its move: ${frozen.error.code}`)
      const out = frozen.value
      // The alarm first: one that fires before the entries are in wakes this object into the move again.
      if (out.alarmAtMs !== null) await storage.setAlarm(out.alarmAtMs)
      storage.transactionSync(() => {
        for (const [key, value] of out.entries) storage.kv.put(key, value)
        storage.kv.put<Moved>(MOVED_KEY, { from, atMs: Date.now() })
      })
      log('signin_moved', { accountId: from, parts: out.entries.length, ms: Date.now() - startMs })
    } catch (e) {
      log('hub_internal', { accountId: from, code: 'move_failed' })
      throw e
    }
  }

  /**
   * Asks the old object to empty itself, once this object's move is confirmed (its moved mark committed on an earlier
   * wake), and marks it done. A failure leaves the mark unset: logged, this wake's calls go on (the move holds without
   * it), and the next wake asks again.
   */
  async #emptyOld(moved: Moved): Promise<void> {
    const startMs = Date.now()
    try {
      const emptied = (await settledAnswer(homeObject(this.env.SIGNIN, moved.from).emptyAfterMove())) as HubResult<{ parts: number }>
      if (!emptied.ok) throw new Error(`the old object refused to be emptied: ${emptied.error.code}`)
      this.ctx.storage.kv.put<Moved>(MOVED_KEY, { ...moved, emptiedAtMs: Date.now() })
      log('signin_emptied', { accountId: moved.from, parts: emptied.value.parts, ms: Date.now() - startMs })
    } catch {
      log('hub_internal', { accountId: moved.from, code: 'empty_failed' })
    }
  }

  /** A frozen object refuses every call and alarm: its moved twin answers for it now. */
  #frozen(): boolean {
    return this.ctx.storage.kv.get(FROZEN_KEY) !== undefined
  }

  /**
   * Only the object's moved twin calls this (`#moveIn`), and only on an old name. Refuses new calls first, lets the
   * running ones finish (so a renewal in flight lands here before the copy, and no refresh token is used from two
   * places), then turns the alarm off and answers every entry. Kept whole until its twin, the move confirmed, empties it.
   */
  async freezeForMove(): Promise<HubResult<MoveOut>> {
    // A moved object is never moved again.
    if (movedFrom(this.ctx.id.name) !== null) return err('invalid_args', 'moved')
    const storage = this.ctx.storage
    if (!this.#frozen()) storage.kv.put<Frozen>(FROZEN_KEY, { atMs: Date.now(), alarmAtMs: null })
    // The alarm goes into the freeze mark before the wait as well as after it: one that comes due during the wait runs
    // here as a no-op and the runtime then clears it, so a read after the wait alone would hand over none.
    await this.#keepAlarm()
    await this.#running.idle()
    await this.#keepAlarm()
    await storage.deleteAlarm()
    const frozen = storage.kv.get<Frozen>(FROZEN_KEY)!
    return { ok: true, value: { entries: [...storage.kv.list()].filter(([key]) => key !== FROZEN_KEY), alarmAtMs: frozen.alarmAtMs } }
  }

  /**
   * Only the object's moved twin calls this (`#emptyOld`), and only once its move is confirmed: deletes every entry,
   * sealed tokens included, in one transaction that keeps the freeze mark as the tombstone, so the object still refuses
   * every call and alarm. Refused on a moved name, and on an object never frozen (nothing has moved out of it).
   */
  async emptyAfterMove(): Promise<HubResult<{ parts: number }>> {
    if (movedFrom(this.ctx.id.name) !== null) return err('invalid_args', 'moved')
    if (!this.#frozen()) return err('invalid_args', 'notFrozen')
    const storage = this.ctx.storage
    const keys = [...storage.kv.list()].map(([key]) => key).filter(key => key !== FROZEN_KEY)
    storage.transactionSync(() => {
      for (const key of keys) storage.kv.delete(key)
      storage.kv.put<Frozen>(FROZEN_KEY, { ...storage.kv.get<Frozen>(FROZEN_KEY)!, emptiedAtMs: Date.now() })
    })
    return { ok: true, value: { parts: keys.length } }
  }

  /** Writes the alarm set now, if any, into the freeze mark: the later read wins, since a call that finished may have moved it. */
  async #keepAlarm(): Promise<void> {
    const storage = this.ctx.storage
    const alarmAtMs = await storage.getAlarm()
    if (alarmAtMs !== null) storage.kv.put<Frozen>(FROZEN_KEY, { ...storage.kv.get<Frozen>(FROZEN_KEY)!, alarmAtMs })
  }

  /** Only the `__connections__` object (by its moved name, or its old one until frozen) answers the index methods. */
  #isIndex(): boolean {
    return [INDEX_OBJECT, movedName(INDEX_OBJECT)].some(name => this.ctx.id.equals(this.env.SIGNIN.idFromName(name)))
  }

  #guard<T>(fn: () => Promise<HubResult<T>> | HubResult<T>): Promise<HubResult<T>> {
    return this.#running.around(async () => {
      try {
        if (this.#frozen()) {
          log('hub_internal', { code: 'moved' })
          return err('internal')
        }
        return await fn()
      } catch {
        log('hub_internal', { code: 'internal' })
        return err('internal')
      } finally {
        if (__INHOUSE_HUB_TEST__ && (this.env as HubEnv).INHOUSE_TEST_BUILD === '1') {
          if (!this.ctx.id.equals(this.env.SIGNIN.idFromName(TEST_FAKES_DO_NAME))) await flushTestLogs(this.env)
        }
      }
    })
  }

  /**
   * `testShop` (index.ts, a test build only, a host its seam registers, already checked there): this object is that
   * shop's, and stays it. Refused in the deployable build, and when the object already holds another shop.
   */
  query(req: QueryRequest & { testShop?: string }) {
    return this.#guard(() => {
      const { testShop, ...rest } = req
      if (testShop !== undefined) {
        if (!(__INHOUSE_HUB_TEST__ && (this.env as HubEnv).INHOUSE_TEST_BUILD === '1')) return err('invalid_args', 'testShopHost')
        const held = this.ctx.storage.kv.get(TEST_SHOP_KEY)
        if (held !== undefined && held !== testShop) return err('invalid_args', 'testShopHost')
        if (held === undefined) this.ctx.storage.kv.put(TEST_SHOP_KEY, testShop)
      }
      return this.#core.query(rest)
    })
  }
  /** One of the provider's own fixed reads (core.ts `protectedRead`). `testShop`: the same guard and held-shop rule as `query`'s. */
  protectedRead(req: ProtectedReadRequest & { testShop?: string }) {
    return this.#guard(() => {
      const { testShop, ...rest } = req
      if (testShop !== undefined) {
        if (!(__INHOUSE_HUB_TEST__ && (this.env as HubEnv).INHOUSE_TEST_BUILD === '1')) return err('invalid_args', 'testShopHost')
        const held = this.ctx.storage.kv.get(TEST_SHOP_KEY)
        if (held !== undefined && held !== testShop) return err('invalid_args', 'testShopHost')
        if (held === undefined) this.ctx.storage.kv.put(TEST_SHOP_KEY, testShop)
      }
      return this.#core.protectedRead(rest)
    })
  }
  cardStock(accountId: string, shop: string, stock: CardStockIds) {
    return this.#guard(() => this.#core.cardStock(accountId, shop, stock))
  }
  /**
   * A test shop's object, granted before ConnectGateway.listAccounts reads its status (oauth/entry.ts). The same
   * guard and held-shop rule as `query`'s `testShop`: refused in the deployable build and when the object holds another shop.
   */
  warmTestShop(req: { accountId: string; testShop: string }) {
    return this.#guard(() => {
      if (!(__INHOUSE_HUB_TEST__ && (this.env as HubEnv).INHOUSE_TEST_BUILD === '1')) return err('invalid_args', 'testShopHost')
      const held = this.ctx.storage.kv.get(TEST_SHOP_KEY)
      if (held !== undefined && held !== req.testShop) return err('invalid_args', 'testShopHost')
      if (held === undefined) this.ctx.storage.kv.put(TEST_SHOP_KEY, req.testShop)
      return this.#core.warm(req.accountId)
    })
  }
  /**
   * The scopes the account's grant holds, for a read that needs `scope` (core.ts `grantedFor`): the token endpoint only.
   * `testShop`: the same guard and held-shop rule as `query`'s.
   */
  grantedFor(req: { accountId: string; scope: string; testShop?: string }) {
    return this.#guard(() => {
      const { accountId, scope, testShop } = req
      if (testShop !== undefined) {
        if (!(__INHOUSE_HUB_TEST__ && (this.env as HubEnv).INHOUSE_TEST_BUILD === '1')) return err('invalid_args', 'testShopHost')
        const held = this.ctx.storage.kv.get(TEST_SHOP_KEY)
        if (held !== undefined && held !== testShop) return err('invalid_args', 'testShopHost')
        if (held === undefined) this.ctx.storage.kv.put(TEST_SHOP_KEY, testShop)
      }
      return this.#core.grantedFor(accountId, scope)
    })
  }
  /** H0's fields plus P5's (paused, kind, connectedBy, connectedAt, revokeFailedAt, needsReconnect). */
  status(accountId: string, as?: string) {
    return this.#guard(() => this.#core.accountStatus(accountId, as))
  }
  reencrypt(accountId: string) {
    return this.#guard(() => this.#core.reencrypt(accountId))
  }
  disconnect(accountId: string, as?: string) {
    return this.#guard(() => this.#core.disconnect(accountId, as))
  }
  putPending(key: string, data: unknown, ttlMs: number) {
    return this.#guard(() => this.#core.putPending(key, data, ttlMs))
  }
  takePending(key: string) {
    return this.#guard(() => this.#core.takePending(key))
  }
  ready(accountId: string) {
    return this.#guard(() => this.#core.ready(accountId))
  }
  setPaused(accountId: string, paused: boolean, as?: string) {
    return this.#guard(() => this.#core.setPaused(accountId, paused, as))
  }
  // The sign-in's steps in spans (the code exchange, the error reply, the start): the account and our outcome code only,
  // never the state, the authorization code, a token or the vendor's text.
  completeConnect(req: { state: string; code: string; memberId: string } & Partial<ConnectReturn>) {
    return signInSpan('connect.complete', null, () => this.#guard(() => this.#core.completeConnect(req)))
  }
  failConnect(req: { state: string; memberId: string } & Partial<ConnectReturn>) {
    return signInSpan('connect.fail', null, () => this.#guard(() => this.#core.failConnect(req)))
  }
  /** Code mode's per-run and per-day script caps (cm: keys). */
  bumpCounter(key: string, limit: number, ttlMs: number) {
    return this.#guard(() => this.#core.bumpCounter(key, limit, ttlMs))
  }
  // ---- P5 (p5-w4): Slack delivery, the only Web API calls (section 6), on the brand's Slack connection (open-tools T3b) ----
  slackChannelInfo(accountId: string, channelId: string) {
    return this.#forAccount(accountId, () => this.#core.slackChannelInfo(accountId, channelId))
  }
  slackChannelList(accountId: string, cursor?: string) {
    return this.#forAccount(accountId, () => this.#core.slackChannelList(accountId, cursor))
  }
  slackPost(accountId: string, req: SlackPostRequest, expect?: SlackPostExpect) {
    return this.#forAccount(accountId, () => this.#core.slackPost(accountId, req, expect))
  }
  /** A Slack connection's status, null for any other connection (ConnectGateway.listAccounts, DeliveryGateway). */
  slackStatus(accountId: string) {
    return this.#forAccount(accountId, () => this.#core.slackStatus(accountId))
  }
  // ---- Stage 1 M4-R1: connections. Each delegates to the core; the entry methods (oauth/entry.ts) parse first. ----
  // Each answers only for this object's own account: the account's moved name, or its old one until frozen, names this object.

  /** Whether this object is `accountId`'s. */
  #isObjectFor(accountId: unknown): boolean {
    if (typeof accountId !== 'string' || accountId.length === 0 || accountId.length > 200) return false
    return [accountId, movedName(accountId)].some(name => this.ctx.id.equals(this.env.SIGNIN.idFromName(name)))
  }
  #forAccount<T>(accountId: unknown, fn: () => Promise<HubResult<T>> | HubResult<T>): Promise<HubResult<T>> {
    return this.#guard(() => (this.#isObjectFor(accountId) ? fn() : err('invalid_args', 'accountId')))
  }
  prepareConnection(req: { accountId: string; slug: string; binding: ConnectionBindingInput; memberId: string; personal?: boolean }) {
    return this.#forAccount(req?.accountId, () => this.#core.prepareConnection(req))
  }
  markListed(accountId: string, generation: number) {
    return this.#forAccount(accountId, () => this.#core.markListed(accountId, generation))
  }
  abandonConnection(accountId: string, generation: number) {
    return this.#forAccount(accountId, () => this.#core.abandonConnection(accountId, generation))
  }
  getConnection(accountId: string, as?: string) {
    return this.#forAccount(accountId, () => this.#core.getConnection(accountId, as))
  }
  connectionSummary(accountId: string) {
    return this.#forAccount(accountId, () => this.#core.connectionSummary(accountId))
  }
  updateConnection(req: { accountId: string; ifRev: number; settings?: Record<string, string>; as?: string }) {
    return this.#forAccount(req?.accountId, () => this.#core.updateConnection(req))
  }
  removeConnection(accountId: string) {
    return this.#forAccount(accountId, () => this.#core.removeConnection(accountId))
  }
  /** connectionCall. Its answer carries `sent` beside a failure, so it isn't a plain HubResult: never through `#guard`'s internal. */
  async connectionCall(accountId: string, req: ConnectionCallRequest) {
    if (!this.#isObjectFor(accountId)) return { ok: false as const, error: { code: 'invalid_args' as const, message: 'invalid arguments: accountId' }, sent: 'no' as const }
    return this.#running.around(async () => {
      try {
        if (this.#frozen()) {
          log('hub_internal', { accountId, code: 'moved' })
          return { ok: false as const, error: { code: 'internal' as const, message: 'internal error' }, sent: 'no' as const }
        }
        // A call's `refreshed` proof of the list it started on is minted inside the object (snapshot.ts `callFresh`),
        // never taken from a caller over RPC.
        let safeReq = req
        if (req !== null && typeof req === 'object' && 'refreshed' in req) {
          const { refreshed: _callerRefreshed, ...rest } = req
          safeReq = rest
        }
        return await this.#core.connectionCall(accountId, safeReq)
      } catch {
        log('hub_internal', { accountId, code: 'internal' })
        return { ok: false as const, error: { code: 'internal' as const, message: 'internal error' }, sent: 'unknown' as const }
      } finally {
        if (__INHOUSE_HUB_TEST__ && (this.env as HubEnv).INHOUSE_TEST_BUILD === '1') await flushTestLogs(this.env)
      }
    })
  }
  connectionOp(accountId: string, op: string, req: unknown, as?: string) {
    const run = () => this.#forAccount(accountId, () => this.#core.connectionOp(accountId, op, req, as))
    return op === SIGNIN_START ? signInSpan('connect.start', accountId, run) : run()
  }
  indexAdd(entry: { accountId: string; slug: string; generation: number }) {
    return this.#guard(() => (this.#isIndex() ? this.#core.indexAdd(entry) : err('invalid_args', 'index')))
  }
  indexRemove(accountId: string, upTo: number | null) {
    return this.#guard(() => (this.#isIndex() ? this.#core.indexRemove(accountId, upTo) : err('invalid_args', 'index')))
  }
  indexList() {
    return this.#guard(() => (this.#isIndex() ? this.#core.indexList() : err('invalid_args', 'index')))
  }
  override alarm(): Promise<void> {
    return this.#running.around(async () => {
      try {
        // Frozen: no refresh and no next alarm here; the moved twin holds the alarm now.
        if (!this.#frozen()) await this.#core.alarm()
      } finally {
        if (__INHOUSE_HUB_TEST__ && (this.env as HubEnv).INHOUSE_TEST_BUILD === '1') {
          if (!this.ctx.id.equals(this.env.SIGNIN.idFromName(TEST_FAKES_DO_NAME))) await flushTestLogs(this.env)
        }
      }
    })
  }
  /**
   * TEST BUILD ONLY (singleton `__test-fakes__` DO): serves recorded upstream HTTP requests so every SignIn DO and
   * Worker isolate hits the same fake servers. Any other build or DO id answers 404.
   */
  override async fetch(request: Request): Promise<Response> {
    if (__INHOUSE_HUB_TEST__ && (this.env as HubEnv).INHOUSE_TEST_BUILD === '1') {
      if (!this.ctx.id.equals(this.env.SIGNIN.idFromName(TEST_FAKES_DO_NAME))) return new Response('not found', { status: 404 })
      const { attachFakeStorage, testUpstreamFetch } = await import('../testing/index')
      // The fake write store's state lives in this DO's storage, so a restart of this isolate keeps its tokens.
      attachFakeStorage(this.ctx.storage)
      try {
        // The hub's env: on the eval hub it binds the eval D1, whose workspace the Slack fake serves (testing/eval-slack.ts).
        return await testUpstreamFetch(request, this.env)
      } catch (e) {
        // Tunnel an intentional network throw (FakeSlackWeb.throwNextPost)
        // back to upstreamFor without letting an unhandled DO exception reset the DO's in-memory fake state.
        const msg = safeError(e)
        return new Response(msg, { status: TEST_THROW_STATUS, headers: { [TEST_THROW_HEADER]: '1' } })
      }
    }
    return new Response('not found', { status: 404 })
  }
  /**
   * TEST BUILD ONLY (singleton `__test-fakes__` DO): runs a leaf test-fakes op (`state`, `reset`, `set`, `var`, `logs`,
   * `seed`) in the same DO isolate that serves upstream fetches. Refused outside the test build or on any account DO.
   */
  async testFakesOp(op: unknown): Promise<HubResult<unknown>> {
    if (__INHOUSE_HUB_TEST__ && (this.env as HubEnv).INHOUSE_TEST_BUILD === '1') {
      if (!this.ctx.id.equals(this.env.SIGNIN.idFromName(TEST_FAKES_DO_NAME))) return err('not_configured', 'testFakesOp')
      const { runHubFakesInDo } = await import('../testing/fakes')
      return runHubFakesInDo(this.ctx.storage, op)
    }
    return err('not_configured', 'testFakesOp')
  }
  /** TEST BUILD ONLY (singleton `__test-fakes__` DO): reads `op: 'var'` overrides persisted in this DO's SQLite KV. */
  async testGetVars(): Promise<Record<string, string>> {
    if (__INHOUSE_HUB_TEST__ && (this.env as HubEnv).INHOUSE_TEST_BUILD === '1') {
      if (!this.ctx.id.equals(this.env.SIGNIN.idFromName(TEST_FAKES_DO_NAME))) return {}
      return this.ctx.storage.kv.get<Record<string, string>>(TEST_FAKES_VARS_KEY) ?? {}
    }
    return {}
  }
  /** TEST BUILD ONLY (singleton `__test-fakes__` DO): appends a ConnectGateway answer JSON string for `state.connect.bodies`. */
  async testRecordConnectBody(body: string): Promise<void> {
    if (__INHOUSE_HUB_TEST__ && (this.env as HubEnv).INHOUSE_TEST_BUILD === '1') {
      if (!this.ctx.id.equals(this.env.SIGNIN.idFromName(TEST_FAKES_DO_NAME))) return
      const { recordConnectBody } = await import('../testing/fakes')
      recordConnectBody(body)
    }
  }
  /** TEST BUILD ONLY (singleton `__test-fakes__` DO): appends flushed hub log lines from any gateway or SignIn DO isolate. */
  async testAppendLogs(lines: string[]): Promise<void> {
    if (__INHOUSE_HUB_TEST__ && (this.env as HubEnv).INHOUSE_TEST_BUILD === '1') {
      if (!this.ctx.id.equals(this.env.SIGNIN.idFromName(TEST_FAKES_DO_NAME))) return
      const { appendHubLogs } = await import('../testing/fakes')
      appendHubLogs(lines)
    }
  }
  /**
   * TEST BUILD ONLY (W5's test-fakes hook, op `alarm`): runs this account's alarm body once now. Anywhere else (the
   * deployable bundle, or the test bundle not switched on) it refuses with `not_configured` and runs nothing.
   */
  async testFireAlarm(): Promise<HubResult<{ fired: true }>> {
    if (!(__INHOUSE_HUB_TEST__ && (this.env as HubEnv).INHOUSE_TEST_BUILD === '1')) return err('not_configured', 'testFireAlarm')
    return this.#guard(async () => {
      await this.#core.alarm()
      return { ok: true, value: { fired: true as const } }
    })
  }
}

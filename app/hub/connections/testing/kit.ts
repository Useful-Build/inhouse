// Test kit for connections (tests only, never imported by hub code, so never bundled). One in-memory
// SignIn core per account over a MemStore, the `__connections__` index as one more core, and the gateway's deps over
// them, with a seam (`around`) a test uses to schedule, delay or crash any object call.
import { expect } from 'vitest'
import { addressVerdict } from '../../../server/egress/ip'
import type { CallerScope, ConnectionActor, ConnectionBindingInput, ConnectionDestinations } from '../../index/contract'
import { parseKeyRing } from '../../crypto/keyring'
import type { Upstream } from '../../oauth/http'
import { buildRegistry, type Registry } from '../../registry/registry'
import { connectors } from '../../connectors/index'
import type { HubConnector } from '../../registry/registry'
import { SignInCore } from '../../signin/core'
import { FakeAlarm, MemStore, ringJson } from '../../signin/testing/kit'
import { MODERN } from '../../testing/fixtures/kit'
import * as G from '../gateway'
import type { ConnectionGatewayDeps, ConnectionObjectStub, IndexStub } from '../gateway'
import { callFresh } from '../snapshot'
import { preparedRecord, type ConnectionRecord } from '../record'
import type { ConnectorTransport } from '../call'
import { connectionHooks, methodHooks, type ConnectionHooks, type ObjectOps } from '../hooks'
import { INDEX_OBJECT } from '../index'
import type { ResolvePublic } from '../destinations'
import { guardedSender } from '../send'
import type { ReturnConfig } from '../../oauth/flow'
import type { ProviderProfile } from '../../oauth/providers'
import { shopifyReadProvider } from '../../packs/ecommerce-shopify/read-provider'

/** The one return address the fixture login server and our ID page list (test/upstreams/mcp/as.ts). */
export const RETURN = 'https://brand.example.com/api/connect/callback'

export const server: CallerScope = { kind: 'server', job: 'test', requestId: 'req-conn' }
export const run: CallerScope = { kind: 'run', runId: 'run-1', principalId: 'p-1', requestId: 'req-conn' }
export const firstAdmin: ConnectionActor = { memberId: 'mem_test_first_admin' }
export const admin: ConnectionActor = { memberId: 'mem_test_admin' }
/** Another Admin of the brand, for a personal connection that isn't theirs. */
export const otherAdmin: ConnectionActor = { memberId: 'mem_test_other_admin' }

export const OPEN = `${MODERN}/open/mcp`
export const KEYED = `${MODERN}/key/mcp`

export const START_MS = Date.UTC(2026, 10, 28, 9, 0, 0)

export function destinations(mcp: string, extra: Partial<ConnectionDestinations> = {}): ConnectionDestinations {
  return { mcp, metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null, ...extra }
}

/** An address binding: open by default; `key` puts a key in `X-Api-Key`. */
export function binding(mcp = OPEN, opts: { path?: 'none' | 'signin' | 'key'; extra?: Partial<ConnectionDestinations>; settings?: Record<string, string> } = {}): ConnectionBindingInput {
  const path = opts.path ?? 'none'
  return { transport: 'https', path, destinations: destinations(mcp, opts.extra), ...(path === 'key' ? { key: { header: 'X-Api-Key', prefix: '' } } : {}), settings: opts.settings ?? {} }
}

/** A resolver that judges literals as the hub does and takes every name as public (the fixtures' names). */
export const fixtureResolver: ResolvePublic = async host => addressVerdict(host) !== 'blocked'

// Built once per module list: building converts every operation's schema to JSON Schema, and `deps()` is asked for on
// each prepare, so a property with hundreds of them spent most of its time there and timed out on a busy runner.
const registries = new WeakMap<readonly HubConnector[], Registry>()
function registryOf(modules: readonly HubConnector[]): Registry {
  let registry = registries.get(modules)
  if (!registry) registries.set(modules, (registry = buildRegistry(modules)))
  return registry
}

type Around = <T>(accountId: string, method: string, call: () => Promise<T>) => Promise<T>

export class ConnWorld {
  clock = { ms: START_MS }
  readonly stores = new Map<string, MemStore>()
  readonly cores = new Map<string, SignInCore>()
  readonly alarms = new Map<string, FakeAlarm>()
  ringJson = ringJson(['k1'], 'k1')
  hooks: ConnectionHooks = { ...connectionHooks }
  ops: ObjectOps = {}
  resolvePublic: ResolvePublic = fixtureResolver
  /** Wraps every object and index call (a scheduler, a delay, a crash). */
  around: Around = (_a, _m, call) => call()
  /** A connection call's per-request deadline (cores built after a change take it). */
  timeoutMs = 2_000
  /** The hub's return address; a test may unset it. */
  connectReturn: ReturnConfig = RETURN
  /** The named provider profiles; unset, the shipped list. A test pins one to the fixture login server. */
  providerProfiles: readonly ProviderProfile[] | undefined = undefined
  /** The deployment's enabled policies (manifests/index.ts `enabledPolicies`); read at each call. */
  policies: readonly string[] = []
  /** The product's origin, for a Slack notice's link (signin/core.ts `slackPost`); unset, none. */
  appOrigin: (() => unknown) | undefined = undefined
  /** Every object and index call, in order. */
  readonly calls: string[] = []
  modules: readonly HubConnector[] = connectors as readonly HubConnector[]
  /** The built connectors' transport; unset, none. */
  connectors: ConnectorTransport | undefined = undefined
  /** Awaited at each key-ring read (a test lands a change there). */
  onKeyring: (() => Promise<void>) | undefined = undefined
  upstream: Upstream
  constructor(upstream: Upstream) {
    this.upstream = upstream
  }

  store(accountId: string): MemStore {
    let s = this.stores.get(accountId)
    if (!s) {
      s = new MemStore()
      this.stores.set(accountId, s)
    }
    return s
  }

  core(accountId: string): SignInCore {
    let c = this.cores.get(accountId)
    if (!c) {
      const alarm = new FakeAlarm()
      this.alarms.set(accountId, alarm)
      c = new SignInCore({
        store: this.store(accountId),
        now: () => this.clock.ms,
        alarm,
        upstream: async () => this.upstream,
        keyring: async () => {
          await this.onKeyring?.()
          return parseKeyRing(this.ringJson)
        },
        ...(this.connectors !== undefined ? { connectors: this.connectors } : {}),
        shopify: () => null,
        readProvider: shopifyReadProvider,
        scopesFor: async () => null,
        connectionHooks: this.hooks,
        objectOps: this.ops,
        resolvePublic: (host, signal) => this.resolvePublic(host, signal),
        callTimeoutMs: this.timeoutMs,
        connectReturn: () => this.connectReturn,
        ...(this.providerProfiles !== undefined ? { providerProfiles: this.providerProfiles } : {}),
        policies: async () => this.policies,
        ...(this.appOrigin !== undefined ? { appOrigin: this.appOrigin } : {}),
      })
      this.cores.set(accountId, c)
    }
    return c
  }

  /** A new core over the same store (an evicted object coming back). */
  evict(accountId: string): void {
    this.cores.delete(accountId)
  }

  #wrap<T>(accountId: string, method: string, call: () => Promise<T>): Promise<T> {
    this.calls.push(`${accountId}.${method}`)
    return this.around(accountId, method, call)
  }

  object(accountId: string): ConnectionObjectStub {
    const c = () => this.core(accountId)
    return {
      prepareConnection: req => this.#wrap(accountId, 'prepareConnection', () => c().prepareConnection(req)),
      getConnection: (a, as) => this.#wrap(accountId, 'getConnection', () => c().getConnection(a, as)),
      updateConnection: req => this.#wrap(accountId, 'updateConnection', () => c().updateConnection(req)),
      removeConnection: a => this.#wrap(accountId, 'removeConnection', () => c().removeConnection(a)),
      markListed: (a, g) => this.#wrap(accountId, 'markListed', () => c().markListed(a, g)),
      abandonConnection: (a, g) => this.#wrap(accountId, 'abandonConnection', () => c().abandonConnection(a, g)),
      connectionOp: (a, op, req, as) => this.#wrap(accountId, 'connectionOp', () => c().connectionOp(a, op, req, as)),
      connectionSummary: a => this.#wrap(accountId, 'connectionSummary', () => c().connectionSummary(a)),
      reencrypt: a => this.#wrap(accountId, 'reencrypt', () => c().reencrypt(a)),
    }
  }

  index(): IndexStub {
    const c = () => this.core(INDEX_OBJECT)
    return {
      indexAdd: e => this.#wrap(INDEX_OBJECT, 'indexAdd', () => c().indexAdd(e)),
      indexRemove: (a, upTo) => this.#wrap(INDEX_OBJECT, 'indexRemove', () => c().indexRemove(a, upTo)),
      indexList: () => this.#wrap(INDEX_OBJECT, 'indexList', () => c().indexList()),
    }
  }

  deps(): ConnectionGatewayDeps {
    return { registry: registryOf(this.modules), object: id => this.object(id), index: () => this.index(), hooks: methodHooks, send: guardedSender({ destinations: () => null, upstream: async () => this.upstream, resolvePublic: (h, sig) => this.resolvePublic(h, sig), bound: false }), resolvePublic: (h, sig) => this.resolvePublic(h, sig), connectReturn: () => this.connectReturn, policies: () => this.policies }
  }

  /** The record a connection's object holds now (raw). */
  raw(accountId: string): unknown {
    return this.stores.get(accountId)?.get('record')
  }
}

/** A promise a test settles by hand. */
export const deferred = <T = void>() => Promise.withResolvers<T>()

/** The fixture's own answer (so the call reached it), its result's fields replaced with `fields`. */
export const answering = (fields: Record<string, unknown>) => async (req: Request, next: Upstream) => {
  const call = (await req.clone().text()).includes('"tools/call"')
  const res = await next(req)
  if (!call) return res
  const body = (await res.json()) as { result: Record<string, unknown> }
  Object.assign(body.result, fields)
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
}

type Modes = Record<string, 'read' | 'write' | 'ask' | 'off'>

/** Route 169 for the tools named, on the record the connection's object holds now. */
export function confirmModes(w: ConnWorld, accountId: string, modes: Modes, actor = firstAdmin) {
  const r = w.raw(accountId) as ConnectionRecord
  const tools = Object.entries(modes).map(([name, mode]) => ({ name, defHash: r.tools.find(t => t.name === name)!.defHash, mode }))
  return G.confirmConnectionTools(w.deps(), server, { actor, accountId, generation: r.generation, ifRev: r.policyRev, tools })
}

/** Prepared, listed and the tools named confirmed, each step asserted. */
export async function connectTools(w: ConnWorld, o: { slug: string; url: string; modes: Modes; personal?: boolean; actor?: ConnectionActor }) {
  const actor = o.actor ?? firstAdmin
  const accountId = `mcp:${o.slug}`
  const p = await G.prepareConnection(w.deps(), server, { actor, slug: o.slug, binding: binding(o.url), ...(o.personal ? { personal: true } : {}) })
  expect(p.ok, JSON.stringify(p)).toBe(true)
  const t = await G.listConnectionTools(w.deps(), server, { actor, accountId })
  expect(t.ok, JSON.stringify(t)).toBe(true)
  const c = await confirmModes(w, accountId, o.modes, actor)
  expect(c.ok, JSON.stringify(c)).toBe(true)
}

/** A read as the read path makes it: the list refreshed first when stale, then the call. */
export function freshRead(w: ConnWorld, accountId: string, tool: string, args: Record<string, unknown>) {
  const core = w.core(accountId)
  return callFresh({ read: () => w.raw(accountId) as ConnectionRecord, now: () => w.clock.ms, call: req => core.connectionCall(accountId, req), commit: () => null }, { kind: 'read', tool, args })
}

/** A built connector's connection as a prepare would write it (these deps carry no connector catalog). */
export function putBuiltRecord(w: ConnWorld, accountId: string, connector: string): void {
  const slug = accountId.slice('mcp:'.length)
  const base = preparedRecord({ slug, input: { transport: 'connector', connector, settings: {} }, memberId: firstAdmin.memberId, nowMs: w.clock.ms, after: null })
  w.store(accountId).put('record', { ...base, listed: true })
}

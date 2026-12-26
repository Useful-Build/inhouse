// The sign-in flow tests' shared world (oauth/flow.test.ts and the files split from it): a connection object over the
// fixture login server, the person at the login page, and the console guard every such file holds.
import { afterEach, beforeEach, expect, vi } from 'vitest'
import { endpointBaseOf, FIXTURE_APP, issuerOf, type ProfileId } from '../../../test/upstreams/mcp/as'
import type { McpFixtures } from '../../../test/upstreams/mcp/index'
import type { ConnectionActor, ConnectionDestinations, HubResult } from '../../index/contract'
import { parseKeyRing } from '../../crypto/keyring'
import { seal } from '../../crypto/envelope'
import { fixtures, MODERN } from '../../testing/fixtures/kit'
import { prepareConnection, removeConnection } from '../../connections/gateway'
import { connectionHooks, objectOps } from '../../connections/hooks'
import type { ConnectionRecord } from '../../connections/record'
import { ConnWorld, firstAdmin, server } from '../../connections/testing/kit'
import type { StoredClients } from '../flow'

export const ENDPOINT = (p: ProfileId) => `${MODERN}/as/${p}/mcp`

/** The binding detect would hand an Admin for a fixture profile (its destinations). */
export function signinDestinations(p: ProfileId, over: Partial<ConnectionDestinations> = {}): ConnectionDestinations {
  const ep = endpointBaseOf(p)
  const issuer = issuerOf(p)
  const iu = new URL(issuer)
  return {
    mcp: ENDPOINT(p),
    metadata: [`${MODERN}/.well-known/oauth-protected-resource/as/${p}/mcp`, `${iu.origin}/.well-known/oauth-authorization-server${iu.pathname}`],
    issuer,
    authorize: `${ep}/authorize`,
    token: `${ep}/token`,
    registration: p === 'noreg' ? null : `${ep}/register`,
    revoke: `${ep}/revoke`,
    ...over,
  }
}

export type World = { w: ConnWorld; fx: McpFixtures }

export function world(fx: McpFixtures = fixtures()): World {
  const w = new ConnWorld(fx.fetch)
  w.ops = objectOps
  w.hooks = { ...connectionHooks }
  // The fixtures' clock and the objects' clock move together.
  w.clock.ms = Date.UTC(2026, 10, 28, 9, 0, 0)
  return { w, fx }
}

export async function prep(w: ConnWorld, slug: string, d: ConnectionDestinations): Promise<string> {
  const r = await prepareConnection(w.deps(), server, { actor: firstAdmin, slug, binding: { transport: 'https', path: 'signin', destinations: d, settings: {} } })
  expect(r.ok, JSON.stringify(r)).toBe(true)
  return `mcp:${slug}`
}

export const start = (w: ConnWorld, accountId: string, actor: ConnectionActor = firstAdmin) => w.deps().hooks.startConnectionSignIn({ deps: w.deps() }, { actor, accountId })

export type Started = { authorizeUrl: string; host: string; expiresAt: { ms: number } }
export const started = (r: HubResult<unknown>): Started => {
  expect(r.ok, JSON.stringify(r)).toBe(true)
  return (r as { ok: true; value: Started }).value
}

/** The "person" at the login server: GET the authorize address, read the redirect back. */
export async function authorize(fx: McpFixtures, url: URL | string): Promise<URL> {
  const res = await fx.fetch(new Request(url))
  expect(res.status, await res.clone().text()).toBe(302)
  return new URL(res.headers.get('Location')!)
}

export const complete = (w: ConnWorld, accountId: string, cb: URL, over: { memberId?: string; iss?: unknown } = {}) =>
  w.core(accountId).completeConnect({
    state: cb.searchParams.get('state')!,
    code: cb.searchParams.get('code')!,
    memberId: over.memberId ?? firstAdmin.memberId,
    iss: 'iss' in over ? over.iss : cb.searchParams.getAll('iss').length > 0 ? cb.searchParams.getAll('iss') : null,
  })

export const refusedWith = (r: HubResult<unknown>): string => {
  expect(r.ok, JSON.stringify(r)).toBe(false)
  const e = (r as { ok: false; error: { code: string; message: string } }).error
  expect(e.code).toBe('connect_refused')
  return e.message.slice('connect refused by the provider: '.length)
}
export const codeOf = (r: HubResult<unknown>): string => (r.ok ? 'ok' : r.error.code)

export const raw = (w: ConnWorld, accountId: string) => w.raw(accountId) as ConnectionRecord
export const removeViaGateway = (w: ConnWorld, accountId: string) => removeConnection(w.deps(), server, { actor: firstAdmin, accountId })

/** A whole clean sign-in; answers the callback it used. */
export async function signIn(w: ConnWorld, fx: McpFixtures, accountId: string, actor: ConnectionActor = firstAdmin): Promise<URL> {
  const s = started(await start(w, accountId, actor))
  const cb = await authorize(fx, s.authorizeUrl)
  const done = await complete(w, accountId, cb, { memberId: actor.memberId })
  expect(done, JSON.stringify(done)).toEqual({ ok: true, value: { accountId } })
  return cb
}

/** Seals the `client` envelope as the write-only field would (the app an Admin registered). */
export async function storeApp(w: ConnWorld, accountId: string, app: { clientId: string; clientSecret: string } = { clientId: FIXTURE_APP.clientId, clientSecret: FIXTURE_APP.clientSecret }): Promise<void> {
  const ring = await parseKeyRing(w.ringJson)
  if (!ring.ok) throw new Error('ring')
  const clients: StoredClients = { v: 1, registered: null, app }
  const r = raw(w, accountId)
  w.store(accountId).put('record', { ...r, client: await seal(ring.ring, accountId, 'client', JSON.stringify(clients)) })
}

let consoleCalls: unknown[][] = []

/**
 * Registers the file's console guard: the hub's own structured lines only, and none carrying a secret. Call once at the
 * top of a test file.
 */
export function guardConsole(): void {
  beforeEach(() => {
    consoleCalls = []
    for (const m of ['log', 'warn', 'error', 'info', 'debug'] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void consoleCalls.push(a))
  })
  afterEach(() => {
    vi.restoreAllMocks()
    const lines = consoleCalls.map(a => a.map(String).join(' '))
    // The hub's own structured lines (index/log.ts) carry no secret: no code, verifier, token or client secret.
    for (const l of lines) expect(l).not.toMatch(/fixture-(at|rt|code)-|test-only|notes-(at|secret)-|"code_verifier"/)
    // Nothing else is printed during a sign-in, a renewal or a refusal (the SDK's own warnings included).
    expect(lines.filter(l => !l.startsWith('{"event":'))).toEqual([])
  })
}

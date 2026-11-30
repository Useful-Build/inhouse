// Stage 1 M5-R (section 6 of the M5 plan): routes 180 to 191 as server/routes.ts wires them, through the whole /api/*
// path (server/api.ts): real sign-in (a local issuer), the committed access rows, the stores on the test D1. Ways it can
// fail, written down first:
//  1. a row differs from section 6's gate ledger (method, path, class, who it lets in), or the ledger gains a row;
//  2. a route its package hasn't filled answers anything but 503 `not_built` to a caller its row lets through, or its
//     handler reads or writes (M5-S filled 180 and 181: their own describe at the end);
//  3. a Member reaches a write (181, 184 to 187, 190, 191);
//  4. the Inhouse team reaches 189 to 191, with or without a live grant;
//  5. the Inhouse team reaches the watchlist (183 to 187) without a live grant, or reaches it with one but no
//     support.access line is written first (a line the audit contract refuses answers 503 with no reason, never data).
import { env as baseEnv } from 'cloudflare:workers'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { api } from '../../api.ts'
import type { ApiParts } from '../../api.ts'
import { accessMatrix } from '../../access-matrix.ts'
import { authenticate, checkAccess, checkOrigin } from '../../auth/index.ts'
import { mintPerson } from '../../auth/test-issuer-mint.ts'
import { routes } from '../../routes.ts'
import { BRAND, INHOUSE, TEAM, authEnv, issuer } from '../../testing/auth-fixtures.ts'
import type { Issuer } from '../../testing/auth-fixtures.ts'
import { SYSTEM_MEMBER_ID } from '../../db/ids.ts'
import { openStores } from '../../db/stores.ts'
import type { Stores } from '../../db/stores.ts'
import { at, reset } from '../../db/test-support.ts'

const ctx = { waitUntil: () => {}, passThroughOnException: () => {}, props: {} } as unknown as ExecutionContext
const env = { ...baseEnv, ...authEnv() } as Env
const db = env.DB
/** What sign-in itself calls (the support.access line included); anything else is a handler's store call. */
const AUTH_CALLS = new Set(['resolvePerson', 'resolveInhouse', 'serviceMember', 'active', 'supportAccess'])

type Role = 'member' | 'admin' | 'inhouse'
interface LedgerRow { n: number; method: 'GET' | 'PUT' | 'POST' | 'DELETE'; pattern: string; class: 'baseline' | 'brand_data'; allow: Role[]; path: string }

const NO_CHECK = 'wc_AAAAAAAAAAAAAAAAAAAAAA'
const NO_ACTION = 'ac_AAAAAAAAAAAAAAAAAAAAAA'
/** Section 6's routes, written out from the plan (never read from access-matrix.ts), each with a concrete path. */
const LEDGER: readonly LedgerRow[] = [
  { n: 180, method: 'GET', pattern: '/api/proactive', class: 'baseline', allow: ['member', 'admin', 'inhouse'], path: '/api/proactive' },
  { n: 181, method: 'PUT', pattern: '/api/proactive', class: 'baseline', allow: ['admin', 'inhouse'], path: '/api/proactive' },
  { n: 183, method: 'GET', pattern: '/api/watchlist', class: 'brand_data', allow: ['member', 'admin', 'inhouse'], path: '/api/watchlist' },
  { n: 184, method: 'POST', pattern: '/api/watchlist/:id/accept', class: 'brand_data', allow: ['admin', 'inhouse'], path: `/api/watchlist/${NO_CHECK}/accept` },
  { n: 185, method: 'POST', pattern: '/api/watchlist/:id/decline', class: 'brand_data', allow: ['admin', 'inhouse'], path: `/api/watchlist/${NO_CHECK}/decline` },
  { n: 186, method: 'PUT', pattern: '/api/watchlist/:id', class: 'brand_data', allow: ['admin', 'inhouse'], path: `/api/watchlist/${NO_CHECK}` },
  { n: 187, method: 'DELETE', pattern: '/api/watchlist/:id', class: 'brand_data', allow: ['admin', 'inhouse'], path: `/api/watchlist/${NO_CHECK}` },
  { n: 189, method: 'GET', pattern: '/api/proactive/slack-channels', class: 'baseline', allow: ['admin'], path: '/api/proactive/slack-channels' },
  { n: 190, method: 'PUT', pattern: '/api/proactive/slack-channels', class: 'baseline', allow: ['admin'], path: '/api/proactive/slack-channels' },
  { n: 191, method: 'POST', pattern: '/api/actions/:id/reverse', class: 'baseline', allow: ['admin'], path: `/api/actions/${NO_ACTION}/reverse` },
]
const key = (r: { method: string; pattern: string }) => `${r.method} ${r.pattern}`
/** Every table and column 0840 adds a row to when written: none of them may hold a row after the sweep. */
const M5_TABLES = ['proactive_gate', 'watch_checks', 'findings', 'proactive_briefs', 'proactive_slack_channels', 'proactive_runs', 'usage_calls', 'usage_pool_days']

let good: Issuer
let calls: string[] = []
let k = 0
let who: { admin: string; member: string; inhouse: string }
let tokens: Record<Role, string>

function recorded(s: Stores): Stores {
  const wrap = <T extends object>(o: T): T => new Proxy(o, {
    get(t, prop, r) {
      const v = Reflect.get(t, prop, r)
      if (typeof v === 'function') return (...a: unknown[]) => { calls.push(String(prop)); return (v as (...x: unknown[]) => unknown).apply(t, a) }
      return v !== null && typeof v === 'object' ? wrap(v) : v
    },
  })
  return wrap(s)
}
const parts = (): ApiParts => ({
  authenticate: (r, e, st, n, id) => authenticate(r, e, st, n, id, good.keys),
  checkOrigin, checkAccess, stores: e => recorded(openStores(e)), routes, accessMatrix,
})
async function send(method: string, path: string, role: Role, json?: unknown): Promise<{ status: number; body: unknown }> {
  const origin = role === 'inhouse' ? INHOUSE.origin : BRAND.origin
  const body = json === undefined ? undefined : JSON.stringify(json)
  const res = await api(parts(), new Request(`${origin}${path}`, {
    method,
    headers: { 'Cf-Access-Jwt-Assertion': tokens[role], Origin: origin, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body,
  }), env, ctx, `req-${++k}`)
  return { status: res.status, body: await res.json() }
}
/** One ledger row's request: a write carries an empty body, so a filled handler would refuse it, never act on it. */
const call = (row: LedgerRow, role: Role) => send(row.method, row.path, role, row.method === 'GET' || row.method === 'DELETE' ? undefined : {})
/** A live support grant, made by the Admin (route 17); its id. */
async function liveGrant(): Promise<string> {
  const made = await send('POST', '/api/grants', 'admin', { hours: 1 })
  expect(made.status).toBe(201)
  return (made.body as { id: string }).id
}
const token = (role: Role) =>
  mintPerson({ key: good.key.privateJwk, iss: TEAM, aud: role === 'inhouse' ? INHOUSE.aud : BRAND.aud, sub: `${role}-${k}`, email: `${role}-${k}@example.test` })
const handlerCalls = () => calls.filter(c => !AUTH_CALLS.has(c))
const lastAuditId = async () => (await db.prepare('SELECT COALESCE(MAX(id), 0) AS n FROM audit_log').first<number>('n'))!
const linesAfter = async (id: number) => (await db.prepare('SELECT actor_id, action, args_json FROM audit_log WHERE id > ? ORDER BY id').bind(id).all<{ actor_id: string; action: string; args_json: string }>())
  .results.map(l => [l.actor_id, l.action, JSON.parse(l.args_json)])
const rowCounts = async () => Object.fromEntries(await Promise.all(M5_TABLES.map(async t => [t, (await db.prepare(`SELECT count(*) AS n FROM ${t}`).first<number>('n'))!])))

const NOT_BUILT = { status: 503, body: { error: { code: 'unavailable', reason: 'not_built' } } }
const FORBIDDEN = { status: 403, body: { error: { code: 'forbidden' } } }
const GRANT_REQUIRED = { status: 403, body: { error: { code: 'forbidden', reason: 'grant_required' } } }

beforeAll(async () => { good = await issuer() })
beforeEach(async () => {
  await reset(db)
  await db.prepare('DELETE FROM proactive_gate').run()
  k++
  const stores = openStores(env)
  for (const role of ['admin', 'member'] as const) {
    const r = await stores.members.invite({ name: 'Wren Example', email: `${role}-${k}@example.test`, role }, at(SYSTEM_MEMBER_ID))
    if (!('ok' in r)) throw new Error('invite')
  }
  tokens = { admin: await token('admin'), member: await token('member'), inhouse: await token('inhouse') }
  const ids = await Promise.all((['admin', 'member'] as const).map(async r => (await stores.members.resolvePerson({ subject: `${r}-${k}`, email: `${r}-${k}@example.test`, requestId: 'r', nowMs: Date.now() })) as { ok: { memberId: string } }))
  const ih = await stores.members.resolveInhouse({ subject: `inhouse-${k}`, email: `inhouse-${k}@example.test`, requestId: 'r', nowMs: Date.now() })
  who = { admin: ids[0].ok.memberId, member: ids[1].ok.memberId, inhouse: ih.memberId }
  calls = []
})

describe('the rows are section 6, exactly (failure 1)', () => {
  it('each M5 row in access-matrix.ts and routes.ts is the ledger\'s, and no other row is under the M5 paths', () => {
    for (const l of LEDGER) {
      const row = accessMatrix.find(r => key(r) === key(l))
      expect(row, `${l.n} ${key(l)}`).toEqual({ method: l.method, pattern: l.pattern, class: l.class, allow: l.allow })
      expect(routes.filter(r => key(r) === key(l)), `${l.n} ${key(l)} route`).toHaveLength(1)
    }
    const m5 = (p: string) => p.startsWith('/api/proactive') || p.startsWith('/api/watchlist') || p.endsWith('/reverse')
    expect(accessMatrix.filter(r => m5(r.pattern)).map(key).sort()).toEqual(LEDGER.map(key).sort())
    expect(routes.filter(r => m5(r.pattern)).map(key).sort()).toEqual(LEDGER.map(key).sort())
  })
})

/** The rows their packages filled: M5-S (180, 181) and M5-W (183 to 187). Every other row still answers `not_built`. */
const FILLED: ReadonlySet<number> = new Set([180, 181, 183, 184, 185, 186, 187])

describe('every M5 route not yet filled answers `not_built` to whoever its row lets in, and nothing else runs (failure 2)', () => {
  it('Admins, Members on the reads, and the Inhouse team on the baseline rows without a grant: 503 not_built, no store call, no line, no row', async () => {
    const before = await lastAuditId()
    for (const l of LEDGER.filter(x => !FILLED.has(x.n))) {
      for (const role of ['admin', 'member', 'inhouse'] as const) {
        if (!l.allow.includes(role) || (role === 'inhouse' && l.class === 'brand_data')) continue
        calls = []
        expect(await call(l, role), `${l.n} as ${role}`).toEqual(NOT_BUILT)
        expect(handlerCalls(), `${l.n} as ${role}`).toEqual([])
      }
    }
    expect(await linesAfter(before)).toEqual([])
    expect(await rowCounts()).toEqual(Object.fromEntries(M5_TABLES.map(t => [t, 0])))
  })
})

describe('a Member is refused on every write (failure 3)', () => {
  it('181, 184 to 187, 190 and 191: 403 before the handler', async () => {
    const writes = LEDGER.filter(l => l.method !== 'GET')
    expect(writes.map(l => l.n)).toEqual([181, 184, 185, 186, 187, 190, 191])
    for (const l of writes) {
      calls = []
      expect(await call(l, 'member'), `${l.n}`).toEqual(FORBIDDEN)
      expect(handlerCalls(), `${l.n}`).toEqual([])
    }
    // 189 too: the background channel list is Admins only, reads included.
    expect(await call(LEDGER.find(l => l.n === 189)!, 'member')).toEqual(FORBIDDEN)
  })
})

describe('the Inhouse team is refused on 189 to 191, with or without a live grant (failure 4)', () => {
  it('403 before the handler, and a live grant changes nothing', async () => {
    const adminOnly = LEDGER.filter(l => l.n >= 189)
    expect(adminOnly.map(l => l.n)).toEqual([189, 190, 191])
    for (const l of adminOnly) expect(await call(l, 'inhouse'), `${l.n} without a grant`).toEqual(FORBIDDEN)
    await liveGrant()
    calls = []
    const before = await lastAuditId()
    for (const l of adminOnly) expect(await call(l, 'inhouse'), `${l.n} with a grant`).toEqual(FORBIDDEN)
    expect(handlerCalls()).toEqual([])
    expect(await linesAfter(before)).toEqual([])
  })
})

describe('the Inhouse team reaches the watchlist only under a live grant, each request logged first (failure 5)', () => {
  it('without a grant 183 to 187 are grant_required; with one each runs its handler after its support.access line (M5-W filled them: 183 reads, 184 is Admins only so the team gets 403, the other writes refuse an empty body)', async () => {
    const watchlist = LEDGER.filter(l => l.class === 'brand_data')
    expect(watchlist.map(l => l.n)).toEqual([183, 184, 185, 186, 187])
    for (const l of watchlist) expect(await call(l, 'inhouse'), `${l.n} without a grant`).toEqual(GRANT_REQUIRED)
    const grantId = await liveGrant()
    const before = await lastAuditId()
    calls = []
    for (const l of watchlist) expect((await call(l, 'inhouse')).status, `${l.n} with a grant`).toBe(l.n === 183 ? 200 : l.n === 184 ? 403 : 400)
    // Only the read touches the watchlist's store; a write's empty body is refused before any store call.
    expect(handlerCalls()).toEqual(['list'])
    expect(await linesAfter(before)).toEqual(watchlist.map(l => [who.inhouse, 'support.access', { grantId, method: l.method, route: l.pattern }]))
    // Baseline rows never write the line, grant or not (180 answers the state, 181 refuses the empty body).
    const quiet = await lastAuditId()
    expect((await call(LEDGER.find(x => x.n === 180)!, 'inhouse')).status).toBe(200)
    expect(await call(LEDGER.find(x => x.n === 181)!, 'inhouse')).toEqual({ status: 400, body: { error: { code: 'invalid' } } })
    expect(await linesAfter(quiet)).toEqual([])
  })
})

describe('routes 180 and 181, filled by M5-S, through the whole /api/* path (this suite\'s build is product-shaped: the build switch is off)', () => {
  const r180 = LEDGER.find(l => l.n === 180)!
  it('180 answers the state to a Member, an Admin and the Inhouse team without a grant, writing nothing', async () => {
    const before = await lastAuditId()
    for (const role of ['member', 'admin', 'inhouse'] as const) {
      const r = await call(r180, role)
      expect(r.status, role).toBe(200)
      expect(r.body, role).toMatchObject({ available: false, enabled: false, rev: 0, budgetMicro: null, pool: { state: 'off', capMicro: 0 }, unreadable: false })
    }
    expect(await linesAfter(before)).toEqual([])
    expect(await rowCounts()).toEqual(Object.fromEntries(M5_TABLES.map(t => [t, 0])))
  })

  it('181: on refused `proactive_off_build` in this build; an Admin\'s budget saved and audited; the Inhouse team can\'t raise it; stale is 409', async () => {
    const before = await lastAuditId()
    expect(await send('PUT', '/api/proactive', 'admin', { ifRev: 0, enabled: true, budgetMicro: 100_000_000 }))
      .toEqual({ status: 403, body: { error: { code: 'forbidden', reason: 'proactive_off_build' } } })
    expect(await rowCounts()).toMatchObject({ proactive_gate: 0 })
    const saved = await send('PUT', '/api/proactive', 'admin', { ifRev: 0, budgetMicro: 100_000_000 })
    expect(saved).toMatchObject({ status: 200, body: { budgetMicro: 100_000_000, budgetSetBy: who.admin, adminBudgetSet: true, rev: 1, enabled: false } })
    expect(await send('PUT', '/api/proactive', 'inhouse', { ifRev: 1, budgetMicro: 100_000_001 })).toEqual({ status: 403, body: { error: { code: 'forbidden', reason: 'admin_only_budget' } } })
    expect(await send('PUT', '/api/proactive', 'admin', { ifRev: 1, enabled: true, briefAt: '06:00' })).toEqual({ status: 403, body: { error: { code: 'forbidden', reason: 'proactive_off_build' } } })
    expect(await send('PUT', '/api/proactive', 'admin', { ifRev: 1, briefAt: '06:00' })).toEqual({ status: 400, body: { error: { code: 'invalid', reason: 'brief_in_quiet' } } })
    expect(await send('PUT', '/api/proactive', 'inhouse', { ifRev: 1, budgetMicro: 9_000_000 })).toEqual({ status: 400, body: { error: { code: 'invalid' } } })
    expect(await send('PUT', '/api/proactive', 'inhouse', { ifRev: 1, budgetMicro: 50_000_000 })).toMatchObject({ status: 200, body: { budgetMicro: 50_000_000, budgetSetBy: who.admin, rev: 2 } })
    const stale = await send('PUT', '/api/proactive', 'admin', { ifRev: 1, quietFrom: '21:00' })
    expect(stale).toMatchObject({ status: 409, body: { error: { code: 'conflict', current: { rev: 2, quietFrom: '20:00' } } } })
    expect(await linesAfter(before)).toEqual([
      [who.admin, 'proactive.settings_changed', { changed: ['budget'], budgetMicro: 100_000_000 }],
      [who.inhouse, 'proactive.settings_changed', { changed: ['budget'], budgetMicro: 50_000_000 }],
    ])
  })
})

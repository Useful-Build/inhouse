// Routes 1 and 3 to 20 as server/routes.ts wires them, through the whole /api/* path (server/api.ts): the real sign-in (a
// local issuer), the committed access rows, the stores on the test D1. Ways it can fail, written down first:
//  1. a route answers with another handler than its own;
//  2. a principal the row refuses reaches a store call (a read or a write) before the 403;
//  3. a handler on a row whose rule needs the object (7, 8, 13, 14, and 12 for an Admin) answers 2xx without calling
//     requireObject: api.ts must turn that into 500, so the wiring can't pass with a skipped check;
//  4. such a handler reads or writes a store before its requireObject (harmless while the owner is the caller, but a
//     later owner-from-input change would read another person's data before the refusal);
//  5. a Library delete's or restore's notice loses the files it names on the way out, so open tasks go on showing them;
//  6. the photo route's stricter CSP and caching are lost in api.ts's wrap, or another handler can loosen the site's.
import { env as baseEnv } from 'cloudflare:workers'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api.ts'
import type { ApiParts } from '../api.ts'
import { accessMatrix } from '../access-matrix.ts'
import { authenticate, checkAccess, checkOrigin } from '../auth/index.ts'
import { mintPerson, mintService } from '../auth/test-issuer-mint.ts'
import { routes } from '../routes.ts'
import type { Handler, Route } from '../routes.ts'
import { BRAND, MONITOR_ID, SMOKE_ID, TEAM, authEnv, issuer } from '../testing/auth-fixtures.ts'
import type { Issuer } from '../testing/auth-fixtures.ts'
import { SYSTEM_MEMBER_ID } from '../db/ids.ts'
import { openStores } from '../db/stores.ts'
import type { Stores } from '../db/stores.ts'
import { newInviteStmts } from '../db/members.ts'
import { runBatch } from '../db/sql.ts'
import { at, reset } from '../db/test-support.ts'

const ctx = { waitUntil: () => {}, passThroughOnException: () => {}, props: {} } as unknown as ExecutionContext
const env = { ...baseEnv, ...authEnv() } as Env
const db = env.DB
/** A member row's rev, read back: what a photo answer must carry. */
const memberRev = async (id: string) => (await db.prepare('SELECT rev FROM members WHERE id = ?').bind(id).first<number>('rev'))!
/** What sign-in itself calls; anything else is a handler's store call. */
const AUTH_CALLS = new Set(['resolvePerson', 'serviceMember'])

let good: Issuer
let calls: string[] = []
let k = 0
let who: { admin: string; member: string }

/** The stores with every method call recorded by name. */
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

const parts = (table: readonly Route[] = routes, open: (e: Env) => Stores = e => openStores(e)): ApiParts => ({
  authenticate: (r, e, st, n, id) => authenticate(r, e, st, n, id, good.keys),
  checkOrigin, checkAccess, stores: e => recorded(open(e)), routes: table, accessMatrix, changed: async () => {},
})
const send = (path: string, init: { method?: string; token: string; body?: unknown; raw?: BodyInit; type?: string; table?: readonly Route[]; open?: (e: Env) => Stores }) => {
  const origin = BRAND.origin
  const type = init.type ?? (init.body === undefined ? undefined : 'application/json')
  return api(parts(init.table, init.open), new Request(`${origin}${path}`, {
    method: init.method ?? 'GET',
    headers: { 'Cf-Access-Jwt-Assertion': init.token, Origin: origin, ...(type ? { 'Content-Type': type } : {}) },
    body: init.raw ?? (init.body === undefined ? undefined : JSON.stringify(init.body)),
  }), env, ctx, `req-${++k}`)
}
const call = async (path: string, init: Parameters<typeof send>[1]) => {
  const res = await send(path, init)
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}
const token = (role: 'admin' | 'member') =>
  mintPerson({ key: good.key.privateJwk, iss: TEAM, aud: BRAND.aud, sub: `${role}-${k}`, email: `${role}-${k}@example.test` })
const handlerCalls = () => calls.filter(c => !AUTH_CALLS.has(c))

let tokens: { admin: string; member: string; smoke: string }

beforeAll(async () => { good = await issuer() })
beforeEach(async () => {
  await reset(db)
  k++
  const stores = openStores(env)
  for (const role of ['admin', 'member'] as const) {
    // Invited by the system row, as the release step invites the first Admin (the store's invite needs a live Admin).
    const [r] = await runBatch(db, newInviteStmts({ name: 'Wren Example', email: `${role}-${k}@example.test`, role }, at(SYSTEM_MEMBER_ID), 'system').stmts)
    if (r.meta.changes !== 1) throw new Error('invite')
  }
  tokens = {
    admin: await token('admin'), member: await token('member'),
    smoke: await mintService({ key: good.key.privateJwk, iss: TEAM, aud: BRAND.aud, clientId: SMOKE_ID }),
  }
  // First requests bind the invites.
  const ids = await Promise.all((['admin', 'member'] as const).map(async r => (await stores.members.resolvePerson({ subject: `${r}-${k}`, email: `${r}-${k}@example.test`, requestId: 'r', nowMs: Date.now() })) as { ok: { memberId: string } }))
  who = { admin: ids[0].ok.memberId, member: ids[1].ok.memberId }
  calls = []
})

describe('each wired route runs its handler (failure 1)', () => {
  it('3 to 6: list, invite, role change, removal', async () => {
    const list = await call('/api/members', { token: tokens.member })
    expect(list.status).toBe(200)
    expect((list.body.items as { id: string }[]).map(m => m.id)).toEqual(expect.arrayContaining([who.admin, who.member]))
    const invited = await call('/api/members/invites', { method: 'POST', token: tokens.admin, body: { name: 'New Example', email: `new-${k}@example.test`, role: 'member' } })
    expect(invited).toMatchObject({ status: 201, body: { status: 'invited' } })
    const id = invited.body.id as string
    expect(await call(`/api/members/${id}/role`, { method: 'PUT', token: tokens.admin, body: { role: 'admin', ifRev: 1 } })).toMatchObject({ status: 200, body: { role: 'admin', rev: 2 } })
    expect(await call(`/api/members/${id}?ifRev=2`, { method: 'DELETE', token: tokens.admin })).toMatchObject({ status: 200, body: { status: 'removed' } })
  })
  it('7 to 12: each scope read and written', async () => {
    expect(await call('/api/settings/personal/g:theme', { method: 'PUT', token: tokens.member, body: { value: 'Dark', ifRev: 0 } })).toMatchObject({ status: 200, body: { key: 'g:theme', value: 'Dark', updatedBy: who.member } })
    expect((await call('/api/settings/personal', { token: tokens.member })).body.items).toEqual(expect.arrayContaining([expect.objectContaining({ key: 'g:theme', value: 'Dark' })]))
    expect((await call('/api/settings/personal', { token: tokens.smoke })).status).toBe(200)
    expect(await call('/api/settings/brand/g:tz', { method: 'PUT', token: tokens.admin, body: { value: 'Europe/Paris', ifRev: 0 } })).toMatchObject({ status: 200 })
    expect((await call('/api/settings/brand', { token: tokens.smoke })).body.items).toEqual([expect.objectContaining({ key: 'g:tz', value: 'Europe/Paris' })])
    expect(await call('/api/settings/technical/stage', { method: 'PUT', token: tokens.admin, body: { value: 'Act', ifRev: 0 } })).toMatchObject({ status: 200, body: { updatedBy: who.admin } })
    expect(await call('/api/settings/technical/tm:fable:on', { method: 'PUT', token: tokens.admin, body: { value: 'off', ifRev: 0 } })).toMatchObject({ status: 200 })
    expect((await call('/api/settings/technical', { token: tokens.member })).body.items).toEqual([
      expect.objectContaining({ key: 'stage', value: 'Act' }), expect.objectContaining({ key: 'tm:fable:on', value: 'off' }),
    ])
  })
})

describe("a Library delete and restore name their files in the notice, from the handler to the tabs (failure 5)", () => {
  it('the ids one uploaded, deleted and restored file had; the upload names none', async () => {
    const told: unknown[][] = []
    const by = async (path: string, init: RequestInit) => {
      const res = await api({ ...parts(), changed: async (_env, lists, _owner, ...files) => { told.push([lists, ...files]) } }, new Request(`${BRAND.origin}${path}`, {
        ...init, method: 'POST', headers: { 'Cf-Access-Jwt-Assertion': tokens.member, Origin: BRAND.origin, ...init.headers },
      }), env, ctx, `req-${++k}`)
      expect(res.status, path).toBeLessThan(300)
      return res.json<{ id: string }>()
    }
    const { id } = await by('/api/library/uploads', { body: 'a,1\n', headers: { 'Content-Length': '4', 'X-File-Name': `wired-${k}.csv` } })
    for (const [what, ifRev] of [['delete', 1], ['restore', 2]] as const) await by(`/api/library/${what}`, { body: JSON.stringify({ items: [{ id, ifRev }] }), headers: { 'Content-Type': 'application/json' } })
    expect(told).toEqual([[['library', 'activity']], [['library'], { ids: [id], deleted: true }], [['library'], { ids: [id], deleted: false }]])
  })
})

describe('a refused principal gets the access error before any store call (failure 2)', () => {
  const cases: [string, string, () => string, unknown][] = [
    ['POST', '/api/members/invites', () => tokens.member, { name: 'X Example', email: 'x@example.test', role: 'admin' }],
    ['PUT', '/api/members/m_x/role', () => tokens.member, { role: 'admin', ifRev: 1 }],
    ['DELETE', '/api/members/m_x?ifRev=1', () => tokens.member, undefined],
    ['PUT', '/api/settings/brand/g:tz', () => tokens.member, { value: 'Europe/Paris', ifRev: 0 }],
    ['GET', '/api/settings/technical', () => tokens.smoke, undefined],
    ['PUT', '/api/settings/technical/stage', () => tokens.member, { value: 'Run', ifRev: 0 }],
    ['GET', '/api/health', () => tokens.member, undefined],
    ['GET', '/api/members/m_x/photo', () => tokens.smoke, undefined],
    ['GET', '/api/audit/export.csv', () => tokens.smoke, undefined],
  ]
  it.each(cases)('%s %s', async (method, path, tok, body) => {
    const before = await db.prepare('SELECT COUNT(*) AS n FROM audit_log').first<number>('n')
    const res = await call(path, { method, token: tok(), body })
    expect(res.status).toBe(403)
    expect(res.body).toEqual({ error: { code: 'forbidden' } })
    expect(handlerCalls()).toEqual([])
    expect(await db.prepare('SELECT COUNT(*) AS n FROM audit_log').first<number>('n')).toBe(before)
  })
  it('GET /api/settings/brand for the monitor (open rows only) is 403 before any store call', async () => {
    const monitor = await mintService({ key: good.key.privateJwk, iss: TEAM, aud: BRAND.aud, clientId: MONITOR_ID })
    expect((await call('/api/settings/brand', { token: monitor })).status).toBe(403)
    expect(handlerCalls()).toEqual([])
  })
})

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])

describe('routes 1 and 13 to 20 run their handlers (failure 1)', () => {
  it('1: health for the monitor', async () => {
    const monitor = await mintService({ key: good.key.privateJwk, iss: TEAM, aud: BRAND.aud, clientId: MONITOR_ID })
    expect(await call('/api/health', { token: monitor })).toMatchObject({ status: 200, body: { ok: true } })
  })
  it('13 to 15: a photo up, served with its own headers through the wrap, and removed (failure 6)', async () => {
    const up = await call('/api/photo', { method: 'PUT', token: tokens.member, raw: PNG, type: 'image/png' })
    expect(up).toEqual({ status: 200, body: { photoUrl: expect.stringMatching(new RegExp(`^/api/members/${who.member}/photo\\?v=[0-9a-f]{32}$`)), rev: await memberRev(who.member) } })
    // The versioned URL goes through the same route, gate and wrap as the bare path.
    const res = await send((up.body as { photoUrl: string }).photoUrl, { token: tokens.admin })
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('image/png')
    expect(res.headers.get('Content-Security-Policy')).toBe("default-src 'none'; sandbox")
    expect(res.headers.get('Cache-Control')).toBe('private, no-cache')
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(PNG)
    expect(await call('/api/photo', { method: 'DELETE', token: tokens.member })).toEqual({ status: 200, body: { photoUrl: null, rev: await memberRev(who.member) } })
    expect((await call(`/api/members/${who.member}/photo`, { token: tokens.admin })).status).toBe(404)
  })
  it("196 to 198: an Admin uploads the brand's logo, a Member sees it with the photo's headers but can't change it, and it is removed", async () => {
    const up = await call('/api/brand/logo', { method: 'PUT', token: tokens.admin, raw: PNG, type: 'image/png' })
    expect(up).toEqual({ status: 200, body: { logoUrl: expect.stringMatching(/^\/api\/brand\/logo\?v=[0-9a-f]{32}$/) } })
    for (const [method, raw] of [['PUT', PNG], ['DELETE', undefined]] as const) {
      expect(await call('/api/brand/logo', { method, token: tokens.member, raw, type: raw ? 'image/png' : undefined })).toEqual({ status: 403, body: { error: { code: 'forbidden' } } })
    }
    const res = await send((up.body as { logoUrl: string }).logoUrl, { token: tokens.member })
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('image/png')
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(res.headers.get('Content-Security-Policy')).toBe("default-src 'none'; sandbox")
    expect(res.headers.get('Cache-Control')).toBe('private, no-cache')
    expect(await call('/api/brand/logo', { method: 'DELETE', token: tokens.admin })).toEqual({ status: 200, body: { logoUrl: null } })
    expect((await call('/api/brand/logo', { token: tokens.member })).status).toBe(404)
  })
  it("a handler can't loosen the site's CSP or caching: only the photo's exact values survive the wrap (failure 6)", async () => {
    const loose: Handler = async () => new Response('{}', { headers: { 'Content-Security-Policy': "default-src *", 'Cache-Control': 'public, max-age=600' } })
    const table = routes.map(r => (r.pattern === '/api/members' && r.method === 'GET' ? { ...r, handler: loose } : r))
    const res = await send('/api/members', { token: tokens.member, table })
    expect(res.headers.get('Content-Security-Policy')).toContain("default-src 'self'")
    expect(res.headers.get('Cache-Control')).toBe('no-store')
  })
  it('19 and 20: the audit log read and exported', async () => {
    const invited = await call('/api/members/invites', { method: 'POST', token: tokens.admin, body: { name: 'Log Example', email: `log-${k}@example.test`, role: 'member' } })
    expect(invited.status).toBe(201)
    const page = await call('/api/audit?limit=1', { token: tokens.member })
    expect(page).toMatchObject({ status: 200, body: { items: [expect.objectContaining({ actorId: who.admin })] } })
    const csv = await send('/api/audit/export.csv', { token: tokens.member })
    expect(csv.status).toBe(200)
    expect(csv.headers.get('Content-Type')).toBe('text/csv; charset=utf-8')
    expect((await csv.text()).startsWith('"When (America/New_York)","Who","What","Detail"\r\n')).toBe(true)
  })
})

describe('an Admin writes any technical setting (route 12)', () => {
  it('a model switch, a reset, its effort and another key all pass, each by the Admin', async () => {
    const off = await call('/api/settings/technical/tm:fable:on', { method: 'PUT', token: tokens.admin, body: { value: 'off', ifRev: 0 } })
    expect(off).toMatchObject({ status: 200, body: { key: 'tm:fable:on', value: 'off', updatedBy: who.admin } })
    expect(await call('/api/settings/technical/tm:fable:on', { method: 'PUT', token: tokens.admin, body: { value: null, ifRev: off.body.rev } })).toMatchObject({ status: 200, body: { value: null } })
    expect(await call('/api/settings/technical/tm:fable:effort', { method: 'PUT', token: tokens.admin, body: { value: 'High', ifRev: 0 } })).toMatchObject({ status: 200, body: { value: 'High', updatedBy: who.admin } })
    expect(await call('/api/settings/technical/t:max_turns', { method: 'PUT', token: tokens.admin, body: { value: '50', ifRev: 0 } })).toMatchObject({ status: 200, body: { value: '50', updatedBy: who.admin } })
  })
  it("a mode's model: an Admin sets it and route 38 says so to everyone; a Member's write is refused and changes nothing", async () => {
    const max = async () => ((await call('/api/models', { token: tokens.member })).body.modes as { id: string; model: string }[]).find(m => m.id === 'fable')!.model
    expect(await max()).toBe('Opus 5.6')
    expect(await call('/api/settings/technical/tm:fable:model', { method: 'PUT', token: tokens.member, body: { value: 'fable', ifRev: 0 } })).toMatchObject({ status: 403 })
    expect(await max()).toBe('Opus 5.6')
    expect(await call('/api/settings/technical/tm:fable:model', { method: 'PUT', token: tokens.admin, body: { value: 'fable', ifRev: 0 } })).toMatchObject({ status: 200, body: { value: 'fable', updatedBy: who.admin } })
    expect(await max()).toBe('Fable 5.2')
  })
})

describe('object-check rows: requireObject comes before any store call, and skipping it is 500 (failures 3, 4)', () => {
  /** The committed table with one route's requireObject swapped: `refuse` throws, `skip` does nothing. */
  const swapped = (method: string, pattern: string, mode: 'refuse' | 'skip'): Route[] => routes.map(r => {
    if (r.method !== method || r.pattern !== pattern) return r
    const handler: Handler = c => r.handler({ ...c, access: { requireObject: () => { if (mode === 'refuse') throw new Error('refused (test)') } } })
    return { ...r, handler }
  })
  const rows = [
    ['GET', '/api/settings/personal', '/api/settings/personal', 'member', undefined, undefined],
    ['PUT', '/api/settings/personal/:key', '/api/settings/personal/g:theme', 'member', { value: 'Light', ifRev: 0 }, undefined],
    ['PUT', '/api/photo', '/api/photo', 'member', undefined, PNG],
    ['DELETE', '/api/photo', '/api/photo', 'member', undefined, undefined],
  ] as const
  it.each(rows)('%s %s: no store call before requireObject', async (method, pattern, path, role, body, raw) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await expect(send(path, { method, token: tokens[role], body, raw, type: raw ? 'image/png' : undefined, table: swapped(method, pattern, 'refuse') })).rejects.toThrow('refused (test)')
      expect(handlerCalls()).toEqual([])
    } finally {
      vi.restoreAllMocks()
    }
  })
  it.each(rows)('%s %s: skipping requireObject is 500', async (method, pattern, path, role, body, raw) => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const res = await send(path, { method, token: tokens[role], body, raw, type: raw ? 'image/png' : undefined, table: swapped(method, pattern, 'skip') })
      expect(res.status).toBe(500)
      expect(await res.json()).toEqual({ error: { code: 'unknown' } })
      expect(error.mock.calls.some(([l]) => (l as { event?: string }).event === 'object_check_skipped')).toBe(true)
    } finally {
      vi.restoreAllMocks()
    }
  })
})

describe('a D1 or R2 failure is 503 unavailable; a bug is still 500 (fix round 1, p2-design section 4)', () => {
  /** The test D1 with every statement whose SQL matches `fails` throwing (sign-in's member reads still work). */
  const failingDb = (fails: RegExp): D1Database => new Proxy(env.DB, {
    get(t, prop) {
      if (prop === 'prepare') return (sql: string) => { if (fails.test(sql)) throw new Error('D1_ERROR: storage is down'); return t.prepare(sql) }
      if (prop === 'batch') return (stmts: D1PreparedStatement[]) => t.batch(stmts)
      const v = Reflect.get(t, prop, t)
      return typeof v === 'function' ? v.bind(t) : v
    },
  })
  const failingR2 = { ...env.FILES, put: async () => { throw new Error('R2 down') }, get: env.FILES.get.bind(env.FILES), delete: env.FILES.delete.bind(env.FILES) } as unknown as R2Bucket
  const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => {})
  it.each([
    ['a read route', 'GET', '/api/settings/brand', 'member', undefined, /FROM settings/],
    ['a write route', 'PUT', '/api/settings/brand/g:tz', 'admin', { value: 'Europe/Paris', ifRev: 0 }, /settings/],
    ['the export, first page', 'GET', '/api/audit/export.csv', 'member', undefined, /FROM audit_log a/],
    ['the members list', 'GET', '/api/members', 'member', undefined, /id > \?/],
  ] as const)('%s: 503 unavailable, logged by name', async (_name, method, path, role, body, fails) => {
    const error = quiet()
    try {
      const res = await call(path, { method, token: tokens[role], body, open: e => openStores({ ...e, DB: failingDb(fails) }) })
      expect(res).toEqual({ status: 503, body: { error: { code: 'unavailable' } } })
      expect(error.mock.calls.some(([l]) => (l as { event?: string; error?: string }).event === 'store_unavailable' && (l as { error?: string }).error === 'StoreUnavailableError')).toBe(true)
    } finally {
      vi.restoreAllMocks()
    }
  })
  it('a throwing R2 put on PUT /api/photo: 503 unavailable, nothing written', async () => {
    quiet()
    try {
      const before = await db.prepare('SELECT COUNT(*) AS n FROM audit_log').first<number>('n')
      const res = await call('/api/photo', { method: 'PUT', token: tokens.member, raw: PNG, type: 'image/png', open: e => openStores({ ...e, FILES: failingR2 }) })
      expect(res).toEqual({ status: 503, body: { error: { code: 'unavailable' } } })
      expect(await db.prepare('SELECT COUNT(*) AS n FROM audit_log').first<number>('n')).toBe(before)
    } finally {
      vi.restoreAllMocks()
    }
  })
  it('a TypeError in a handler is not 503: api() rethrows it (server/index.ts answers 500 unknown)', async () => {
    const bug: Handler = async () => { throw new TypeError('a bug') }
    const table = routes.map(r => (r.pattern === '/api/members' && r.method === 'GET' ? { ...r, handler: bug } : r))
    await expect(send('/api/members', { token: tokens.member, table })).rejects.toThrow(TypeError)
  })
})

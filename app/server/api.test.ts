// The /api/* request path (server/api.ts) with auth, the route table and the matrix stood in for: a handler's own
// Response still carries the security headers and no-store, and the Origin check runs on non-GET requests and on a
// WebSocket upgrade GET, never on a plain GET. (vi.mock fails in this pool, "asyncLocalStorage.disable() is not
// implemented", so the parts come in as arguments.) A write row's 2xx tells the sockets its lists, after the answer.
import { env } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api } from './api.ts'
import type { ApiParts } from './api.ts'
import { unwiredStores } from './testing/auth-fixtures.ts'
import { recordSpans, stopRecordingSpans } from './testing/trace.ts'
import { AccessRefusedError } from './auth/index.ts'
import { StoreUnavailableError } from './db/sql.ts'
import { routes } from './routes.ts'
import { changedNothing, markedFiles } from './http.ts'

afterEach(stopRecordingSpans)

const handler = vi.fn(async () => new Response('{"ok":true}', { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=60' } }))
const checkOrigin = vi.fn<ApiParts['checkOrigin']>()
const changed = vi.fn<ApiParts['changed']>(async () => {})
const parts: ApiParts = {
  authenticate: async (_r, _e, _s, _n, requestId) => ({ principal: { kind: 'person', memberId: 'm_probe', role: 'member', subject: 's', requestId, expMs: 4_102_444_800_000 } }),
  checkOrigin,
  checkAccess: () => ({ ok: true }),
  stores: () => unwiredStores,
  routes: [
    { method: 'GET', pattern: '/api/probe', handler }, { method: 'POST', pattern: '/api/probe', handler, changes: ['chat', 'approvals'] },
    { method: 'GET', pattern: '/api/return', handler, changes: ['tools'] },
  ],
  accessMatrix: [
    ...(['GET', 'POST'] as const).map(method => ({ method, pattern: '/api/probe', class: 'baseline' as const, allow: ['member' as const] })),
    { method: 'GET', pattern: '/api/return', class: 'baseline', allow: ['member'] },
  ],
  changed,
}
/** What the request left running after its answer (`ctx.waitUntil`). */
let after: Promise<unknown>[] = []
const ctx = { waitUntil: (p: Promise<unknown>) => { after.push(p) }, passThroughOnException: () => {}, props: {} } as unknown as ExecutionContext
const call = (init: RequestInit = {}) => api(parts, new Request('http://brand.localhost:8787/api/probe', init), env, ctx, 'req-1')

beforeEach(() => {
  checkOrigin.mockReset().mockReturnValue(null)
  handler.mockClear()
  changed.mockReset().mockResolvedValue(undefined)
  after = []
})

describe('the live notice after a write', () => {
  test("a write row's 2xx sends its lists with the caller as the person lists' owner, after the answer", async () => {
    const res = await call({ method: 'POST' })
    expect(res.status).toBe(200)
    expect(after).toHaveLength(1)
    await Promise.all(after)
    expect(changed).toHaveBeenCalledTimes(1)
    expect(changed.mock.calls[0]!.slice(1)).toEqual([['chat', 'approvals'], 'm_probe'])
  })
  test('a read sends none, and neither does a write that did not answer 2xx', async () => {
    await call()
    handler.mockResolvedValueOnce(new Response('{"error":{"code":"conflict"}}', { status: 409 }))
    expect((await call({ method: 'POST' })).status).toBe(409)
    await Promise.all(after)
    expect(changed).not.toHaveBeenCalled()
  })
  test("a read that writes (the sign-in's return) sends its lists with its redirect, and none with a refusal", async () => {
    const back = () => api(parts, new Request('http://brand.localhost:8787/api/return'), env, ctx, 'req-1')
    handler.mockResolvedValueOnce(new Response(null, { status: 303, headers: { Location: '/tools/x?connected=1' } }))
    expect((await back()).status).toBe(303)
    await Promise.all(after)
    expect(changed.mock.calls.map(c => c.slice(1))).toEqual([[['tools'], 'm_probe']])
    changed.mockClear()
    handler.mockResolvedValueOnce(new Response('{"error":{"code":"forbidden"}}', { status: 403 }))
    expect((await back()).status).toBe(403)
    await Promise.all(after)
    expect(changed).not.toHaveBeenCalled()
    // A return the handler marks as changing nothing (one the hub tied to no account) tells no tab.
    handler.mockResolvedValueOnce(changedNothing(new Response(null, { status: 303, headers: { Location: '/tools?connect_error=state_invalid' } })))
    expect((await back()).status).toBe(303)
    await Promise.all(after)
    expect(changed).not.toHaveBeenCalled()
  })
  test('a write that deleted or restored Library files names them in its notice, and only when it did', async () => {
    const files = { ids: ['f_AAAAAAAAAAAAAAAAAAAAAA'], deleted: true }
    handler.mockResolvedValueOnce(markedFiles(new Response('{}'), files))
    await call({ method: 'POST' })
    handler.mockResolvedValueOnce(markedFiles(new Response('{}', { status: 409 }), files))
    await call({ method: 'POST' })
    await Promise.all(after)
    expect(changed.mock.calls.map(c => c.slice(1))).toEqual([[['chat', 'approvals'], 'm_probe', files]])
  })
  test("a person's first sign-in, which bound their invite, tells every tab Members changed; any other sign-in tells none", async () => {
    const first: ApiParts = { ...parts, authenticate: async (...a) => ({ ...(await parts.authenticate(...a) as { principal: never }), bound: true }) }
    expect((await api(first, new Request('http://brand.localhost:8787/api/probe'), env, ctx, 'req-1')).status).toBe(200)
    await Promise.all(after)
    expect(changed.mock.calls.map(c => c.slice(1))).toEqual([[['members'], 'm_probe']])
    changed.mockClear()
    await call()
    await Promise.all(after)
    expect(changed).not.toHaveBeenCalled()
  })
  test('a failed notice is logged and never fails the write', async () => {
    changed.mockRejectedValueOnce(new Error('object unreachable'))
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect((await call({ method: 'POST' })).status).toBe(200)
      await Promise.all(after)
      expect(logged).toHaveBeenCalledWith(expect.objectContaining({ event: 'live_notice_failed', requestId: 'req-1', pattern: '/api/probe' }))
    } finally { logged.mockRestore() }
  })
})

describe('the lists each route names', () => {
  // A write another open page shows must name that page's list, or the page keeps the old rows until a reload.
  test.each([
    ['PUT', '/api/settings/personal/:key', ['personal']],
    ['PUT', '/api/settings/brand/:key', ['meta', 'usage']],
    ['PUT', '/api/notify/channels', ['channels', 'permissions']],
    ['POST', '/api/permissions/:id/remove', ['permissions']],
    ['PUT', '/api/ceiling/:operation', ['permissions']],
    ['GET', '/api/connect/callback', ['tools']],
  ] as const)('%s %s', (method, pattern, lists) => {
    expect(routes.find(r => r.method === method && r.pattern === pattern)?.changes).toEqual(lists)
  })
  test("only the sign-in's return is a read that names lists", () => {
    expect(routes.filter(r => r.method === 'GET' && r.changes !== undefined).map(r => r.pattern)).toEqual(['/api/connect/callback'])
  })
})

describe('a handler cannot opt out of the security headers', () => {
  test('its own Response gets the CSP, nosniff and no-store, and keeps its status, body and other headers', async () => {
    const res = await call()
    expect(handler).toHaveBeenCalledTimes(1)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
    expect(res.headers.get('Content-Type')).toBe('application/json')
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    expect(res.headers.get('Content-Security-Policy')).toContain("default-src 'self'")
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff')
  })
})

describe('the Origin check', () => {
  test('runs on a WebSocket upgrade GET and refuses a bad Origin with 403 bad_origin, before the handler', async () => {
    checkOrigin.mockReturnValue('bad_origin')
    const res = await call({ headers: { Upgrade: 'websocket', Origin: 'http://evil.example.test' } })
    expect(checkOrigin).toHaveBeenCalledTimes(1)
    expect(handler).not.toHaveBeenCalled()
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: { code: 'forbidden', reason: 'bad_origin' } })
    expect(res.headers.get('Cache-Control')).toBe('no-store')
  })
  test('runs on a POST', async () => {
    await call({ method: 'POST' })
    expect(checkOrigin).toHaveBeenCalledTimes(1)
  })
  test('does not run on a plain GET', async () => {
    const res = await call()
    expect(checkOrigin).not.toHaveBeenCalled()
    expect(res.status).toBe(200)
  })
})

describe('the api.request span: the answer the client got, a refusal as an outcome', () => {
  test('a handler\'s ordinary AccessRefusedError: 403, outcome refused with its reason, no exception and no error status', async () => {
    const rec = recordSpans()
    handler.mockRejectedValueOnce(new AccessRefusedError('not_owner'))
    const res = await call()
    expect(res.status).toBe(403)
    const span = rec.one('api.request')
    expect(span.attrs).toMatchObject({
      'inhouse.request_id': 'req-1', 'inhouse.route': 'GET /api/probe', 'inhouse.role': 'member', 'inhouse.matrix_class': 'baseline',
      'inhouse.outcome': 'refused', 'inhouse.refused_at': 'object', 'inhouse.reason': 'not_owner', 'http.response.status_code': 403,
    })
    expect([span.exceptions, span.statuses, span.ended]).toEqual([[], [], true])
  })

  test('a refusal after the handler answered 200 records the 403 the client got, not the handler\'s status', async () => {
    const rec = recordSpans()
    const own: ApiParts = {
      ...parts,
      accessMatrix: [{ method: 'GET', pattern: '/api/probe', class: 'personal', allow: ['member'] }],
      routes: [{ method: 'GET', pattern: '/api/probe', handler: async c => {
        try { c.access.requireObject({ ownerId: 'm_other' }) } catch { /* caught: the gate still refuses the answer */ }
        return new Response('{"ok":true}', { status: 200 })
      } }],
    }
    const res = await api(own, new Request('http://brand.localhost:8787/api/probe'), env, ctx, 'req-2')
    expect(res.status).toBe(403)
    expect(rec.one('api.request').attrs).toMatchObject({ 'http.response.status_code': 403, 'inhouse.outcome': 'refused', 'inhouse.reason': 'not_owner' })
  })

  test('refusals before the handler (sign-in, Origin) are in the span too, with their step and reason', async () => {
    const rec = recordSpans()
    checkOrigin.mockReturnValue('bad_origin')
    expect((await call({ method: 'POST' })).status).toBe(403)
    const signedOut: ApiParts = { ...parts, authenticate: async () => ({ refused: 'unauthorized' }) }
    expect((await api(signedOut, new Request('http://brand.localhost:8787/api/probe'), env, ctx, 'req-3')).status).toBe(401)
    expect(handler).not.toHaveBeenCalled()
    expect(rec.named('api.request').map(s => [s.attrs['inhouse.refused_at'], s.attrs['inhouse.reason'], s.attrs['http.response.status_code'], s.statuses])).toEqual([
      ['origin', 'bad_origin', 403, []], ['auth', 'unauthorized', 401, []],
    ])
  })

  test('a store outage (503) and a bug (thrown) are errors', async () => {
    const rec = recordSpans()
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      handler.mockRejectedValueOnce(new StoreUnavailableError('d1', new Error('down')))
      expect((await call()).status).toBe(503)
      handler.mockRejectedValueOnce(new TypeError('bug'))
      await expect(call()).rejects.toThrow(TypeError)
    } finally { logged.mockRestore() }
    const [outage, bug] = rec.named('api.request')
    expect([outage!.attrs['inhouse.outcome'], outage!.statuses]).toEqual(['unavailable', [{ code: 'error', message: 'unavailable' }]])
    expect([bug!.exceptions, bug!.statuses]).toEqual([[{ name: 'TypeError' }], [{ code: 'error', message: 'TypeError' }]])
  })
})

// Route 170, the public Client ID Metadata Document (Stage 1 M4-O1b, N40), through server/index.ts and servePublic on the
// Workers runtime. Ways it could fail, written first:
//  1. the document names another address than its own as `client_id`, drops a return address or lists one the hub's
//     config doesn't hold, so a login server refuses it (or accepts a return address it shouldn't);
//  2. it changes with the caller: the URL's host, a `Host`-like header, a cookie, a token, the query. It must come from
//     the access config only;
//  3. it sets a cookie or redirects;
//  4. anything from the query is echoed in the answer or written to a log line;
//  5. an unreadable config answers a document built from a guess, instead of 503;
//  6. the page opens more than itself: another method answers, a near path is served, or an `/api/*` path (the return
//     address included) is reachable without sign-in;
// The fixture login server accepting it (the done-when) is the hub's test, app/hub/testing/fixtures/client-document.test.ts:
// the fixtures can't be typechecked from the server project.
import { env } from 'cloudflare:workers'
import { afterEach, describe, expect, it, vi } from 'vitest'
import worker from '../../index.ts'
import { accessMatrix } from '../../access-matrix.ts'
import { publicRoutes } from '../../routes.ts'
import { servePublic } from '../../public/serve.ts'
import { clientIdDocument } from './client-id-doc.ts'

const BRAND = 'https://brand.example.com'
const INHOUSE = 'https://inhouse.example.com'
const CONFIG = JSON.stringify({
  teamDomain: 'https://example-team.cloudflareaccess.com',
  apps: [{ name: 'brand', origin: BRAND, aud: 'a1'.repeat(32) }, { name: 'inhouse', origin: INHOUSE, aud: 'b2'.repeat(32) }],
  serviceTokens: {},
})
const URL_OF_PAGE = `${BRAND}/oauth/client.json`
/** The document, written out by hand (never read from the code under test). */
const WANT = {
  client_id: 'https://brand.example.com/oauth/client.json',
  client_name: 'Inhouse',
  redirect_uris: ['https://inhouse.example.com/api/connect/callback', 'https://brand.example.com/api/connect/callback'],
  grant_types: ['authorization_code', 'refresh_token'],
  response_types: ['code'],
  token_endpoint_auth_method: 'none',
}
const envWith = (access: string | undefined) => ({ ...env, INHOUSE_ACCESS: access }) as unknown as Env
/** An explicit `undefined` access config is "unset" (a default parameter would turn it into the good one). */
const get = (url: string, init: RequestInit = {}, ...access: [string | undefined] | []) =>
  worker.fetch(new Request(url, init) as never, envWith(access.length ? access[0] : CONFIG), {} as ExecutionContext)
const spyLogs = () => (['log', 'info', 'warn', 'error', 'debug'] as const).map(m => vi.spyOn(console, m).mockImplementation(() => {}))
afterEach(() => { vi.restoreAllMocks() })

describe('the document', () => {
  it('is JSON with its own address as client_id and both return addresses, a public client', async () => {
    const res = await get(URL_OF_PAGE)
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toMatch(/^application\/json/)
    expect(await res.json()).toEqual(WANT)
  })
  it('is built from the two app origins and nothing else (the shape function)', () => {
    expect(clientIdDocument('https://b.example.org', 'https://i.example.org')).toEqual({
      ...WANT, client_id: 'https://b.example.org/oauth/client.json',
      redirect_uris: ['https://i.example.org/api/connect/callback', 'https://b.example.org/api/connect/callback'],
    })
  })
  it('sets no cookie, redirects nowhere, and carries the security headers', async () => {
    const res = await get(URL_OF_PAGE, { headers: { Cookie: 'CF_Authorization=x' } })
    expect(res.status).toBe(200)
    expect(res.headers.get('Set-Cookie')).toBeNull()
    expect(res.headers.get('Location')).toBeNull()
    expect(res.redirected).toBe(false)
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff')
  })
  it('is the same whatever the host, a forwarded host, a cookie, a token or the query says', async () => {
    const base = await (await get(URL_OF_PAGE)).text()
    expect(JSON.parse(base)).toEqual(WANT)
    const variants: [string, RequestInit][] = [
      ['https://evil.example.net/oauth/client.json', {}],
      ['http://localhost:8787/oauth/client.json', {}],
      [`${INHOUSE}/oauth/client.json`, {}],
      [URL_OF_PAGE, { headers: { Host: 'evil.example.net', 'X-Forwarded-Host': 'evil.example.net', 'X-Forwarded-Proto': 'http', Forwarded: 'host=evil.example.net', Origin: 'https://evil.example.net' } }],
      [URL_OF_PAGE, { headers: { Authorization: 'Bearer not-a-token', 'Cf-Access-Jwt-Assertion': 'junk', Cookie: 'a=b' } }],
      [`${URL_OF_PAGE}?client_id=https://evil.example.net/x&redirect_uri=https://evil.example.net/cb&host=evil.example.net`, {}],
    ]
    for (const [url, init] of variants) {
      const res = await get(url, init)
      expect(res.status, url).toBe(200)
      expect(await res.text(), url).toBe(base)
    }
  })
  it('reads nothing from the query: a canary in it is neither echoed nor logged (control: the page itself ran)', async () => {
    const logs = spyLogs()
    const canary = 'CANARY-query-61a9'
    const res = await get(`${URL_OF_PAGE}?code=${canary}&state=${canary}&iss=${canary}&error=${canary}&${canary}=1`)
    const text = await res.text()
    expect(res.status, 'the page ran').toBe(200)
    expect(JSON.parse(text).client_id).toBe(URL_OF_PAGE)
    expect(text).not.toContain(canary)
    expect(JSON.stringify([...res.headers])).not.toContain(canary)
    expect(logs.flatMap(l => l.mock.calls).map(a => JSON.stringify(a)).join('')).not.toContain(canary)
  })
})

describe('an unreadable access config', () => {
  it.each([undefined, '', 'not json', '{}', JSON.stringify({ teamDomain: 'https://t.example.com', apps: [], serviceTokens: {} })])('answers 503, never a document (%s)', async access => {
    spyLogs()
    const res = await get(URL_OF_PAGE, {}, access)
    expect(res.status).toBe(503)
    const body = await res.json() as Record<string, unknown>
    expect(body).toEqual({ error: { code: 'unavailable' } })
    expect(JSON.stringify(body)).not.toContain('client_id')
  })
})

describe('what the page does not open', () => {
  it('answers HEAD without a body, and every other method 405 with Allow (never the static assets)', async () => {
    const head = await get(URL_OF_PAGE, { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(await head.text()).toBe('')
    expect(head.headers.get('Content-Type')).toMatch(/^application\/json/)
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      const res = await get(URL_OF_PAGE, { method, ...(method === 'POST' || method === 'PUT' || method === 'PATCH' ? { body: '{}' } : {}) })
      expect(res.status, method).toBe(405)
      expect(res.headers.get('Allow'), method).toBe('GET, HEAD')
      expect(await res.text(), method).toBe('')
    }
  })
  it('serves only the exact path: a near path is not the page', async () => {
    for (const path of ['/oauth/client.json/', '/oauth/client.json.bak', '/oauth/Client.json', '/oauth/client%2Ejson', '/oauth//client.json', '/oauth/client.json%2F', '/oauth', '/oauth/', '/.well-known/oauth-client']) {
      const res = await servePublic(publicRoutes, accessMatrix, new Request(`${BRAND}${path}`), envWith(CONFIG), 'r')
      expect(res, path).toBeNull()
    }
  })
  it('leaves every /api/* path behind sign-in, the return address and the same page name under /api included', async () => {
    spyLogs()
    for (const path of ['/api/oauth/client.json', '/api/connect/callback?code=c&state=s', '/api/connect/slack%3Aworkspace/start', '/api/tools/connections']) {
      const res = await get(`${BRAND}${path}`, { headers: { Origin: BRAND } })
      expect(res.status, path).toBe(401)
    }
    for (const path of ['/api/oauth/client.json', '/api/connect/callback']) {
      const res = await get(`${BRAND}${path}`, { method: 'POST', body: '{}', headers: { Origin: BRAND, 'Content-Type': 'application/json' } })
      expect(res.status, `POST ${path}`).toBe(401)
    }
  })
  it('hands a route only INHOUSE_ACCESS and puts the security headers on its answer, whatever the route does', async () => {
    const seen: unknown[] = []
    const table = [{ method: 'GET', pattern: '/oauth/client.json', handler: async (c: { env: unknown }) => { seen.push(c.env); return new Response('bare') } }] as const
    const res = await servePublic(table, accessMatrix, new Request(URL_OF_PAGE), envWith(CONFIG), 'r')
    expect(res?.status).toBe(200)
    expect(Object.keys(seen[0] as object)).toEqual(['INHOUSE_ACCESS'])
    expect(res?.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(res?.headers.get('Cache-Control')).toBe('no-store')
  })
  it('a public route without its matrix row answers 500 and never runs (control: the same route with its row runs)', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const handler = vi.fn(async () => new Response('ran'))
    const table = [{ method: 'GET', pattern: '/oauth/client.json', handler }] as const
    const request = () => new Request(URL_OF_PAGE)
    expect((await servePublic(table, accessMatrix, request(), envWith(CONFIG), 'r'))?.status).toBe(200)
    expect(handler).toHaveBeenCalledTimes(1)
    const without = accessMatrix.filter(r => r.pattern !== '/oauth/client.json')
    expect((await servePublic(table, without, request(), envWith(CONFIG), 'r'))?.status).toBe(500)
    expect((await servePublic(table, accessMatrix.map(r => (r.pattern === '/oauth/client.json' ? { ...r, class: 'open' as const } : r)), request(), envWith(CONFIG), 'r'))?.status).toBe(500)
    expect(handler).toHaveBeenCalledTimes(1)
    expect(error).toHaveBeenCalled()
  })
})

// Sign-in, the product half: the public Client ID Metadata Document, from outside, on the test build
// (and on the sandbox, which runs the same spec). Oracles are literal: the document is written out here from the test
// build's one app origin, never read from the code under test. Ways it can fail, written first:
//  1. the page needs a sign-in (a login server has none), or answers a cookie or a redirect;
//  2. it changes with the host, a forwarded host, a token or the query, or echoes any of them;
//  3. it lists the wrong `client_id` or return addresses (the fixture login server's check, app/hub/testing/fixtures/
//     client-document.test.ts, is the other half of that);
//  4. it opens more than itself: another method, a near path, any /api/* path (the return address included) without
//     a sign-in.
// What `iss` and the member do on the way to the hub is connect.test.ts's (a fake hub): the test build's hub has no
// login server to send one until M4-O1a.
import { expect, test } from '@playwright/test'
import { actor, appOrigin, call, expectError, fetchRaw } from './kit.ts'

const brand = appOrigin()
const PAGE = '/oauth/client.json'
/** The document for the test build's origins, written out by hand. */
const WANT = {
  client_id: `${brand}${PAGE}`,
  client_name: 'Inhouse',
  redirect_uris: [`${brand}/api/connect/callback`],
  grant_types: ['authorization_code', 'refresh_token'],
  response_types: ['code'],
  token_endpoint_auth_method: 'none',
}

test('an unauthenticated fetch reads the document: JSON, its own address as client_id, its one return address, no cookie, no redirect', async ({ request }) => {
  const r = await fetchRaw(request, 'GET', `${brand}${PAGE}`, { Accept: 'application/json' })
  expect(r.status, r.text).toBe(200)
  expect(r.headers['content-type']).toMatch(/^application\/json/)
  expect(r.json).toEqual(WANT)
  expect(r.headers['set-cookie'], 'no cookie').toBeUndefined()
  expect(r.headers.location, 'no redirect').toBeUndefined()
  expect(r.headers['x-content-type-options']).toBe('nosniff')
})

test('it is the same with a token, a forwarded host or a query, and echoes none of them', async ({ request }) => {
  const canary = 'CANARY-client-doc-61a9'
  const base = (await fetchRaw(request, 'GET', `${brand}${PAGE}`, {})).text
  expect(JSON.parse(base)).toEqual(WANT)
  const variants: [string, Record<string, string>][] = [
    [`${brand}${PAGE}`, { 'X-Forwarded-Host': 'evil.example.net', 'X-Forwarded-Proto': 'http', Forwarded: 'host=evil.example.net', Origin: 'https://evil.example.net' }],
    [`${brand}${PAGE}`, { Cookie: 'CF_Authorization=junk', 'Cf-Access-Jwt-Assertion': 'junk', Authorization: 'Bearer junk' }],
    [`${brand}${PAGE}?code=${canary}&state=${canary}&iss=${canary}&client_id=https://evil.example.net/x`, {}],
  ]
  for (const [url, headers] of variants) {
    const r = await fetchRaw(request, 'GET', url, headers)
    expect(r.status, url).toBe(200)
    expect(r.text, url).toBe(base)
    expect(JSON.stringify(r.headers), url).not.toContain(canary)
  }
  // A real person's token changes nothing either (the page ignores sign-in).
  const signedIn = await call(request, actor('admin'), 'GET', PAGE)
  expect(signedIn.status, signedIn.text).toBe(200)
  expect(signedIn.text).toBe(base)
})

test('HEAD answers the headers only; every other method is 405 and never the single-page fallback', async ({ request }) => {
  const head = await fetchRaw(request, 'HEAD', `${brand}${PAGE}`, {})
  expect(head.status).toBe(200)
  expect(head.text).toBe('')
  for (const method of ['POST', 'PUT', 'DELETE']) {
    const r = await fetchRaw(request, method, `${brand}${PAGE}`, { Origin: brand, 'Content-Type': 'application/json' }, '{}')
    expect(r.status, method).toBe(405)
    expect(r.headers.allow, method).toBe('GET, HEAD')
    expect(r.text, method).toBe('')
  }
})

test('every other path stays behind sign-in: the same name under /api, the return address, and a connection', async ({ request }) => {
  for (const path of ['/api/oauth/client.json', '/api/connect/callback?code=c&state=s&iss=x', '/api/tools/connections', '/api/tools/connections/mcp:e2enobody']) {
    expectError(await fetchRaw(request, 'GET', `${brand}${path}`, {}), 401, 'unauthorized')
    expectError(await fetchRaw(request, 'GET', `${brand}${path}`, { 'Cf-Access-Jwt-Assertion': 'not-a-token' }), 401, 'unauthorized')
  }
})

test('a near path is not the page: it never answers the document', async ({ request }) => {
  for (const path of ['/oauth/client.json/', '/oauth/client.json.bak', '/oauth/Client.json', '/oauth//client.json']) {
    const r = await fetchRaw(request, 'GET', `${brand}${path}`, {})
    expect(r.json?.client_id, path).toBeUndefined()
    expect(r.headers['content-type'] ?? '', path).not.toMatch(/^application\/json/)
  }
})

// An Access path covers its sub-paths and matches case-insensitively (#1077), so on a brand host whatever answers under
// or on another spelling of the two paths Access opens without a sign-in answers past Access. There only a 404 may
// answer, never the single-page fallback (the app's page); the diagram frame's script itself stays the static asset
// with its own headers.
test('under the client ID page and the diagram frame\'s script only a 404 answers, never the app\'s page', async ({ request }) => {
  for (const path of [
    '/oauth/client.json/', '/oauth/client.json/x', '/oauth/client.json/x/index.html', '/diagram-frame.js/', '/diagram-frame.js/x', '/diagram-frame.js/x/index.html',
    '/OAUTH/CLIENT.JSON/x', '/Oauth/Client.json/x', '/DIAGRAM-FRAME.JS/x', '/OAUTH/CLIENT.JSON', '/DIAGRAM-FRAME.JS',
  ]) {
    for (const method of ['GET', 'HEAD']) {
      const r = await fetchRaw(request, method, `${brand}${path}`, { Accept: 'text/html' })
      expect(r.status, `${method} ${path}`).toBe(404)
      expect(r.text, `${method} ${path}`).toBe('')
      expect(r.headers['x-content-type-options'], `${method} ${path}`).toBe('nosniff')
    }
  }
  const script = await fetchRaw(request, 'GET', `${brand}/diagram-frame.js`, {})
  expect(script.status).toBe(200)
  expect(script.headers['content-type']).toMatch(/javascript/)
  expect(script.headers['cache-control']).toBe('public, max-age=0, must-revalidate')
  // The bundled script carries "<html" inside its own strings, so only the start of the body tells a script from a page.
  expect(script.text.length).toBeGreaterThan(0)
  expect(script.text.trimStart()).not.toMatch(/^<(?:!doctype\s+html|html\b)/i)
})

// Every other path no file has reaches the Worker too, which answers the app's page with that page's own headers.
test('another dotted path still answers the app\'s page with its security headers', async ({ request }) => {
  for (const path of ['/x.y', '/brand.example/z']) {
    const r = await fetchRaw(request, 'GET', `${brand}${path}`, { Accept: 'text/html' })
    expect(r.status, path).toBe(200)
    expect(r.headers['content-type'], path).toMatch(/^text\/html/)
    expect(r.headers['content-security-policy'], path).toContain("frame-ancestors 'none'")
    expect(r.headers['x-content-type-options'], path).toBe('nosniff')
  }
})

// `_headers` lets a browser keep these folders' files, a script for a year: were a missing one answered with the app's
// page, a browser that asked for a new build's script a moment too early would keep that page in its place.
test('a missing script or font is an empty 404 that is never stored, never the app\'s page', async ({ request }) => {
  for (const path of ['/assets/index-gone.js', '/fonts/gone.woff2']) {
    for (const mode of ['cors', 'navigate']) {
      const r = await fetchRaw(request, 'GET', `${brand}${path}`, { 'Sec-Fetch-Mode': mode })
      expect([r.status, r.headers['cache-control'], r.text], `${mode} ${path}`).toEqual([404, 'no-store', ''])
      expect(r.headers['x-content-type-options'], `${mode} ${path}`).toBe('nosniff')
    }
  }
})

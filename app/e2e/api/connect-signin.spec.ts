// Sign-in, the product half (Stage 1 M4-O1b, N40): the public Client ID Metadata Document, from outside, on the test build
// (and on the sandbox, which runs the same spec). Oracles are literal: the document is written out here from the test
// build's two app origins, never read from the code under test. Ways it can fail, written first:
//  1. the page needs a sign-in (a login server has none), or answers a cookie or a redirect;
//  2. it changes with the host, a forwarded host, a token or the query, or echoes any of them;
//  3. it lists the wrong `client_id` or return addresses (the fixture login server's check, app/hub/testing/fixtures/
//     client-document.test.ts, is the other half of that);
//  4. it opens more than itself: another method, a near path, any /api/* path (the return address included) without
//     a sign-in.
// What `iss` and the actor kind do on the way to the hub is connect.test.ts's (a fake hub): the test build's hub has no
// login server to send one until M4-O1a.
import { expect, test } from '@playwright/test'
import { actor, appOrigin, call, expectError, fetchRaw } from './kit.ts'

const brand = appOrigin('brand')
const inhouse = appOrigin('inhouse')
const PAGE = '/oauth/client.json'
/** The document for the test build's origins, written out by hand. */
const WANT = {
  client_id: `${brand}${PAGE}`,
  client_name: 'Inhouse',
  redirect_uris: [`${inhouse}/api/connect/callback`, `${brand}/api/connect/callback`],
  grant_types: ['authorization_code', 'refresh_token'],
  response_types: ['code'],
  token_endpoint_auth_method: 'none',
}

test('an unauthenticated fetch reads the document: JSON, its own address as client_id, both return addresses, no cookie, no redirect', async ({ request }) => {
  const r = await fetchRaw(request, 'GET', `${brand}${PAGE}`, { Accept: 'application/json' })
  expect(r.status, r.text).toBe(200)
  expect(r.headers['content-type']).toMatch(/^application\/json/)
  expect(r.json).toEqual(WANT)
  expect(r.headers['set-cookie'], 'no cookie').toBeUndefined()
  expect(r.headers.location, 'no redirect').toBeUndefined()
  expect(r.headers['x-content-type-options']).toBe('nosniff')
})

test('it is the same on the other app\'s host, with a token, a forwarded host or a query, and echoes none of them', async ({ request }) => {
  const canary = 'CANARY-client-doc-61a9'
  const base = (await fetchRaw(request, 'GET', `${brand}${PAGE}`, {})).text
  expect(JSON.parse(base)).toEqual(WANT)
  const variants: [string, Record<string, string>][] = [
    [`${inhouse}${PAGE}`, {}],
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
  // The return address as the Inhouse team's own app, too (route 69 is that app's, behind its own sign-in).
  expectError(await fetchRaw(request, 'GET', `${inhouse}/api/connect/callback?code=c&state=s`, {}), 401, 'unauthorized')
})

test('a near path is not the page: it never answers the document', async ({ request }) => {
  for (const path of ['/oauth/client.json/', '/oauth/client.json.bak', '/oauth/Client.json', '/oauth//client.json']) {
    const r = await fetchRaw(request, 'GET', `${brand}${path}`, {})
    expect(r.json?.client_id, path).toBeUndefined()
    expect(r.headers['content-type'] ?? '', path).not.toMatch(/^application\/json/)
  }
})

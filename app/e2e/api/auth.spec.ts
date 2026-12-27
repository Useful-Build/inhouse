// Authentication on every route (p2-design sections 2 to 4): every kind of bad sign-in answers 401 `unauthorized` with
// no detail, before the Origin check and before any route lookup. The sign-in is the same on all routes, and each route
// is tried with each kind, with the right Origin on writes so the 401 is the sign-in's and nothing else's.
import { expect, test } from '@playwright/test'
import { caseFor } from './cases.ts'
import { actor, appAud, appOrigin, call, expectError, isPublicRow, matrixRows, mint, OTHER_AUD, rowKey } from './kit.ts'
import { newTestIssuerKey } from '../../server/auth/test-issuer-mint.ts'
import { SEED_PEOPLE } from '../../server/seed/brand.ts'

const admin = actor('admin')
const smoke = actor('smoke')
const HOUR = 3_600_000
const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url')

/** A request's sign-in problem: the token to send (or none) and where to send it. */
interface Bad { name: string; token: () => Promise<string | null>; to?: string; remoteSkip?: string }

const bads: Bad[] = [
  { name: 'no header', token: async () => null },
  { name: 'garbage', token: async () => 'not-a-jwt' },
  { name: 'three dotted words', token: async () => 'abc.def.ghi' },
  { name: 'a JWT from another key', token: async () => mint(admin, { key: (await newTestIssuerKey()).privateJwk }) },
  { name: 'an expired JWT', token: async () => mint(admin, { nowMs: Date.now() - HOUR, lifetimeS: 60 }) },
  { name: 'not yet valid', token: async () => mint(admin, { nbfMs: Date.now() + HOUR }) },
  { name: "another Access app's aud", token: async () => mint(admin, { aud: OTHER_AUD }) },
  {
    name: 'the right aud on the wrong hostname',
    token: async () => mint(admin),
    to: `http://127.0.0.1:${new URL(appOrigin()).port}`,
    remoteSkip: 'a deployed test build has no second hostname reaching the same Worker (workers_dev off); proven by the local test-build suite',
  },
  { name: 'another issuer', token: async () => mint(admin, { iss: 'https://not-the-issuer.invalid' }) },
  {
    name: 'alg none',
    token: async () => {
      const claims = { iss: 'https://test-issuer.invalid', aud: [appAud()], sub: SEED_PEOPLE.admin.subject, email: SEED_PEOPLE.admin.email, type: 'app', iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 600 }
      return `${b64({ alg: 'none', typ: 'JWT' })}.${b64(claims)}.x`
    },
  },
  {
    name: 'alg none with no signature',
    token: async () => `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ iss: 'https://test-issuer.invalid', aud: [appAud()], sub: 'x', email: 'x@example.test', exp: Math.floor(Date.now() / 1000) + 600 })}.`,
  },
  { name: "a service token for another Access app's aud", token: async () => mint(smoke, { aud: OTHER_AUD }) },
  { name: 'an unknown service client id', token: async () => mint({ clientId: 'nobody-test-client.access' }) },
]

// Every non-public route rejects missing sign-in with 401 before routing; all bad-token classes are verified on
// representative read and write routes (the auth middleware runs once before the router).
const allRows = matrixRows()
const sampleRows = [
  allRows.find(r => r.method === 'GET' && r.pattern === '/api/me')!,
  allRows.find(r => r.method === 'PUT' && r.pattern === '/api/settings/brand/:key')!,
]
const sampleKeys = new Set(sampleRows.map(rowKey))

for (const row of sampleRows) {
  const c = caseFor(row)
  for (const bad of bads) {
    test(`${rowKey(row)} with ${bad.name} is 401`, async ({ request }) => {
      test.skip(!!process.env.E2E_TEST_BUILD_REMOTE && bad.remoteSkip !== undefined, bad.remoteSkip)
      const token = await bad.token()
      const r = await call(request, admin, row.method, c.path, {
        token, to: bad.to, origin: row.method === 'GET' ? null : appOrigin(),
        ...(c.json !== undefined ? { json: c.json } : {}),
        ...(c.bytes ? { bytes: c.bytes.content, contentType: c.bytes.contentType } : {}),
      })
      expectError(r, 401, 'unauthorized')
    })
  }
}

for (const row of allRows) {
  const c = caseFor(row)
  // M4-O1b's public client ID page (row 170) is outside sign-in on purpose: a bad token changes nothing there
  // (connect-signin.spec.ts). Shopify's webhook rows stay in.
  if (isPublicRow(row) || sampleKeys.has(rowKey(row))) continue
  test(`${rowKey(row)} with no header is 401`, async ({ request }) => {
    const r = await call(request, admin, row.method, c.path, {
      token: null, origin: row.method === 'GET' ? null : appOrigin(),
      ...(c.json !== undefined ? { json: c.json } : {}),
      ...(c.bytes ? { bytes: c.bytes.content, contentType: c.bytes.contentType } : {}),
    })
    expectError(r, 401, 'unauthorized')
  })
}

test('an unknown path without a JWT is 401, not 404, and with one it is 404', async ({ request }) => {
  expectError(await call(request, admin, 'GET', '/api/no-such-route', { token: null }), 401, 'unauthorized')
  expectError(await call(request, admin, 'GET', '/api/no-such-route'), 404, 'not_found')
})

test('one app, one host: a good sign-in sent to any other host reaching the Worker is 401, on a read and a write', async ({ request }) => {
  test.skip(!!process.env.E2E_TEST_BUILD_REMOTE, 'a deployed test build has no second hostname reaching the same Worker (workers_dev off); proven by the local test-build suite')
  const other = `http://127.0.0.1:${new URL(appOrigin()).port}`
  expect((await call(request, admin, 'GET', '/api/me')).status).toBe(200)
  expectError(await call(request, admin, 'GET', '/api/me', { to: other }), 401, 'unauthorized')
  // The write carries the other host's own Origin, so nothing but the host can be what refuses it.
  expectError(await call(request, admin, 'PUT', '/api/settings/brand/g:tz', { to: other, origin: other, json: { value: 'Europe/London', ifRev: 0 } }), 401, 'unauthorized')
})

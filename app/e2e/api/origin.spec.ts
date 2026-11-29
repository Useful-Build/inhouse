// `Origin` on every write (p2-design section 2): a signed-in caller whose Origin is missing, another site's, `null` or
// sent with `Sec-Fetch-Site: cross-site` gets 403 `bad_origin`, before the route runs. OPTIONS answers 405 (no CORS).
import { expect, test } from '@playwright/test'
import { caseFor } from './cases.ts'
import { actor, appOrigin, call, expectError, isPublicRow, matrixRows, rowKey } from './kit.ts'
import type { CallOptions } from './kit.ts'

// The matrix POSTs /api/pause (route 36): resume after this file so the test build's agent isn't left paused for later
// specs (#153 round 1, L7; approved exception to the orchestrator-owned specs, this hook only).
test.afterAll(async ({ request }) => { await call(request, actor('admin'), 'POST', '/api/resume', { json: {} }) })
// The release token's same-origin POST /api/ops/drain below really drains the test build's brand: undrain it after this
// file (the test build's DELETE /api/ops/drain), so later specs and the next run see an undrained pool.
test.afterAll(async ({ request }) => {
  const r = await call(request, actor('release'), 'DELETE', '/api/ops/drain')
  expect(r.status, r.text).toBe(200)
})

const admin = actor('admin')
const rows = matrixRows()
// P8a F2's webhook rows have no browser caller and no Origin rule: Shopify's signature answers first (webhooks.spec.ts).
const writes = rows.filter(r => r.method !== 'GET' && r.class !== 'webhook')

const bodyOf = (row: (typeof rows)[number]): CallOptions => {
  const c = caseFor(row)
  return { ...(c.json !== undefined ? { json: c.json } : {}), ...(c.bytes ? { bytes: c.bytes.content, contentType: c.bytes.contentType } : {}) }
}

const badOrigins: { name: string; options: CallOptions }[] = [
  { name: 'no Origin', options: { origin: null } },
  { name: 'another origin', options: { origin: 'https://evil.example.test' } },
  { name: 'the other app\'s origin', options: { origin: appOrigin('inhouse') } },
  { name: 'Origin: null', options: { origin: 'null' } },
  { name: 'the right Origin with Sec-Fetch-Site: cross-site', options: { headers: { 'Sec-Fetch-Site': 'cross-site' } } },
  { name: 'the right Origin with Sec-Fetch-Site: same-site', options: { headers: { 'Sec-Fetch-Site': 'same-site' } } },
]

for (const row of writes) {
  for (const bad of badOrigins) {
    test(`${rowKey(row)} with ${bad.name} is 403 bad_origin`, async ({ request }) => {
      expectError(await call(request, admin, row.method, caseFor(row).path, { ...bodyOf(row), ...bad.options }), 403, 'forbidden', 'bad_origin')
    })
  }
  test(`${rowKey(row)} with the right Origin and Sec-Fetch-Site: same-origin gets past the check`, async ({ request }) => {
    // P3's drain and warm-up are the release token's (open rows): it sends the brand Origin like any client. A row the
    // Admin isn't allowed on (P5 W1's route 68, P6a's route 82: the Inhouse team only) goes as the Inhouse team, so the
    // role check's 403 isn't read as the Origin check's. Stage 1 M4's rows 165 and 166 list admin for M4-X's rule, but a
    // technical write that isn't `adminWrite` refuses an Admin as read-only, so those go as the Inhouse team too.
    const adminWrites = row.allow.includes('admin') && (row.class !== 'technical' || row.adminWrite)
    const who = row.services.includes('release') ? actor('release') : adminWrites ? admin : actor('inhouse')
    const r = await call(request, who, row.method, caseFor(row).path, { ...bodyOf(row), headers: { 'Sec-Fetch-Site': 'same-origin' } })
    expect(r.status, r.text).not.toBe(403)
  })
}

for (const row of rows) {
  test(`OPTIONS ${rowKey(row)} is 405, with a sign-in or without`, async ({ request }) => {
    const path = caseFor(row).path
    // M4-O1b's public client ID page (row 170) is served before sign-in (server/public/serve.ts): 405 with its own Allow,
    // signed in or not, and no CORS. Every /api/* row, Shopify's webhooks included, keeps the assertions below.
    if (isPublicRow(row)) {
      for (const token of [undefined, null]) {
        const r = await call(request, admin, 'OPTIONS', path, token === null ? { token: null } : {})
        expect(r.status, `${token === null ? 'unsigned' : 'signed in'}: ${r.text}`).toBe(405)
        expect(r.headers.allow).toBe('GET, HEAD')
        expect(r.headers['access-control-allow-origin'], 'no CORS').toBeUndefined()
      }
      return
    }
    const signedIn = await call(request, admin, 'OPTIONS', path)
    expect(signedIn.status, signedIn.text).toBe(405)
    expect(signedIn.headers.allow).toBe('GET, HEAD, POST, PUT, DELETE')
    expect(signedIn.headers['access-control-allow-origin'], 'the API serves no CORS').toBeUndefined()
    // Without a sign-in the 401 comes first, as for every other method.
    expectError(await call(request, admin, 'OPTIONS', path, { token: null }), 401, 'unauthorized')
  })
}

test('a write on the Inhouse hostname needs the Inhouse origin, not the brand one', async ({ request }) => {
  const alex = actor('inhouse')
  expectError(await call(request, alex, 'POST', '/api/client-error', { json: {}, origin: appOrigin('brand') }), 403, 'forbidden', 'bad_origin')
  const ok = await call(request, alex, 'POST', '/api/client-error', { json: {} })
  expect(ok.status, ok.text).not.toBe(403)
})

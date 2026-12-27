// `Origin` on every write (p2-design section 2): a signed-in caller whose Origin is missing, another site's, `null` or
// sent with `Sec-Fetch-Site: cross-site` gets 403 `bad_origin`, before the route runs. OPTIONS answers 405 (no CORS).
import { expect, test } from '@playwright/test'
import { caseFor } from './cases.ts'
import { actor, call, expectError, isPublicRow, matrixRows, rowKey } from './kit.ts'
import type { CallOptions } from './kit.ts'

// The sweep POSTs /api/pause (route 36): resume so later specs don't find the test build's agent paused.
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
  { name: 'Origin: null', options: { origin: 'null' } },
  { name: 'the right Origin with Sec-Fetch-Site: cross-site', options: { headers: { 'Sec-Fetch-Site': 'cross-site' } } },
  { name: 'the right Origin with Sec-Fetch-Site: same-site', options: { headers: { 'Sec-Fetch-Site': 'same-site' } } },
]

// All five bad-origin variants and the positive same-origin check run on representative Admin and release writes;
// every other write route still proves it passes through the Origin middleware via a cross-origin refusal.
const sampleWrites = [
  writes.find(r => r.method === 'PUT' && r.pattern === '/api/settings/brand/:key')!,
  writes.find(r => r.services.includes('release'))!,
]

for (const row of sampleWrites) {
  for (const bad of badOrigins) {
    test(`${rowKey(row)} with ${bad.name} is 403 bad_origin`, async ({ request }) => {
      expectError(await call(request, admin, row.method, caseFor(row).path, { ...bodyOf(row), ...bad.options }), 403, 'forbidden', 'bad_origin')
    })
  }
  test(`${rowKey(row)} with the right Origin and Sec-Fetch-Site: same-origin gets past the check`, async ({ request }) => {
    const release = row.services.includes('release')
    expect(release || row.allow.includes('admin'), `${rowKey(row)}: neither the release token nor an Admin may write it`).toBe(true)
    const who = release ? actor('release') : admin
    const r = await call(request, who, row.method, caseFor(row).path, { ...bodyOf(row), headers: { 'Sec-Fetch-Site': 'same-origin' } })
    expect(r.status, r.text).not.toBe(403)
  })
}

for (const row of writes) {
  if (sampleWrites.includes(row)) continue
  test(`${rowKey(row)} with another origin is 403 bad_origin`, async ({ request }) => {
    expectError(await call(request, admin, row.method, caseFor(row).path, { ...bodyOf(row), origin: 'https://evil.example.test' }), 403, 'forbidden', 'bad_origin')
  })
}

const sampleOptions = [
  rows.find(r => r.method === 'GET' && r.pattern === '/api/me')!,
  rows.find(r => r.method === 'PUT' && r.pattern === '/api/settings/brand/:key')!,
  ...rows.filter(isPublicRow),
]

for (const row of sampleOptions) {
  test(`OPTIONS ${rowKey(row)} is 405, with a sign-in or without`, async ({ request }) => {
    const path = caseFor(row).path
    // Public client ID page is served before sign-in (server/public/serve.ts): 405 with its own Allow,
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

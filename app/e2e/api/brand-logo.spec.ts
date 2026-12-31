// The brand's logo (routes 196 to 198): an Admin's upload is served to the whole team byte for byte with its stored type,
// `nosniff` and the sandbox; an SVG, a mislabelled or a too large file is refused and leaves the logo as it was; a Member
// can't change it, and a service token reaches none of it.
import { expect, test } from '@playwright/test'
import { actor, call, expectError, imageBytes } from './kit.ts'

const admin = actor('admin')
const dana = actor('memberA')
const URL = '/api/brand/logo'
test.describe.configure({ mode: 'serial' })
test.afterAll(async ({ request }) => { await call(request, admin, 'DELETE', URL) })

test('an Admin uploads, replaces and removes it; the team reads the one there is', async ({ request }) => {
  const urls: string[] = []
  for (const type of ['image/png', 'image/jpeg'] as const) {
    const bytes = imageBytes(type, 200)
    const put = await call(request, admin, 'PUT', URL, { bytes, contentType: type })
    expect(put.status, put.text).toBe(200)
    expect(put.json).toEqual({ logoUrl: expect.stringMatching(/^\/api\/brand\/logo\?v=[0-9a-f]{32}$/) })
    urls.push(put.json.logoUrl)
    for (const who of [dana, admin]) {
      expect((await call(request, who, 'GET', '/api/settings/brand')).json.logoUrl).toBe(put.json.logoUrl)
      const got = await call(request, who, 'GET', put.json.logoUrl)
      expect(got.status, got.text).toBe(200)
      expect(got.headers['content-type']).toBe(type)
      expect(got.headers['x-content-type-options']).toBe('nosniff')
      expect(got.headers['content-security-policy']).toBe("default-src 'none'; sandbox")
      expect(got.headers['cache-control']).toBe('private, no-cache')
      expect(got.bytes.equals(bytes)).toBe(true)
    }
  }
  expect(urls[0], 'a replaced logo gets a new URL').not.toBe(urls[1])
  expect((await call(request, admin, 'DELETE', URL)).json).toEqual({ logoUrl: null })
  expectError(await call(request, dana, 'GET', URL), 404, 'not_found')
})

test('refused writes leave the logo as it was', async ({ request }) => {
  const keep = imageBytes('image/webp', 90)
  expect((await call(request, admin, 'PUT', URL, { bytes: keep, contentType: 'image/webp' })).status).toBe(200)
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>')
  for (const [bytes, contentType, reason] of [
    [svg, 'image/svg+xml', 'bad_type'], [svg, 'image/png', 'bad_type'], [imageBytes('image/png'), 'image/jpeg', 'bad_type'],
    [imageBytes('image/png', 1024 * 1024 + 1), 'image/png', 'too_large'],
  ] as const) expectError(await call(request, admin, 'PUT', URL, { bytes, contentType }), 400, 'invalid', reason)
  for (const who of [dana, actor('smoke'), actor('monitor')]) {
    expectError(await call(request, who, 'PUT', URL, { bytes: imageBytes('image/png'), contentType: 'image/png' }), 403, 'forbidden')
    expectError(await call(request, who, 'DELETE', URL), 403, 'forbidden')
  }
  for (const who of ['smoke', 'monitor'] as const) expectError(await call(request, actor(who), 'GET', URL), 403, 'forbidden')
  expect((await call(request, dana, 'GET', URL)).bytes.equals(keep)).toBe(true)
})

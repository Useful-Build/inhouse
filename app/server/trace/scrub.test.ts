import { describe, expect, it } from 'vitest'
import { scrubDeep, scrubSecrets } from './scrub.ts'

const scrub = (text: string, known: readonly string[] = []): string => scrubSecrets(text, known)

describe('scrubSecrets: each kind of secret', () => {
  it('replaces Authorization header values, in a header line and in JSON', () => {
    expect(scrub('Authorization: Bearer abcDEF123456xyz')).toBe('Authorization: [secret:bearer]')
    expect(scrub('authorization: Basic dXNlcjpwYXNzd29yZA==')).toBe('authorization: [secret:bearer]')
    expect(scrub('{"Authorization":"Bearer abc123def456ghi"}')).toBe('{"Authorization":"[secret:bearer]"}')
    expect(scrub('{\\"Authorization\\":\\"Bearer abc123def456ghi\\"}')).toBe('{\\"Authorization\\":\\"[secret:bearer]\\"}')
  })

  it('replaces a bare Bearer token with digits, in any case', () => {
    expect(scrub('retry with bearer 8f3a9c1d2e4b5a6f7081 failed')).toBe('retry with [secret:bearer] failed')
  })

  it('replaces a JWT, header or not', () => {
    const jwt = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlLWJ5dGVz'
    expect(scrub(`Cf-Access-Jwt-Assertion: ${jwt}`)).toBe('Cf-Access-Jwt-Assertion: [secret:jwt]')
    expect(scrub(`token ${jwt}.`)).toBe('token [secret:jwt].')
    expect(scrub('eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4In0.')).toBe('[secret:jwt]')
  })

  it('replaces Anthropic keys', () => {
    expect(scrub('key sk-ant-api03-AbCdEf_123-xyz done')).toBe('key [secret:anthropic] done')
  })

  // The vendor prefixes are joined at run time so the repo's own secret scanning doesn't take a fake key for a real one.
  it.each([
    ['sk-', 'sk-proj-AbCdEfGhIjKlMnOpQrStUv123456'],
    ['pk-lf-', 'pk-lf-1a2b3c4d-5e6f-7a8b-9c0d-e1f2a3b4c5d6'],
    ['sk-lf-', 'sk-lf-1a2b3c4d-5e6f-7a8b-9c0d-e1f2a3b4c5d6'],
    ['ghp_', 'ghp_abcdefghijklmnopqrstuvwxyz0123456789'],
    ['gho_', 'gho_abcdefghijklmnopqrstuvwxyz0123456789'],
    ['github_pat_', 'github_pat_11ABCDEFG0abcdefghijkl_mnopqrstuvwxyz0123456789'],
    ['xox', `${'xo'}xb-1234567890-0987654321-AbCdEfGhIjKlMnOpQrSt`],
    ['shpat_', `${'shp'}at_0123456789abcdef0123456789abcdef`],
    ['shpss_', `${'shp'}ss_0123456789abcdef0123456789abcdef`],
    ['shpca_', `${'shp'}ca_0123456789abcdef0123456789abcdef`],
    ['AKIA', 'AKIAIOSFODNN7EXAMPLE'],
    ['AIza', 'AIzaSyA1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q'],
    ['sk_live_', 'sk_live_51Habcdefghijklmnop'],
    ['rk_live_', 'rk_live_51Habcdefghijklmnop'],
  ])('replaces a %s key', (_prefix, key) => {
    expect(scrub(`token: ${key} (rotated)`)).toBe('token: [secret:api_key] (rotated)')
    expect(scrub(`GITHUB_TOKEN=${key}`)).toBe('GITHUB_TOKEN=[secret:api_key]')
  })

  it('replaces OAuth values in a query string, keeping the names', () => {
    expect(scrub('GET /cb?code=4%2F0AfJohXn_abc&state=Zm9vYmFyYmF6&scope=read')).toBe(
      'GET /cb?code=[secret:oauth]&state=[secret:oauth]&scope=read',
    )
    expect(scrub('grant_type=refresh_token&refresh_token=1%2F%2F0gAbCdEf&client_secret=s3cr3t')).toBe(
      'grant_type=refresh_token&refresh_token=[secret:oauth]&client_secret=[secret:oauth]',
    )
    expect(scrub('code_verifier=dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk&id_token=abc.def')).toBe(
      'code_verifier=[secret:oauth]&id_token=[secret:oauth]',
    )
    expect(scrub('access_token=ya29.a0AfH6SMB')).toBe('access_token=[secret:oauth]')
  })

  it('replaces OAuth values in JSON fields, also inside an escaped JSON string', () => {
    expect(scrub('{"access_token": "ya29.a0AfH6SMB", "expires_in": 3599}')).toBe(
      '{"access_token": "[secret:oauth]", "expires_in": 3599}',
    )
    expect(scrub('{"result":"{\\"refresh_token\\":\\"1//0gAbCdEf\\",\\"ok\\":true}"}')).toBe(
      '{"result":"{\\"refresh_token\\":\\"[secret:oauth]\\",\\"ok\\":true}"}',
    )
    expect(scrub('{"code":"4/0AfJohXn_abcd","note":"x"}')).toBe('{"code":"[secret:oauth]","note":"x"}')
  })

  it('replaces a PEM private key, whole, escaped newlines included, and a truncated one', () => {
    const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA7vbq\nabc+/=\n-----END RSA PRIVATE KEY-----'
    expect(scrub(`before\n${pem}\nafter`)).toBe('before\n[secret:private_key]\nafter')
    expect(scrub(JSON.stringify({ key: pem }))).toBe('{"key":"[secret:private_key]"}')
    expect(scrub('-----BEGIN PRIVATE KEY-----\\nMIIEvQIBADANBgkq\\nAbC')).toBe('[secret:private_key]')
  })

  it('replaces an exact known value, raw or percent-encoded, wherever it appears', () => {
    const known = ['hunter2-hunter2/ab+c']
    expect(scrub('login hunter2-hunter2/ab+c ok hunter2-hunter2/ab+c', known)).toBe('login [secret:known] ok [secret:known]')
    expect(scrub('?pw=hunter2-hunter2%2Fab%2Bc', known)).toBe('?pw=[secret:known]')
  })

  it('takes the longest known value first and ignores values shorter than 8 characters', () => {
    expect(scrub('abcdefghij and abcdefgh', ['abcdefgh', 'abcdefghij'])).toBe('[secret:known] and [secret:known]')
    expect(scrub('a short secret1 stays', ['secret1', ''])).toBe('a short secret1 stays')
  })
})

describe('scrubSecrets: normal text is left alone', () => {
  it.each([
    'Hello, world. Your order #1042 shipped for $19.99 on 2026-12-08.',
    'ids r_01HXABCDEF and t_9f8e7d6c5b and chat c_123',
    'turn 3f2504e0-4f89-41d3-9a1f-0c95a8e7b2d1 started',
    'commit 4b825dc642cb6eb9a060e54bf8d69288fbee4904 (short 4b825dc)',
    'https://shop.example.com/products/blue-shirt?variant=123&page=2#reviews',
    'const code = 200; const state = open; if (code=== 200) {}',
    'GET /orders?code=200&state=open&limit=50',
    'The order state=pending. Then code=200!',
    'the task-force asked risk-adjusted questions about a desk-lamp-with-a-very-long-name',
    'Basic plan includes Bearer of bad news? Authorization: required',
    'This is a Bearer token explanation and a Basic information page',
    'file.name.ext and v1.2.3 and www.example.co.uk and a.b.c',
    'promo_code=SUMMER2026 zip-code=90210 barcode=1234567890123',
    'eyJ is how base64 of {" starts, not a token',
    'skip-this-step-because-it-is-fine and ask-me-anything-about-the-whole-system',
    'AKIA is a prefix and AIza too, sk- and ghp_ and xoxb- alone',
    '-----BEGIN CERTIFICATE-----\nMIIDdzCCAl+gAwIBAgIE\n-----END CERTIFICATE-----',
  ])('leaves %j unchanged', (text) => {
    expect(scrub(text)).toBe(text)
  })

  it('is the identity on the empty string and without secrets', () => {
    expect(scrub('')).toBe('')
    expect(scrub('plain', ['short'])).toBe('plain')
  })
})

describe('scrubDeep', () => {
  it('scrubs every string in arrays and objects, keeping keys and non-string values', () => {
    const input = {
      'ghp_keyname': 1,
      list: ['Authorization: Bearer abcDEF123456xyz', 7, null, true, ['sk-ant-api03-AbCdEf_123-xyz']],
      nested: { ok: 'fine', n: 3.5, undef: undefined },
    }
    expect(scrubDeep(input, [])).toEqual({
      'ghp_keyname': 1,
      list: ['Authorization: [secret:bearer]', 7, null, true, ['[secret:anthropic]']],
      nested: { ok: 'fine', n: 3.5, undef: undefined },
    })
  })

  it('uses the known values on every string', () => {
    expect(scrubDeep({ a: ['my-store-password'] }, ['my-store-password'])).toEqual({ a: ['[secret:known]'] })
  })

  it('does not modify its input', () => {
    const input = { a: ['sk-ant-api03-AbCdEf_123-xyz'] }
    scrubDeep(input, [])
    expect(input.a[0]).toBe('sk-ant-api03-AbCdEf_123-xyz')
  })

  it('returns non-container values as they are', () => {
    expect(scrubDeep(42, [])).toBe(42)
    expect(scrubDeep(null, [])).toBe(null)
    expect(scrubDeep(undefined, [])).toBe(undefined)
    const date = new Date(0)
    expect(scrubDeep(date, [])).toBe(date)
  })

  it('handles a cycle without throwing', () => {
    const a: Record<string, unknown> = { token: 'ghp_abcdefghijklmnopqrstuvwxyz0123456789' }
    a.self = a
    const out = scrubDeep([a, a], []) as Record<string, unknown>[]
    // The same object twice is not a cycle; only an ancestor of itself is.
    expect(out[0]).toEqual({ token: '[secret:api_key]', self: '[circular]' })
    expect(out[1]).toEqual({ token: '[secret:api_key]', self: '[circular]' })
  })

  it('stops at a depth limit instead of overflowing the stack', () => {
    let deep: unknown = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789'
    for (let i = 0; i < 100_000; i++) deep = [deep]
    let out: unknown = scrubDeep(deep, [])
    let levels = 0
    while (Array.isArray(out)) {
      out = out[0]
      levels++
    }
    expect(out).toBe('[too deep]')
    expect(levels).toBeLessThan(100)
  })

  it('keeps a __proto__ key as data', () => {
    const input = JSON.parse('{"__proto__":{"polluted":"sk-ant-api03-AbCdEf_123-xyz"}}') as unknown
    const out = scrubDeep(input, []) as Record<string, unknown>
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype)
    expect(Object.keys(out)).toEqual(['__proto__'])
    expect(Object.getOwnPropertyDescriptor(out, '__proto__')?.value).toEqual({ polluted: '[secret:anthropic]' })
  })

  it('does not throw on a getter that throws', () => {
    const input = {
      get boom(): string {
        throw new Error('nope')
      },
    }
    expect(scrubDeep(input, [])).toBe('[unreadable]')
  })
})

import { describe, expect, it } from 'vitest'
import { scrubDeep, scrubSecrets } from './scrub.ts'

// Vendor-shaped values are joined at run time so the repo's own secret scanning doesn't take a fake key for a real one.
const k = (...parts: string[]): string => parts.join('')
const GHP = k('gh', 'p_abcdefghijklmnopqrstuvwxyz0123456789')
const PROJ = k('sk-', 'proj-', 'A'.repeat(28))
const YA29 = k('ya', '29.', 'A'.repeat(16))

// A key glued to a credential name: the key's run reads as one longer name that isn't taken (no credential, a cursor,
// or no header shape), so the name at its tail must still be read, as it was before the overrun search skipped runs.
it.each([
  ['pass', `${GHP}pass=Zq9wSecret12!`, [], 'Zq9wSecret12'],
  ['code_verifier', `${PROJ}-code_verifier=dBjftJeZ4CVP-mB92K27uhbUJU1p1r`, [], 'dBjftJeZ4CVP'],
  ['code', `https://example.com/oauth?x=${PROJ}_code=4/0AfJohXn1234567890&state=xyz1234567890abcd`, [], '0AfJohXn1234567890'],
  ['state', `https://example.com/cb?code=4/0AfJohXn1234567890&k=${GHP}state=xyz1234567890abcd`, [], 'xyz1234567890abcd'],
  ['a header after a dotted key', `${YA29}x-shopify-access-token: supersecretvalue`, [], 'supersecretvalue'],
  ['a header after a JWT', 'eyJaaaa.eyJbbbb.ccccx-api-key: supersecretvalue', [], 'supersecretvalue'],
  ['a header ending a key', `${GHP}access-token: supersecretvalue`, [], 'supersecretvalue'],
  ['a header with a letters-only value after a JWT', 'eyJaaaa.eyJbbbb.ccccQx_7fX-Api-Key: correcthorsebattery', [], 'correcthorsebattery'],
  ['a cursor name after a bearer token', 'Bearer abcdef1234567890/page_token=MySecretValue123', [], 'MySecretValue123'],
  ['a cursor name after a known value', 'mysecret/page_token=MySecretValue123', ['mysecret/page_token'], 'MySecretValue123'],
] as const)('a key glued to %s: its value still goes', (_name, text, known, value) => {
  expect(scrubSecrets(text, known)).not.toContain(value)
})

// Every value here is invented. Vendor shapes are joined at run time.
const A = 'Fake0'.repeat(12)
const HEX = '0f'.repeat(20)

describe('scrubSecrets: flags, short names, signed URLs and more vendors', () => {
  it.each<[shape: string, text: string, out: string]>([
    ['--password with a space', 'login --password fakePw123 now', 'login --password [secret:credential] now'],
    ['--token with a space', 'cli --token fake-token-1 up', 'cli --token [secret:credential] up'],
    ['--api-key with a quoted value', 'cli --api-key "fake key" up', 'cli --api-key "[secret:credential]" up'],
    ['mysql -p', 'mysql -h db.test -u root -pFakePw1 shop', 'mysql -h db.test -u root -p[secret:credential] shop'],
    ['tokens', 'tokens=fake123abc', 'tokens=[secret:credential]'],
    ['secrets', '{"secrets":"fake123abc"}', '{"secrets":"[secret:credential]"}'],
    ['api_keys', 'api_keys: fake123abc', 'api_keys: [secret:credential]'],
    ['bearer as a name', 'bearer=fake123abc', 'bearer=[secret:credential]'],
    ['auth', '?auth=fake123abc&x=1', '?auth=[secret:credential]&x=1'],
    ['pwd', 'Server=db;Pwd=fake123;', 'Server=db;Pwd=[secret:credential];'],
    ['jwt as a name', '{"jwt":"fake123abc"}', '{"jwt":"[secret:credential]"}'],
    ['signature', 'signature=fake0123456789abcdef', 'signature=[secret:credential]'],
    ['accessKey', '{"accessKey":"fakevalue1"}', '{"accessKey":"[secret:credential]"}'],
    ['access_key', 'access_key=fakevalue1', 'access_key=[secret:credential]'],
    ['an upper-case _KEY variable', 'STRIPE_KEY=fake0123456789abcdef', 'STRIPE_KEY=[secret:credential]'],
    ['sig in a signed URL', 'https://a.test/b?se=1&sig=fake0123456789%2Babc%3D', 'https://a.test/b?se=1&sig=[secret:credential]'],
    ['X-Amz-Signature', `https://s3.test/f?X-Amz-Signature=${HEX}&x=1`, 'https://s3.test/f?X-Amz-Signature=[secret:credential]&x=1'],
    ['AccountKey in a connection string', 'AccountName=a;AccountKey=ZmFrZQ0+/fake==;Suffix=b', 'AccountName=a;AccountKey=[secret:credential];Suffix=b'],
    ['SendGrid', `use ${k('S', 'G.', A.slice(0, 22), '.', A.slice(0, 43))} now`, 'use [secret:api_key] now'],
    ['Meta', `use ${k('EA', 'A', A)} now`, 'use [secret:api_key] now'],
    ['GitLab', `use ${k('glp', 'at-', A.slice(0, 20))} now`, 'use [secret:api_key] now'],
    ['npm', `use ${k('np', 'm_', A.slice(0, 36))} now`, 'use [secret:api_key] now'],
    ['Hugging Face', `use ${k('h', 'f_', A.slice(0, 34))} now`, 'use [secret:api_key] now'],
    ['Notion', `use ${k('nt', 'n_', A.slice(0, 46))} now`, 'use [secret:api_key] now'],
    ['WooCommerce consumer key', `use ${k('c', 'k_', HEX)} now`, 'use [secret:api_key] now'],
    ['WooCommerce consumer secret', `use ${k('c', 's_', HEX)} now`, 'use [secret:api_key] now'],
    ['Twilio pair', `use ${k('A', 'C', 'a1'.repeat(16), ':', 'b2'.repeat(16))} now`, 'use [secret:api_key] now'],
    ['Klaviyo outside a header', `use ${k('p', 'k_', HEX.slice(0, 34))} now`, 'use [secret:api_key] now'],
    ['a token as the URL user', `git clone https://${A.slice(0, 32)}@git.test/x`, 'git clone https://[secret:credential]@git.test/x'],
    ['a cookie string after `=`', 'cookie=a=fake1; c=fake2; d=3 end', 'cookie=[secret:cookie] end'],
    ['letters only after Authorization', 'Authorization: fakefakefakefakefake', 'Authorization: [secret:bearer]'],
    ['a Bearer token on the next line', 'Authorization: Bearer\nfake0123456789abcdef\nHost: x', 'Authorization: [secret:bearer]\nHost: x'],
    ['a JWT with no signature', 'x eyJmYWtlIjoxfQ.eyJmYWtlIjoyfQ y', 'x [secret:jwt] y'],
  ])('replaces %s, and a second scrub changes nothing', (_shape, text, out) => {
    expect(scrubSecrets(text, [])).toBe(out)
    expect(scrubSecrets(out, [])).toBe(out)
  })

  it.each([
    'PWD=/home/fake/project1',
    'tokens: 1500000 and max_tokens: 4096',
    'auth: required, signature: string',
    'CACHE_KEY=user:42 and sortKey=abc123def456ghij789',
    'use --password option, --token <token> or --page-token abc123def',
    'mysql -P 3306 and mkdir -pv out1',
    'pk_live_fake0123456789 is publishable',
    'https://git@git.test/x and ssh://fake0123456789abcdef0123@git.test',
    'Authorization: unauthenticated',
  ])('keeps %j', (text) => {
    expect(scrubSecrets(text, [])).toBe(text)
  })

  it('replaces a flag argument, a nested api key and a soft field in an object', () => {
    const input = {
      args: ['--token', 'fake', '--verbose', '--password', '--dry-run'],
      api: { key: 'fake', url: 'https://a.test' },
      auth: 'fake123abc',
      usage: { tokens: { input: 5 }, secrets: ['fake123abc'] },
      pairs: [['jwt', 'fake123abc'], { name: 'sig', value: 'fake0123456789abcdef' }],
    }
    const out = {
      args: ['--token', '[secret:credential]', '--verbose', '--password', '--dry-run'],
      api: { key: '[secret:credential]', url: 'https://a.test' },
      auth: '[secret:credential]',
      usage: { tokens: { input: 5 }, secrets: '[secret:credential]' },
      pairs: [['jwt', '[secret:credential]'], { name: 'sig', value: '[secret:credential]' }],
    }
    expect(scrubDeep(input, [])).toEqual(out)
    expect(scrubDeep(out, [])).toEqual(out)
  })

  it('replaces a known value in base64, base64url or with its slashes as `\\u002f`', () => {
    const value = 'fake/known?value>1'
    const encoded = btoa(value)
    for (const shown of [encoded, encoded.replace(/=+$/, ''), encoded.replaceAll('+', '-').replaceAll('/', '_'), 'fake\\u002fknown?value>1', 'fake\\u002Fknown?value>1']) {
      expect(scrubSecrets(`x ${shown} y`, [value]), shown).toBe('x [secret:known] y')
    }
  })
})

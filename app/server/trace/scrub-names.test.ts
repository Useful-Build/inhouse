import { expect, it } from 'vitest'
import { scrubSecrets } from './scrub.ts'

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

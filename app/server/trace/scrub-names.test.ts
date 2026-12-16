import { expect, it } from 'vitest'
import { endsInExactName } from './scrub-names.ts'
import { scrubSecrets } from './scrub.ts'

// Vendor-shaped values are joined at run time so the repo's own secret scanning doesn't take a fake key for a real one.
const k = (...parts: string[]): string => parts.join('')
const GHP = k('gh', 'p_abcdefghijklmnopqrstuvwxyz0123456789')
const PROJ = k('sk-', 'proj-', 'A'.repeat(28))

it('a name ends in one read only as itself when it is longer than that name, in any spelling', () => {
  expect(['Apass', 'x-code_verifier', 'ABC_code', 'zState', 'myCodeVerifier'].map(endsInExactName)).toEqual([true, true, true, true, true])
  expect(['pass', 'code_verifier', 'code', 'STATE', 'password', 'auth_token', 'passport', 'codes'].map(endsInExactName)).toEqual([false, false, false, false, false, false, false, false])
})

// A key glued to such a name: the key's run reads as one longer name, which is no credential, so the name at its tail
// must still be read.
it.each([
  ['pass', `${GHP}pass=Zq9wSecret12!`, 'Zq9wSecret12'],
  ['code_verifier', `${PROJ}-code_verifier=dBjftJeZ4CVP-mB92K27uhbUJU1p1r`, 'dBjftJeZ4CVP'],
  ['code', `https://example.com/oauth?x=${PROJ}_code=4/0AfJohXn1234567890&state=xyz1234567890abcd`, '0AfJohXn1234567890'],
  ['state', `https://example.com/cb?code=4/0AfJohXn1234567890&k=${GHP}state=xyz1234567890abcd`, 'xyz1234567890abcd'],
])('a key glued to `%s`: its value still goes', (_name, text, value) => {
  expect(scrubSecrets(text, [])).not.toContain(value)
})

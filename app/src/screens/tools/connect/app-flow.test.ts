// @vitest-environment jsdom
// The app kept in the tab across the sign-in. Ways it could break, written first:
//  - the secret is kept, or read back;
//  - a kept value of another shape (an extra key, a bad ID, an http return address, a scope with a space, too many
//    scopes) is trusted, or another connection's app is read for this one;
//  - a stored value that isn't JSON throws instead of reading as nothing.
import fc from 'fast-check'
import { afterEach, describe, expect, test } from 'vitest'
import { DETECT_SCOPES_MAX } from '../../../../shared/contract/connection-limits'
import { ScopeTokenSchema } from '../../../../shared/contract/connections'
import { forgetApp, readApp, rememberApp } from './app-flow'

const KEY = 'inhouse.connect-app'
const INFO = { redirectUri: 'https://brand.example.com/api/connect/callback', scopes: ['repo', 'read:org'] }

afterEach(() => sessionStorage.clear())

describe('the app kept across the sign-in', () => {
  test('its ID and step 1 are read back for its own connection only, and forgotten', () => {
    rememberApp('github', 'Iv23liQ8nR2x', INFO)
    expect(JSON.stringify({ ...sessionStorage })).not.toMatch(/secret/i)
    expect(readApp('github')).toEqual({ id: 'Iv23liQ8nR2x', info: INFO })
    expect(readApp('gitlab')).toBeNull()
    rememberApp('github', 'Iv23', null)
    expect(readApp('github')).toEqual({ id: 'Iv23', info: null })
    forgetApp()
    expect(readApp('github')).toBeNull()
  })

  test('a kept value of any other shape reads as nothing', () => {
    const ok = { slug: 'github', id: 'Iv23', info: INFO }
    const bad: unknown[] = [
      'not json', 'null', '[]', '"github"',
      { ...ok, secret: 'x' }, { ...ok, id: 'has space' }, { ...ok, id: '' }, { ...ok, id: 'x'.repeat(513) }, { ...ok, slug: 'Git' },
      { ...ok, info: { ...INFO, redirectUri: 'http://brand.example.com/cb' } }, { ...ok, info: { ...INFO, scopes: ['a b'] } },
      { ...ok, info: { ...INFO, scopes: Array.from({ length: DETECT_SCOPES_MAX + 1 }, (_, i) => `s${i}`) } }, { ...ok, info: { ...INFO, extra: 1 } }, { ...ok, info: 'x' },
    ]
    for (const v of bad) {
      sessionStorage.setItem(KEY, typeof v === 'string' ? v : JSON.stringify(v))
      expect(readApp('github'), JSON.stringify(v)).toBeNull()
    }
    sessionStorage.setItem(KEY, JSON.stringify(ok))
    expect(readApp('github')).toEqual({ id: 'Iv23', info: INFO })
  })

  test('a scope is kept exactly when the contract takes it', () => {
    fc.assert(fc.property(fc.string({ maxLength: 210 }), scope => {
      sessionStorage.setItem(KEY, JSON.stringify({ slug: 'github', id: 'Iv23', info: { redirectUri: null, scopes: [scope] } }))
      expect(readApp('github') !== null).toBe(ScopeTokenSchema.safeParse(scope).success)
    }))
  })
})

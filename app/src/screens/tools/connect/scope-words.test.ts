// The scopes a sign-in will ask for, in words (scope-words.ts). Ways it could break, written first:
//  - a known scope reads as its raw name, or an unknown one is given words it doesn't have;
//  - a table is used at another login server, whose scope of the same name may mean something else;
//  - a scope is lost from the full list, or two that read the same show twice;
//  - the summary counts differently from See all, or says "and 0 more".
import { fc, test } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import { runs } from '../../../../shared/testing/prop-runs'
import { ScopeTokenSchema } from '../../../../shared/contract/connections'
import { scopeLines, scopeSummary } from './scope-words'

const GITHUB_SCOPES = ['repo', 'workflow', 'read:org', 'project', 'gist', 'notifications', 'read:discussion', 'read:packages', 'read:user', 'user:email']

describe('scope words', () => {
  test("GitHub's scopes in plain words, the strongest one in the summary, and the rest counted", () => {
    expect(scopeLines('github.com', GITHUB_SCOPES).map(l => l.text)).toEqual([
      'Private repositories', 'Actions workflows', 'Organizations and teams', 'Projects', 'Gists', 'Notifications', 'Discussions', 'Packages', 'Your profile', 'Your email addresses',
    ])
    expect(scopeSummary('github.com', GITHUB_SCOPES)).toEqual({ lead: 'Signing in lets Inhouse ', strong: 'read and change your repositories, private ones too', tail: ', and 9 more.', count: 10 })
    expect(scopeSummary('github.com', ['delete_repo', 'repo'])?.strong).toBe('delete your repositories')
    expect(scopeSummary('github.com', ['read:user'])).toEqual({ lead: 'Signing in lets Inhouse ', strong: 'read your profile', tail: '.', count: 1 })
  })

  test('two scopes that read the same show once', () => {
    expect(scopeLines('github.com', ['read:org', 'write:org', 'read:discussion', 'write:discussion']).map(l => l.text)).toEqual(['Organizations and teams', 'Discussions'])
    expect(scopeSummary('github.com', ['read:org', 'write:org'])?.tail).toBe('.')
  })

  test("another login server's scopes keep their own spelling, even one GitHub has a word for, and the summary is a neutral count", () => {
    expect(scopeLines('login.forgeline.example', ['repo', 'tickets.read'])).toEqual([{ text: 'repo', raw: true }, { text: 'tickets.read', raw: true }])
    expect(scopeSummary('login.forgeline.example', ['repo', 'tickets.read'])).toEqual({ lead: 'Signing in asks for 2 permissions.', strong: null, tail: '', count: 2 })
    expect(scopeSummary(null, ['x'])?.lead).toBe('Signing in asks for 1 permission.')
    // OAuth's own scope reads the same everywhere.
    expect(scopeLines('login.forgeline.example', ['offline_access'])).toEqual([{ text: 'Staying signed in', raw: false }])
  })

  test('nothing asked: no summary', () => {
    expect(scopeSummary('github.com', [])).toBeNull()
    expect(scopeLines('github.com', [])).toEqual([])
  })

  test("a hostile or odd scope is never given words: it's kept as the server spelled it, once", () => {
    for (const s of ['<img src=x onerror=1>', '__proto__', 'constructor', 'toString', 'REPO', 'repo ', 'javascript:alert(1)']) {
      expect(scopeLines('github.com', [s]), s).toEqual([{ text: s, raw: true }])
    }
  })

  test.prop([fc.constantFrom('github.com', 'login.forgeline.example', null), fc.array(fc.oneof(fc.constantFrom(...GITHUB_SCOPES, 'offline_access', 'write:org'), fc.stringMatching(/^[\x21\x23-\x5b\x5d-\x7e]{1,20}$/)), { maxLength: 40 })], { numRuns: runs('default') })(
    'every scope is in the list, as words or as itself; the summary counts the list',
    (h, scopes) => {
      const lines = scopeLines(h, scopes)
      for (const s of scopes) expect(ScopeTokenSchema.safeParse(s).success).toBe(true)
      for (const l of lines) if (l.raw) expect(scopes).toContain(l.text)
      expect(lines.length).toBeLessThanOrEqual(new Set(scopes).size)
      const sum = scopeSummary(h, scopes)
      if (scopes.length === 0) expect(sum).toBeNull()
      else expect(sum?.count).toBe(lines.length)
    },
  )
})

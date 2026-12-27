// Route 160's answer: the two optional fields a needs-app answer carries (the return address and the scopes). Ways it
// could break, written first:
//  - an older hub's answer (neither field) is refused, so the screen can't connect anything;
//  - a scope that isn't a scope token (a space, a quote, markup with a space, too long), or more than 40, gets through;
//  - a return address that isn't an exact https address gets through.
import { describe, expect, test } from 'vitest'
import { DetectAnswerSchema, DETECT_SCOPES_MAX } from './connections.ts'

const base = {
  outcome: 'signin_needs_app', reason: null, era: null, connector: null,
  destinations: { mcp: 'https://api.githubcopilot.com/mcp/', metadata: [], issuer: 'https://github.com/login/oauth', authorize: 'https://github.com/login/oauth/authorize', token: 'https://github.com/login/oauth/access_token', registration: null, revoke: null },
}

describe('the detect answer, for the team\'s own app', () => {
  test('both fields are optional: an older hub\'s answer still reads', () => {
    expect(DetectAnswerSchema.safeParse(base).success).toBe(true)
    const full = DetectAnswerSchema.parse({ ...base, redirectUri: 'https://brand.example.com/api/connect/callback', scopes: ['repo', 'read:org', '<b>x</b>'] })
    expect(full).toMatchObject({ redirectUri: 'https://brand.example.com/api/connect/callback', scopes: ['repo', 'read:org', '<b>x</b>'] })
  })

  test('only scope tokens, at most 40', () => {
    const ok = (scopes: unknown) => DetectAnswerSchema.safeParse({ ...base, scopes }).success
    expect(ok(Array.from({ length: DETECT_SCOPES_MAX }, (_, i) => `s${i}`))).toBe(true)
    expect(ok(Array.from({ length: DETECT_SCOPES_MAX + 1 }, (_, i) => `s${i}`))).toBe(false)
    for (const bad of ['a b', 'say"hi', 'back\\slash', '', 'x'.repeat(201), 'tab\tx', 'é']) expect(ok([bad]), JSON.stringify(bad)).toBe(false)
    expect(ok(['x'.repeat(200)])).toBe(true)
  })

  test('the return address is an exact https address', () => {
    const ok = (redirectUri: unknown) => DetectAnswerSchema.safeParse({ ...base, redirectUri }).success
    expect(ok('https://brand.example.com/api/connect/callback')).toBe(true)
    for (const bad of ['http://brand.example.com/api/connect/callback', 'https://brand.example.com/api/connect/callback?x=1', 'javascript:alert(1)', 'https://u@brand.example.com/cb', 1]) expect(ok(bad), String(bad)).toBe(false)
  })

  test('only a resource-metadata address may carry a query', () => {
    const ok = (destinations: Record<string, unknown>) => DetectAnswerSchema.safeParse({ ...base, destinations: { ...base.destinations, ...destinations } }).success
    expect(ok({ metadata: ['https://res.example.com/.well-known/oauth-protected-resource/mcp?tenant=acme'] })).toBe(true)
    for (const key of ['issuer', 'authorize', 'token', 'registration', 'revoke']) expect(ok({ [key]: 'https://login.example.com/endpoint?x=1' }), key).toBe(false)
  })
})

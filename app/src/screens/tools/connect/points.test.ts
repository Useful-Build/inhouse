// The connect dialog says a catalog connector whose line reads "Reads only." can't change anything, before anyone signs in
// (`Points`). Ways it could break: its sign-in starts asking for a scope that writes, or one joins the catalog with that
// line and a sign-in that could change something.
import { expect, test } from 'vitest'
import { CATALOG } from '../../../../shared/catalog'

/** A manifest's fields read here. The rest of its type is the hub's own, which the app's type check leaves out. */
type Reviewed = { endpoint: string; tools: Record<string, string>; scopes?: readonly string[] }
const files = import.meta.glob<Record<string, unknown>>(
  ['../../../../hub/connectors/mcp/manifests/*.ts', '!**/*.test.ts', '!**/index.ts', '!**/types.ts', '!**/fixtures.ts'], { eager: true })
const isReviewed = (v: unknown): v is Reviewed => typeof v === 'object' && v !== null && 'endpoint' in v && 'tools' in v
const MANIFESTS = Object.values(files).flatMap(f => Object.values(f)).filter(isReviewed)
/** The scopes that only say who signed in, or keep the sign-in. */
const IDENTITY = ['openid', 'profile', 'email', 'offline_access']

test('a connector said to change nothing has a sign-in that only asks to read', () => {
  const readers = CATALOG.filter(e => /Reads only/.test(e.line))
  expect(readers.map(e => e.key).sort()).toEqual(['triplewhale', 'xero'])
  for (const e of readers) {
    const scopes = MANIFESTS.find(x => x.endpoint === e.endpoint)?.scopes?.filter(s => !IDENTITY.includes(s)) ?? []
    expect(scopes.length, e.key).toBeGreaterThan(0)
    expect(scopes.filter(s => !/[.:]read$/.test(s)), e.key).toEqual([])
  }
})

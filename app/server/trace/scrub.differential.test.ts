// Secrets glued together, with no space between them, where the scrubber's reading is most fragile.
import { expect, it } from 'vitest'
import { scrubSecrets } from './scrub.ts'

// Vendor-shaped values are joined at run time so the repo's own secret scanning doesn't take a fake key for a real one.
const k = (...parts: string[]): string => parts.join('')
const AKIA = k('AK', 'IA')
const EYJ = k('ey', 'J')

const scrub = (text: string): string => scrubSecrets(text, [])
const AKIA_KEY = k(AKIA, 'IOSFODNN7EXAMPLE')
const JWT = k(EYJ, 'hbGciOiJSUzI1NiJ9.', EYJ, 'zdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlLWJ5dGVz')

it('finds every one of a run of glued secrets, so scrubbing twice changes nothing', () => {
  const aiza = (c: string) => k('AI', 'za', c.repeat(35))
  const glued = ['A', 'B', 'C', 'D', 'E', 'F'].map(aiza).join('')
  const once = scrub(glued)
  expect(once).toBe('[secret:api_key]'.repeat(6))
  expect(scrub(once)).toBe(once)
  expect(scrub(`${AKIA_KEY}${JWT}`)).toBe('[secret:api_key][secret:jwt]')
  // What a match passes over before its hit is read by the first scrub: a key glued into a credential name (its value
  // quoted, bare or already a marker), and a `Basic` value a form body's `+` joined to a URL credential's scheme.
  const passedOver: [text: string, once: string][] = [
    ['shpat_xoxb-authorization:"Basic ', 'shpat_[secret:api_key]:"[secret:bearer]'],
    ['sk-xoxb-Authorization: Bearer aA-.A~_a', 'sk-[secret:api_key]: [secret:bearer]'],
    ['sk-xoxb-Authorization: [secret:bearer]', 'sk-[secret:api_key]: [secret:bearer]'],
    [`x-${k('gh', 'p_', 'A'.repeat(24))}-token: abc123x`, 'x-[secret:api_key]-token: [secret:credential]'],
    ['a=1&b=%5Cauthorization%3A%22Basic+connect+redis%3A%2F%2F%3Aa-%2B~a-~*%40db.example.com%2Fx+now', 'a=1&b=%5Cauthorization%3A%22[secret:bearer]%3A%2F%2F%3A[secret:credential]%40db.example.com%2Fx+now'],
    // The name a JWT ran into is read as after a clean edge: its quoted value goes whole.
    ['a=1&b=eyJ--00.A0_0.authorization%3A%22Basic+connect+redis%3A%2F%2F%3A%2B!0*%24*-.%40db.example.com%2Fx+now', 'a=1&b=[secret:jwt]%3A%22[secret:bearer]'],
    ['a=1&b=_authorization%3A%22Basic+connect+https%3A%2F%2Fu%3AA0..*0_-%40db.example.com%2Fx+now', 'a=1&b=_authorization%3A%22[secret:bearer]%3A%2F%2Fu%3A[secret:credential]%40db.example.com%2Fx+now'],
  ]
  for (const [text, expected] of passedOver) {
    const once2 = scrub(text)
    expect(once2, text).toBe(expected)
    expect(scrub(once2), text).toBe(once2)
  }
})

// The logo a connection wears by its exact address. Ways it could break: an origin or look-alike address wears a vendor's
// logo, a logo is named whose file isn't there (a broken image), or a catalog vendor with a file gets initials.
import { expect, test } from 'vitest'
import { ToolConnectionDetailSchema } from './contract/tools.ts'
import { CATALOG } from './catalog.ts'
import { LOGO_KEYS, knownLogoForEndpoint } from './known-logo.ts'

test('Slack and each catalog address wear their logo; an unknown, look-alike or missing address wears none', () => {
  expect(knownLogoForEndpoint('https://mcp.slack.com/mcp')).toBe('slack')
  expect(knownLogoForEndpoint('https://mcp.klaviyo.com/mcp')).toBe('klaviyo')
  for (const e of CATALOG) expect(knownLogoForEndpoint(e.endpoint), e.key).toBe(e.key)
  for (const a of ['https://mcp.larkdesk.example/mcp', 'https://mcp.slack.com/', 'https://mcp.slack.com/mcp/x', 'https://evil.example/https://mcp.slack.com/mcp', 'not a url', '', null, undefined]) {
    expect(knownLogoForEndpoint(a), String(a)).toBeNull()
  }
})

test('every logo it can name is a file in public/logos, and every catalog vendor has one', () => {
  const files = Object.keys(import.meta.glob('../public/logos/*.svg', { query: '?url' })).map(p => p.slice('../public/logos/'.length, -'.svg'.length)).sort()
  expect([...LOGO_KEYS].sort()).toEqual(files)
  for (const e of CATALOG) expect(LOGO_KEYS, e.key).toContain(e.key)
})

test('the contract names only keys it has a file for; a key from a newer server reads as no logo', () => {
  const base = { id: 'mcp:help', state: 'live', path: 'signin', trusted: false, changed: 0 }
  expect(ToolConnectionDetailSchema.parse({ ...base, logo: 'slack' }).logo).toBe('slack')
  expect(ToolConnectionDetailSchema.parse({ ...base, logo: 'newvendor' }).logo).toBeUndefined()
  expect(ToolConnectionDetailSchema.parse(base).logo).toBeUndefined()
})

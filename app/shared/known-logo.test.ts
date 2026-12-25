// The logo a connection wears by its exact address. Ways it could break: an origin or look-alike address wears a vendor's
// logo, a logo is named whose file isn't there (a broken image), or a catalog vendor with a file gets initials.
import { expect, test } from 'vitest'
import { ToolConnectionDetailSchema } from './contract/tools.ts'
import { CATALOG } from './catalog.ts'
import { LOGO_KEYS, knownLogoForEndpoint, logoSrc } from './known-logo.ts'

const name = (path: string) => path.slice('../public/logos/'.length)
const logoFiles = () => Object.keys(import.meta.glob('../public/logos/*', { query: '?url' })).map(name).filter(f => f !== 'SOURCES.md').sort()
const svgs = import.meta.glob<string>('../public/logos/*.svg', { query: '?raw', import: 'default', eager: true })
const pngs = import.meta.glob<string>('../public/logos/*.png', { query: '?inline', import: 'default', eager: true })

test('Slack and each catalog address wear their logo; an unknown, look-alike or missing address wears none', () => {
  expect(knownLogoForEndpoint('https://mcp.slack.com/mcp')).toBe('slack')
  expect(knownLogoForEndpoint('https://mcp.klaviyo.com/mcp')).toBe('klaviyo')
  expect(knownLogoForEndpoint('https://api.githubcopilot.com/mcp/')).toBe('github')
  expect(knownLogoForEndpoint('https://gmailmcp.googleapis.com/mcp/v1')).toBe('gmail')
  expect(knownLogoForEndpoint('https://drivemcp.googleapis.com/mcp/v1')).toBe('google-drive')
  expect(knownLogoForEndpoint('https://mcp.firecrawl.dev/v2/mcp')).toBe('firecrawl')
  expect(knownLogoForEndpoint('https://mcp.firecrawl.dev/v2/mcp-oauth')).toBe('firecrawl')
  for (const e of CATALOG) expect(knownLogoForEndpoint(e.endpoint), e.key).toBe(e.key)
  for (const a of ['https://mcp.larkdesk.example/mcp', 'https://mcp.slack.com/', 'https://api.githubcopilot.com/', 'https://api.githubcopilot.com/mcp/x', 'https://github.com/mcp/', 'https://mcp.slack.com/mcp/x', 'https://evil.example/https://mcp.slack.com/mcp', 'not a url', '', null, undefined]) {
    expect(knownLogoForEndpoint(a), String(a)).toBeNull()
  }
})

test('every logo it can name is a file in public/logos, and every catalog vendor has one', () => {
  expect(LOGO_KEYS.map(k => logoSrc(k).slice('/logos/'.length)).sort()).toEqual(logoFiles())
  for (const e of CATALOG) expect(LOGO_KEYS, e.key).toContain(e.key)
})

// A logo is vendor artwork drawn into every tools page, so it may carry nothing that runs, loads or tracks: no script or
// event handler, no link or remote url (an SVG <img> can't fetch, but the same file opened directly can), no embedded
// document, no metadata. A PNG carries pixel chunks only (no text, EXIF or other metadata).
test('every logo file is inert vendor artwork', () => {
  expect(logoFiles().filter(f => !/\.(svg|png)$/.test(f)), 'a logo is an SVG or a PNG').toEqual([])
  for (const [path, svg] of Object.entries(svgs)) {
    expect(svg.trimStart().startsWith('<svg'), name(path)).toBe(true)
    for (const bad of [/<script/i, /\son[a-z]+\s*=/i, /href\s*=/i, /<foreignObject/i, /<!--/, /<\?xml/, /<metadata/i, /@import/i, /url\((?!#)/i, /\/\/(?!www\.w3\.org\/)/]) {
      expect(svg, `${name(path)} carries ${bad}`).not.toMatch(bad)
    }
  }
  const PNG_CHUNKS = ['IHDR', 'PLTE', 'tRNS', 'bKGD', 'IDAT', 'IEND']
  for (const [path, dataUrl] of Object.entries(pngs)) {
    const bytes = Uint8Array.from(atob(dataUrl.slice(dataUrl.indexOf(',') + 1)), c => c.charCodeAt(0))
    const view = new DataView(bytes.buffer)
    expect([...bytes.subarray(0, 8)], name(path)).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    for (let i = 8; i < bytes.length; i += 12 + view.getUint32(i)) {
      expect(PNG_CHUNKS, `${name(path)} chunk`).toContain(String.fromCharCode(...bytes.subarray(i + 4, i + 8)))
    }
  }
})

test('the contract names only keys it has a file for; a key from a newer server reads as no logo', () => {
  const base = { id: 'mcp:help', state: 'live', path: 'signin', trusted: false, changed: 0 }
  expect(ToolConnectionDetailSchema.parse({ ...base, logo: 'slack' }).logo).toBe('slack')
  expect(ToolConnectionDetailSchema.parse({ ...base, logo: 'newvendor' }).logo).toBeUndefined()
  expect(ToolConnectionDetailSchema.parse(base).logo).toBeUndefined()
})

// Which vendor logo (a file in public/logos) a tool connected by address wears, by its exact MCP endpoint. Pure, so the
// hub's answer is read once on the server (the copy never stores an address) and the page only gets the key.
import { CATALOG } from './catalog.ts'

/** The logo files in `public/logos` a connection may wear (known-logo.test.ts keeps this equal to that folder's files). */
export const LOGO_KEYS = [
  'airtable', 'amazon', 'canva', 'customerio', 'github', 'google-analytics', 'gorgias', 'intercom', 'klaviyo', 'linear', 'loopreturns', 'mailchimp',
  'meta-ads', 'notion', 'paypal', 'quickbooks', 'shipbob', 'shipstation', 'shopify', 'slack', 'square', 'stripe', 'triplewhale', 'xero', 'zendesk',
] as const
export type LogoKey = typeof LOGO_KEYS[number]

/** Keys whose only official square icon is a raster, kept as a PNG at 3x the largest tile's glyph; every other logo is an SVG. */
const RASTER_LOGOS: readonly string[] = ['canva', 'mailchimp'] satisfies LogoKey[]

/** Path of a tool's logo in public/logos. */
export const logoSrc = (key: string) => `/logos/${key}.${RASTER_LOGOS.includes(key) ? 'png' : 'svg'}`

/** Known addresses that aren't catalog entries: Slack (a built connector) and GitHub's own server (connected by address). */
const KNOWN_ENDPOINTS: Readonly<Record<string, LogoKey>> = { 'https://mcp.slack.com/mcp': 'slack', 'https://api.githubcopilot.com/mcp/': 'github' }

/**
 * The logo key for this MCP endpoint, or null (an unknown custom address: the page shows initials). Exact match on the
 * normalized address, never an origin or prefix, and only when the logo file exists, so no broken image is drawn.
 */
export function knownLogoForEndpoint(endpoint: string | null | undefined): LogoKey | null {
  if (endpoint === null || endpoint === undefined) return null
  let href: string
  try { href = new URL(endpoint).href } catch { return null }
  const key = Object.hasOwn(KNOWN_ENDPOINTS, href) ? KNOWN_ENDPOINTS[href] : CATALOG.find(e => e.endpoint === href)?.key
  return key !== undefined && (LOGO_KEYS as readonly string[]).includes(key) ? key as LogoKey : null
}

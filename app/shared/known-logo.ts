// Which vendor logo (a file in public/logos) a tool connected by address wears, by its exact MCP endpoint. Pure, so the
// hub's answer is read once on the server (the copy never stores an address) and the page only gets the key.
import { CATALOG } from './catalog.ts'

/** The logo files in `public/logos` a connection may wear (known-logo.test.ts keeps this equal to that folder's files). */
export const LOGO_KEYS = [
  'airtable', 'amazon', 'canva', 'customerio', 'google-analytics', 'gorgias', 'intercom', 'klaviyo', 'linear', 'mailchimp', 'meta-ads',
  'notion', 'paypal', 'quickbooks', 'shipbob', 'shipstation', 'shopify', 'slack', 'square', 'stripe', 'xero', 'zendesk',
] as const
export type LogoKey = typeof LOGO_KEYS[number]

/** Keys whose only official square icon is a raster, kept as a PNG at 3x the largest tile's glyph; every other logo is an SVG. */
const RASTER_LOGOS: readonly string[] = ['canva', 'mailchimp'] satisfies LogoKey[]

/** Path of a tool's logo in public/logos. */
export const logoSrc = (key: string) => `/logos/${key}.${RASTER_LOGOS.includes(key) ? 'png' : 'svg'}`

/** Slack is a built connector, not a catalog entry, but its address is a known one. */
const SLACK_ENDPOINT = 'https://mcp.slack.com/mcp'

/**
 * The logo key for this MCP endpoint, or null (an unknown custom address: the page shows initials). Exact match on the
 * normalized address, never an origin or prefix, and only when the logo file exists, so no broken image is drawn.
 */
export function knownLogoForEndpoint(endpoint: string | null | undefined): LogoKey | null {
  if (endpoint === null || endpoint === undefined) return null
  let href: string
  try { href = new URL(endpoint).href } catch { return null }
  const key = href === SLACK_ENDPOINT ? 'slack' : CATALOG.find(e => e.endpoint === href)?.key
  return key !== undefined && (LOGO_KEYS as readonly string[]).includes(key) ? key as LogoKey : null
}

// The logo files a connection may wear and their paths, with no imports, so Today's first load can read them without
// pulling in the catalog that known-logo.ts matches endpoints against.

/** The logo files in `public/logos` a connection may wear (known-logo.test.ts keeps this equal to that folder's files). */
export const LOGO_KEYS = [
  'airtable', 'amazon', 'canva', 'customerio', 'firecrawl', 'github', 'gmail', 'google-analytics', 'google-drive', 'gorgias', 'higgsfield', 'intercom', 'klaviyo', 'linear',
  'loopreturns', 'mailchimp', 'meta-ads', 'notion', 'paypal', 'quickbooks', 'shipbob', 'shipstation', 'shopify', 'slack', 'square', 'stripe', 'triplewhale', 'xero', 'zendesk',
] as const
export type LogoKey = typeof LOGO_KEYS[number]

/**
 * The tools the store check may read, by the vendor key a connection's verified address earns (shared/known-logo.ts):
 * kept here with no imports so Today's first load and the hub can both read it without loading the full kinds table.
 */
export const CHECK_TOOLS = ['shopify', 'stripe', 'klaviyo', 'gorgias', 'shipbob', 'loopreturns', 'triplewhale', 'slack'] as const satisfies readonly LogoKey[]
export type CheckTool = (typeof CHECK_TOOLS)[number]

/** Keys whose only official square icon is a raster, kept as a PNG at 3x the largest tile's glyph; every other logo is an SVG. */
const RASTER_LOGOS: readonly string[] = ['canva', 'mailchimp'] satisfies LogoKey[]

/** Path of a tool's logo in public/logos. */
export const logoSrc = (key: string) => `/logos/${key}.${RASTER_LOGOS.includes(key) ? 'png' : 'svg'}`

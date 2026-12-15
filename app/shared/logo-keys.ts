// The logo files a connection may wear and their paths, with no imports, so Today's first load can read them without
// pulling in the catalog that known-logo.ts matches endpoints against.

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

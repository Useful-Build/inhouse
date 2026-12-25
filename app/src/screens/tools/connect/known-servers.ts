// The known servers' settings: matched by the exact endpoint, never the origin. Detect carries no settings, so
// the screen passes them to prepare itself. This mirrors the hub's `MANIFESTS` (hub/connectors/mcp/manifests/index.ts): the build-support test
// connect-known-servers.test.ts keeps the two equal. No imports, so the test reads it as it is.

/** A known server's settings, matched by its exact endpoint. Mirrors the hub's `MANIFESTS`: known-servers.test.ts keeps them equal. */
export interface KnownServer { endpoint: string; settings: Readonly<Record<string, string>> }
export const KNOWN_SERVERS: readonly KnownServer[] = [
  { endpoint: 'https://mcp.slack.com/mcp', settings: {} },
  { endpoint: 'https://mcp.klaviyo.com/mcp', settings: {} },
  { endpoint: 'https://mcp.notion.com/mcp', settings: {} },
  { endpoint: 'https://mcp.linear.app/mcp', settings: {} },
  { endpoint: 'https://mcp.airtable.com/mcp', settings: {} },
  { endpoint: 'https://mcp.xero.com/mcp', settings: {} },
  { endpoint: 'https://mcp.canva.com/mcp', settings: {} },
  { endpoint: 'https://mcp.mailchimp.com/mcp', settings: {} },
  { endpoint: 'https://mcp.gorgias.com/mcp', settings: {} },
  { endpoint: 'https://mcp.stripe.com/', settings: {} },
  { endpoint: 'https://mcp.paypal.com/mcp', settings: {} },
  { endpoint: 'https://mcp.intercom.com/mcp', settings: {} },
  { endpoint: 'https://mcp.customer.io/mcp', settings: {} },
  { endpoint: 'https://mcp.squareup.com/mcp', settings: {} },
  { endpoint: 'https://api.shipbob.com/developer-api/mcp', settings: {} },
  { endpoint: 'https://api.loopreturns.com/mcp', settings: {} },
  { endpoint: 'https://mcp.triplewhale.com/v1/mcp', settings: {} },
  { endpoint: 'https://mcp.higgsfield.ai/mcp', settings: {} },
]
/** The settings prepare carries for this endpoint: the manifest's, or none (detect doesn't carry them). */
export function settingsFor(endpoint: string, known: readonly KnownServer[] = KNOWN_SERVERS): Record<string, string> {
  let href: string
  try { href = new URL(endpoint).href } catch { return {} }
  return { ...(known.find(k => k.endpoint === href)?.settings ?? {}) }
}

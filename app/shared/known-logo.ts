// Which vendor logo (a file in public/logos) a tool connected by address wears, by its exact MCP endpoint. Pure, so the
// hub's answer is read once on the server (the copy never stores an address) and the page only gets the key.
import { CATALOG } from './catalog.ts'
import { LOGO_KEYS, type LogoKey } from './logo-keys.ts'

export { LOGO_KEYS, logoSrc, type LogoKey } from './logo-keys.ts'

/**
 * Known addresses that aren't catalog entries: Slack (a built connector), GitHub's own server, Google Workspace's Gmail
 * and Drive servers, and Firecrawl's hosted server, connected by address.
 */
const KNOWN_ENDPOINTS: Readonly<Record<string, LogoKey>> = {
  'https://mcp.slack.com/mcp': 'slack', 'https://api.githubcopilot.com/mcp/': 'github',
  'https://gmailmcp.googleapis.com/mcp/v1': 'gmail', 'https://drivemcp.googleapis.com/mcp/v1': 'google-drive',
  'https://mcp.firecrawl.dev/v2/mcp': 'firecrawl', 'https://mcp.firecrawl.dev/v2/mcp-oauth': 'firecrawl',
}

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

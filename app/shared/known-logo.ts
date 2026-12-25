// Which vendor logo (a file in public/logos) and product name a tool connected by address gets, by its exact MCP
// endpoint. Pure, so the hub's answer is read once on the server (the copy never stores an address) and the page only
// gets the key.
import { CATALOG } from './catalog.ts'
import { LOGO_KEYS, type LogoKey } from './logo-keys.ts'

export { LOGO_KEYS, logoSrc, type LogoKey } from './logo-keys.ts'

/**
 * Known addresses that aren't catalog entries: Slack (a built connector), GitHub's own server, Google Workspace's servers
 * (the addresses on its "Configure the MCP servers" page) and Firecrawl's hosted server, connected by address. `name` is
 * the product's, as the connect dialog first names the tool; Slack's says "workspace" so its slug isn't the reserved
 * `slack`. No `key`: we ship no logo for it.
 */
export const KNOWN_ENDPOINTS: Readonly<Record<string, { key?: LogoKey; name: string }>> = {
  'https://mcp.slack.com/mcp': { key: 'slack', name: 'Slack workspace' },
  'https://api.githubcopilot.com/mcp/': { key: 'github', name: 'GitHub' },
  'https://gmailmcp.googleapis.com/mcp/v1': { key: 'gmail', name: 'Gmail' },
  'https://drivemcp.googleapis.com/mcp/v1': { key: 'google-drive', name: 'Google Drive' },
  'https://calendarmcp.googleapis.com/mcp/v1': { name: 'Google Calendar' },
  'https://docsmcp.googleapis.com/mcp/v1': { name: 'Google Docs' },
  'https://sheetsmcp.googleapis.com/mcp/v1': { name: 'Google Sheets' },
  'https://slidesmcp.googleapis.com/mcp/v1': { name: 'Google Slides' },
  'https://chatmcp.googleapis.com/mcp/v1': { name: 'Google Chat' },
  'https://tasksmcp.googleapis.com/mcp/v1': { name: 'Google Tasks' },
  'https://people.googleapis.com/mcp/v1': { name: 'Google Contacts' },
  'https://classroommcp.googleapis.com/mcp/v1': { name: 'Google Classroom' },
  'https://workspacemcp.googleapis.com/mcp/v1': { name: 'Google Workspace' },
  'https://mcp.firecrawl.dev/v2/mcp': { key: 'firecrawl', name: 'Firecrawl' },
  'https://mcp.firecrawl.dev/v2/mcp-oauth': { key: 'firecrawl', name: 'Firecrawl' },
}

/** An address in its normal form (`URL.href`), or null when it isn't one. */
function hrefOf(endpoint: string): string | null {
  try { return new URL(endpoint).href } catch { return null }
}

/** The product's name for one of the known addresses above, or null. Exact match, as the logo's. */
export function knownNameForEndpoint(endpoint: string): string | null {
  const href = hrefOf(endpoint)
  return href !== null && Object.hasOwn(KNOWN_ENDPOINTS, href) ? KNOWN_ENDPOINTS[href]!.name : null
}

/**
 * The logo key for this MCP endpoint, or null (an unknown custom address: the page shows initials). Exact match on the
 * normalized address, never an origin or prefix, and only when the logo file exists, so no broken image is drawn.
 */
export function knownLogoForEndpoint(endpoint: string | null | undefined): LogoKey | null {
  if (endpoint === null || endpoint === undefined) return null
  const href = hrefOf(endpoint)
  if (href === null) return null
  const key = Object.hasOwn(KNOWN_ENDPOINTS, href) ? KNOWN_ENDPOINTS[href]!.key : CATALOG.find(e => e.endpoint === href)?.key
  return key !== undefined && (LOGO_KEYS as readonly string[]).includes(key) ? key as LogoKey : null
}

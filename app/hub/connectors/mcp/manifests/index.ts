// The known-server manifests (Stage 1 M4-R1, N39): one line per server, matched by its exact endpoint. Read by detect
// and the check (connections/detect.ts, check.ts) and by prepare to pre-fill a binding's settings; the record's settings
// are the truth after that (connections/record.ts). A setting's effect on the wire is connections/settings.ts's.
import type { McpManifest } from './types'

export const MANIFESTS: readonly McpManifest[] = [
  // M4-D's fixture: a server with its own code mode (app/test/upstreams/mcp/modern.ts `/codemode/mcp`) lists one `execute`
  // tool unless it is asked for plain tools with `?mode=tools`. The invented fixture host lives in every bundle as a
  // string only (a test bundle's fixtures answer it; nothing else does); a second endpoint on that origin, such as
  // `/codemode-other/mcp`, has no entry and is asked for nothing (N39: matched by the exact endpoint).
  { endpoint: 'https://modern.mcp-fixtures.example.com/codemode/mcp', settings: { plain_tools: 'mode=tools' } },
]

/** The manifest for exactly this endpoint, or null. Never an origin, prefix or normalised-away match. */
export function manifestFor(endpoint: string, manifests: readonly McpManifest[] = MANIFESTS): McpManifest | null {
  let href: string
  try {
    href = new URL(endpoint).href
  } catch {
    return null
  }
  return manifests.find(m => m.endpoint === href) ?? null
}

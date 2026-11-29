// The known-server manifests (Stage 1 M4-R1, N39): one line per server, matched by its exact endpoint. Read by detect
// and the check (connections/detect.ts, check.ts) and by prepare to pre-fill a binding's settings; the record's settings
// are the truth after that (connections/record.ts). A setting's effect on the wire is connections/settings.ts's.
import type { McpManifest } from './types'

/** The reviewed servers in a deployable build: none yet. */
export const MANIFESTS: readonly McpManifest[] = []

/**
 * The manifests this build knows. The hub's TEST bundle adds the fixtures' (hub/testing/manifests.ts: a server with its
 * own code mode on an invented host); the deployable bundle drops that branch, so no host is named here (the ledger's
 * "fixture hosts exist in test bundles only").
 */
export async function loadManifests(): Promise<readonly McpManifest[]> {
  if (__INHOUSE_HUB_TEST__) {
    const { FIXTURE_MANIFESTS } = await import('../../../testing/manifests')
    return [...MANIFESTS, ...FIXTURE_MANIFESTS]
  }
  return MANIFESTS
}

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

// The media a connected tool's read names by address. Image and video tools answer with links to the files they made
// (presigned storage addresses that stop working within hours), so the answer alone would leave the person with
// nothing to see. For a reviewed server (its manifest's `mediaHosts` and `mediaFields`), a read's answer is walked for
// whole-value addresses (shared/protocol/url-leaves.ts); the ones under a key the review names as a full file, on a
// host it lists, go to the product beside the answer, and the product fetches and saves each to the chat
// (server/egress/media.ts). Nothing is fetched here: the hub has no store, and these hosts never see a token.
// Plain logic, no Workers import, so the Node project tests it.
import { urlLeaves, type LeafSource } from '../../shared/protocol/url-leaves'
import type { McpManifest } from '../connectors/mcp/manifests/types'
import type { ConnectionMedia } from '../registry/registry'

/** The most addresses one answer hands on. A poll repeats every file a run has made so far; the product saves the new ones. */
export const MEDIA_MAX_URLS = 32
/** The longest address handed on (a presigned one carries a signature and a session token: a few thousand characters). */
export const MEDIA_MAX_URL_CHARS = 4096

/** A file's identity whatever its signature: the address without its query. A poll signs the same file anew each time. */
export const mediaFileKey = (url: URL): string => `${url.origin}${url.pathname}`

/**
 * The full files `tool`'s answer names, for the product to save: null when the server isn't reviewed for media, the
 * review doesn't name this tool, or the answer names none. Each address is https on a listed host exactly, with no
 * user, password or port; a file named twice (two keys, or a new signature) goes once.
 */
export function mediaOf(manifest: McpManifest | null, tool: string, answer: LeafSource): ConnectionMedia | null {
  const hosts = manifest?.mediaHosts ?? []
  const fields = (manifest?.mediaFields !== undefined && Object.hasOwn(manifest.mediaFields, tool) ? manifest.mediaFields[tool] : undefined) ?? []
  if (hosts.length === 0 || fields.length === 0) return null
  const urls: string[] = []
  const seen = new Set<string>()
  for (const leaf of urlLeaves(answer)) {
    if (urls.length >= MEDIA_MAX_URLS) break
    if (leaf.key === null || !fields.includes(leaf.key) || leaf.raw.length > MEDIA_MAX_URL_CHARS) continue
    const { url } = leaf
    if (!hosts.includes(url.hostname) || url.username !== '' || url.password !== '' || url.port !== '') continue
    const file = mediaFileKey(url)
    if (seen.has(file)) continue
    seen.add(file)
    urls.push(leaf.raw)
  }
  return urls.length === 0 ? null : { hosts: [...hosts], urls }
}

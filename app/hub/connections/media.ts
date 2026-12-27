// The media a connected tool's answer, a read's or an approved write's, names by address. Image and video tools answer with links to the files they made
// (presigned storage addresses that stop working within hours), so the answer alone would leave the person with
// nothing to see. For a reviewed server (its manifest's `mediaHosts` and `mediaFields`), the answer's whole-value
// addresses (connectors/mcp/result-urls.ts, the ones tool links are read from too) are kept when they sat on a path
// the review names as a full file, on a host it lists. They go to the product beside the answer, and the product fetches
// and saves each to the chat (server/egress/media.ts). Nothing is fetched here: the hub has no store, and these hosts
// never see a token. Plain logic, no Workers import, so the Node project tests it.
import type { McpManifest } from '../connectors/mcp/manifests/types'
import type { ResultUrl, UrlKey } from '../connectors/mcp/result-urls'
import type { ConnectionMedia } from '../registry/registry'
import { MEDIA_MAX_URL_CHARS, MEDIA_MAX_URLS } from '../index/schemas'

export { MEDIA_MAX_URL_CHARS, MEDIA_MAX_URLS }

const reviewedFields = (manifest: McpManifest | null, tool: string): readonly string[] | undefined =>
  manifest?.mediaFields !== undefined && Object.hasOwn(manifest.mediaFields, tool) ? manifest.mediaFields[tool] : undefined

/**
 * Whether the pictures `tool`'s answer carries itself are kept: only a tool the server's review names for media. No
 * host is asked of bytes already received, and `mediaDone` can't apply, as an inline part has no job to read a status on.
 */
export const takesInlinePictures = (manifest: McpManifest | null, tool: string): boolean => reviewedFields(manifest, tool) !== undefined

/**
 * The full files among `urls`, the addresses `tool`'s answer gave: null when the server isn't reviewed for media, the
 * review doesn't name this tool, or the answer names none. Each sat on a reviewed path (its last keys), in a finished
 * item when the review names a finished `status` for this tool (`mediaDone`), and is https on a listed host exactly,
 * with no user, password or port, as the URL parser writes it. A file is its address without the query (a poll signs
 * the same file anew each time), so one named twice goes once.
 */
export function mediaOf(manifest: McpManifest | null, tool: string, urls: readonly ResultUrl[]): ConnectionMedia | null {
  const hosts = manifest?.mediaHosts ?? []
  const fields = reviewedFields(manifest, tool) ?? []
  const done = manifest?.mediaDone !== undefined && Object.hasOwn(manifest.mediaDone, tool) ? manifest.mediaDone[tool] : undefined
  // A path counts when it ends with a reviewed one's keys; the item holding the first of them must be finished, when asked.
  const counts = (path: readonly UrlKey[]) => fields.some(f => {
    const keys = f.split('.')
    const tail = path.slice(-keys.length)
    return tail.length === keys.length && tail.every((k, i) => k.key === keys[i]) && (done === undefined || tail[0]!.status === done)
  })
  const files = new Map<string, string>()
  for (const u of urls) {
    if (!u.paths.some(counts) || !URL.canParse(u.url)) continue
    const url = new URL(u.url)
    if (url.protocol !== 'https:' || !hosts.includes(url.hostname) || url.username !== '' || url.password !== '' || url.port !== '' || url.href.length > MEDIA_MAX_URL_CHARS) continue
    const file = `${url.origin}${url.pathname}`
    if (!files.has(file)) files.set(file, url.href)
  }
  if (files.size === 0) return null
  const cut = files.size - MEDIA_MAX_URLS
  return { hosts: [...hosts], urls: [...files.values()].slice(0, MEDIA_MAX_URLS), ...(cut > 0 ? { cut } : {}) }
}

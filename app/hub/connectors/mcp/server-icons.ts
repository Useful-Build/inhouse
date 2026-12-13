// The icons a server names for itself in its handshake (MCP 2025-11-25 `Implementation.icons`: `{ src, mimeType?, sizes? }`),
// read as addresses only. Nothing here fetches: connections/icon-fetch.ts does, under its own rules, and decides the type
// from the bytes, never from what the server says here. The server's word only orders the candidates.

/** How many of a server's declared icons are kept: the fetch tries them in order, so a long list can't eat its deadline. */
export const MAX_DECLARED_ICONS = 3

/** The tile shows an icon at 64 px at most, drawn at up to 2x: a raster in this range is sharp and small. */
const IDEAL = { min: 64, max: 128 } as const

/** The largest edge a `sizes` entry names (`"48x48"`, `"any"` is unknown), or null. */
function largestEdge(sizes: unknown): number | null {
  if (!Array.isArray(sizes)) return null
  let best: number | null = null
  for (const s of sizes) {
    const m = typeof s === 'string' ? /^(\d{1,5})x(\d{1,5})$/.exec(s) : null
    if (m) best = Math.max(best ?? 0, Number(m[1]), Number(m[2]))
  }
  return best
}

/** Lower is better: a raster in the ideal range, then an unknown size, then larger, then smaller. */
function rank(edge: number | null): number {
  if (edge === null) return 1
  if (edge >= IDEAL.min && edge <= IDEAL.max) return 0
  return edge > IDEAL.max ? 2 : 3
}

/**
 * Up to three `https:` icon addresses from a server's `serverInfo` (anything else there is ignored), best first. An icon
 * the server labels SVG is skipped: the fetch refuses SVG, so trying it would only spend the deadline. Never throws.
 */
export function declaredIcons(serverInfo: unknown): string[] {
  const icons = typeof serverInfo === 'object' && serverInfo !== null ? (serverInfo as { icons?: unknown }).icons : undefined
  if (!Array.isArray(icons)) return []
  const kept: { src: string; rank: number; at: number }[] = []
  icons.slice(0, 20).forEach((icon: unknown, at) => {
    if (typeof icon !== 'object' || icon === null) return
    const { src, mimeType, sizes } = icon as { src?: unknown; mimeType?: unknown; sizes?: unknown }
    if (typeof src !== 'string' || src.length > 2048) return
    if (typeof mimeType === 'string' && /svg/i.test(mimeType)) return
    let url: URL
    try {
      url = new URL(src)
    } catch {
      return
    }
    if (url.protocol !== 'https:' || /\.svgz?$/i.test(url.pathname)) return
    if (kept.some(k => k.src === url.href)) return
    kept.push({ src: url.href, rank: rank(largestEdge(sizes)), at })
  })
  return kept.sort((a, b) => a.rank - b.rank || a.at - b.at).slice(0, MAX_DECLARED_ICONS).map(k => k.src)
}

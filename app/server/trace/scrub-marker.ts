// What the scrubber leaves where a secret stood: `[secret:<kind>]`. The kinds are listed once, here. The type, the
// marker written and the pattern that reads one back all come from this list, so text counts as a marker only when it
// is one the scrubber writes, and a new kind is read back as soon as it is written.

export const KINDS = ['known', 'private_key', 'jwt', 'anthropic', 'api_key', 'oauth', 'bearer', 'cookie', 'credential'] as const

export type Kind = (typeof KINDS)[number]

export const marker = (kind: Kind): string => `[secret:${kind}]`

/** Every marker the scrubber writes. */
const MARKERS: readonly string[] = KINDS.map(marker)

/** A regular expression source that matches any one marker whole, and nothing else. */
export const MARKER_SOURCE = String.raw`\[secret:(?:${KINDS.join('|')})\]`

const MARKER_HERE = new RegExp(MARKER_SOURCE, 'y')

/** Whether a whole marker stands at `at`. */
export function markerAt(text: string, at: number): boolean {
  MARKER_HERE.lastIndex = at
  return MARKER_HERE.test(text)
}

/**
 * `needle` as it can be looked for in a scrubbed text: without the start of a marker it ends in, which would match into
 * the marker standing after it. Null for one that holds a whole marker.
 */
export function clearOfMarkers(needle: string): string | null {
  if (MARKERS.some((m) => needle.includes(m))) return null
  let end = needle.length
  for (let i = end - 1; i >= 0; i--) if (needle[i] === '[' && MARKERS.some((m) => m.startsWith(needle.slice(i, end)))) end = i
  return needle.slice(0, end)
}

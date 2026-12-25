// What the scrubber leaves where a secret stood: `[secret:<kind>]`. The kinds are listed once, here. The type, the
// marker written and the pattern that reads one back all come from this list, so text counts as a marker only when it
// is one the scrubber writes, and a new kind is read back as soon as it is written.

export const KINDS = ['known', 'private_key', 'jwt', 'anthropic', 'api_key', 'oauth', 'bearer', 'cookie', 'credential'] as const

export type Kind = (typeof KINDS)[number]

export const MARKER_START = '[secret:'
export const marker = (kind: Kind): string => `${MARKER_START}${kind}]`

/** A regular expression source that matches any one marker whole, and nothing else. */
export const MARKER_SOURCE = String.raw`\[secret:(?:${KINDS.join('|')})\]`

const MARKER_HERE = new RegExp(MARKER_SOURCE, 'y')

/** Whether a whole marker stands at `at`. */
export function markerAt(text: string, at: number): boolean {
  MARKER_HERE.lastIndex = at
  return MARKER_HERE.test(text)
}

/**
 * Whether `needle` holds the start of a marker, or ends in part of one: found in a scrubbed text, it could match into the
 * marker standing after it. Such a needle is never looked for.
 */
export function touchesMarker(needle: string): boolean {
  if (needle.includes(MARKER_START)) return true
  for (let i = 1; i < MARKER_START.length; i++) if (needle.endsWith(MARKER_START.slice(0, i))) return true
  return false
}

// The addresses a tool's answer gives as values of their own: what the hub may treat as "a link (or a file) this tool
// returned", apart from an address that only appears inside text somebody wrote. A tool's own fields are the server's
// word; a sentence, a comment, an email or a page body inside its answer is where outsiders write, so an address there
// is never taken.
//
// Read from the raw `tools/call` result, before its parts are flattened to text (sdk.ts `lenientResult`), from three
// places only:
//  - a `resource_link` part's `uri`;
//  - a string leaf of `structuredContent`;
//  - a string leaf of a `text` part that parses whole as a JSON object or array (MCP 2025-11-25 server/tools: a server
//    SHOULD mirror its structured content there), with a JSON string inside a string unwrapped as the leak check does.
// A leaf counts when the whole of it, trimmed, is one `https://` address with no space in it. Never an object's key, an
// embedded resource's text, or anything in an answer the tool marked as an error.
//
// Each address comes with the keys on the way to it: a server gives one picture several ways (a thumbnail, a preview, the
// full file, an input it echoes) and only the keys tell them apart, so the media save (connections/media.ts) needs them.
// Each key also carries the `status` of the object that holds it, so a job still queued or one that failed can be told
// from a finished one.
//
// This says only where an address may come from. Which ones qualify (hosts, fields, shape, how many) is each caller's own
// rule.

/** How deep a JSON string inside a JSON string is unwrapped: the leak check's own depth (shared/taint/tokens.ts). */
const MAX_NESTED_JSON = 4
/**
 * The most addresses one answer gives: the first ones count, so a flood can't make the walk's output unbounded. More than
 * an answer the agent reads whole can hold (registry.ts `MAX_RESULT_BYTES`, at 16 bytes for the shortest), so no link it
 * reads is missed for coming late.
 */
export const RESULT_URLS_MAX = 8192

/** How many of the last keys on the way to an address are kept: enough for any reviewed path (manifests/types.ts `mediaFields`). */
export const PATH_KEYS = 4

/** One key on the way to an address, and the `status` of the object that holds it: its own member when a string, else null. */
export type UrlKey = { key: string; status: string | null }
/**
 * One address and each distinct path to it: its last keys (up to `PATH_KEYS`), outermost first. A list adds no key, so
 * its items take the list's own; a resource link's path is `uri`; an address at a list's root has an empty one.
 */
export type ResultUrl = { url: string; paths: UrlKey[][] }

const ADDRESS = /^https:\/\/\S+$/

/** `text` as a JSON object or array, or undefined when it isn't one whole. */
function jsonContainer(text: string): object | undefined {
  const t = text.trim()
  if (!(t.startsWith('{') || t.startsWith('['))) return undefined
  try {
    const v: unknown = JSON.parse(t)
    return typeof v === 'object' && v !== null ? v : undefined
  } catch {
    return undefined
  }
}

/** The whole-value addresses of one `tools/call` result, distinct, in the order the answer gives them. */
export function resultUrls(raw: unknown): ResultUrl[] {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return []
  const result = raw as { content?: unknown; structuredContent?: unknown; isError?: unknown }
  if (result.isError === true) return []
  const found = new Map<string, Map<string, UrlKey[]>>()
  const add = (url: string, path: UrlKey[]) => {
    const paths = found.get(url) ?? new Map<string, UrlKey[]>()
    paths.set(JSON.stringify(path), path)
    found.set(url, paths)
  }
  // The keys on the way down, as a chain to the parent: nothing is copied until an address is found.
  type Chain = { key: string; status: string | null; up: Chain | null }
  const pathOf = (chain: Chain | null): UrlKey[] => {
    const path: UrlKey[] = []
    for (let c = chain; c !== null && path.length < PATH_KEYS; c = c.up) path.unshift({ key: c.key, status: c.status })
    return path
  }
  // A stack of our own, not recursion: an answer nested thousands deep must not overflow the call stack.
  const walk = (root: unknown, depth: number): void => {
    const stack: { value: unknown; depth: number; up: Chain | null }[] = [{ value: root, depth, up: null }]
    while (stack.length > 0 && found.size < RESULT_URLS_MAX) {
      const { value, depth: d, up } = stack.pop()!
      if (typeof value === 'string') {
        const t = value.trim()
        if (ADDRESS.test(t)) add(t, pathOf(up))
        else if (d < MAX_NESTED_JSON) {
          const inner = jsonContainer(t)
          if (inner !== undefined) stack.push({ value: inner, depth: d + 1, up })
        }
      } else if (Array.isArray(value)) {
        for (let i = value.length - 1; i >= 0; i--) stack.push({ value: value[i] as unknown, depth: d, up })
      } else if (typeof value === 'object' && value !== null) {
        const own: unknown = Object.hasOwn(value, 'status') ? (value as { status: unknown }).status : null
        const status = typeof own === 'string' ? own : null
        // Pushed in reverse, so the leaves come off in the answer's own order.
        const children = Object.entries(value)
        for (let i = children.length - 1; i >= 0; i--) stack.push({ value: children[i]![1], depth: d, up: { key: children[i]![0], status, up } })
      }
    }
  }
  if (Array.isArray(result.content)) {
    for (const part of result.content as unknown[]) {
      if (typeof part !== 'object' || part === null) continue
      const p = part as { type?: unknown; text?: unknown; uri?: unknown }
      if (p.type === 'resource_link' && typeof p.uri === 'string' && ADDRESS.test(p.uri.trim())) add(p.uri.trim(), [{ key: 'uri', status: null }])
      // A text part is read only as the JSON it wholly is: prose with an address in it gives nothing.
      else if (p.type === 'text' && typeof p.text === 'string') {
        const whole = jsonContainer(p.text)
        if (whole !== undefined) walk(whole, 0)
      }
    }
  }
  const sc = result.structuredContent
  if (typeof sc === 'object' && sc !== null) walk(sc, 0)
  return [...found].slice(0, RESULT_URLS_MAX).map(([url, paths]) => ({ url, paths: [...paths.values()] }))
}

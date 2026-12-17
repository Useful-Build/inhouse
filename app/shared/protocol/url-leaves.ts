// The addresses a connected tool's result carries as whole values: a string leaf of its JSON that is, from its first
// character to its last, one `https:` address. An address inside prose, a description or any longer string is never
// one, so nothing here reads a server's words for a link. Two features read results this way and share this walk: the
// media a tool made (hub/connections/media.ts picks the full file's address by its key and host) and the links a tool
// returns. Each applies its own host list and shape rules to the leaves; this file only finds them.
// Pure, no imports: the hub bundles it and the Node project tests it.

/** How deep a JSON string inside a JSON string is read: the leak check's own bound (shared/taint/tokens.ts). */
export const URL_LEAF_MAX_NESTED_JSON = 4
/** The longest string read as an address. A presigned storage link (a signature and a session token in its query) runs to a few thousand characters. */
export const URL_LEAF_MAX_CHARS = 8192
/** The most leaves one result gives, in the order the result holds them. */
export const URL_LEAF_MAX = 256

export type UrlLeaf = {
  /** The name of the object key that holds the value (for a list's item, the list's key); null at a document's root. */
  key: string | null
  /** The value exactly as the result spelled it. */
  raw: string
  url: URL
}

/** What a result offers the walk: its text parts and its structured content, as the hub holds them before any cut. */
export type LeafSource = { texts: readonly string[]; structuredContent?: unknown }

const PRINTABLE = /^[\x21-\x7e]+$/

/** `raw` as one whole `https:` address (printable ASCII, no space), or null. */
export function wholeAddress(raw: string): URL | null {
  if (raw.length > URL_LEAF_MAX_CHARS || !raw.startsWith('https://') || !PRINTABLE.test(raw)) return null
  try {
    return new URL(raw)
  } catch {
    return null
  }
}

function parsed(s: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(s) }
  } catch {
    return { ok: false }
  }
}

/**
 * Every whole-value address in a result, in document order: its `structuredContent` first, then each text part that
 * parses whole as JSON (servers send the same data both ways, so a leaf seen twice under one key is given once). A
 * string that holds JSON is read as its own document, to `URL_LEAF_MAX_NESTED_JSON` levels. At most `max` leaves.
 */
export function urlLeaves(source: LeafSource, max: number = URL_LEAF_MAX): UrlLeaf[] {
  const out: UrlLeaf[] = []
  const seen = new Set<string>()
  // A stack, not recursion: a result can nest as deep as its bytes allow. Children go on in reverse, so they come off
  // in the order the document holds them.
  const stack: { v: unknown; key: string | null; nest: number }[] = []
  for (let i = source.texts.length - 1; i >= 0; i--) {
    const doc = parsed(source.texts[i]!)
    if (doc.ok) stack.push({ v: doc.value, key: null, nest: 1 })
  }
  if (source.structuredContent !== undefined) stack.push({ v: source.structuredContent, key: null, nest: 0 })
  while (stack.length > 0 && out.length < max) {
    const { v, key, nest } = stack.pop()!
    if (typeof v === 'string') {
      const url = wholeAddress(v)
      if (url !== null) {
        const id = `${key ?? ''}\0${v}`
        if (!seen.has(id)) {
          seen.add(id)
          out.push({ key, raw: v, url })
        }
        continue
      }
      const head = v.trimStart()[0]
      if (nest < URL_LEAF_MAX_NESTED_JSON && (head === '{' || head === '[' || head === '"')) {
        const inner = parsed(v)
        if (inner.ok) stack.push({ v: inner.value, key, nest: nest + 1 })
      }
    } else if (Array.isArray(v)) {
      for (let i = v.length - 1; i >= 0; i--) stack.push({ v: v[i], key, nest })
    } else if (typeof v === 'object' && v !== null) {
      const entries = Object.entries(v)
      for (let i = entries.length - 1; i >= 0; i--) stack.push({ v: entries[i]![1], key: entries[i]![0], nest })
    }
  }
  return out
}

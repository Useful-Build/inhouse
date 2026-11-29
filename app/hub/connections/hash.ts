// A tool definition's hash (Stage 1 M4-H, N43): SHA-256 of the canonical JSON of `{ name, title, description,
// inputSchema, outputSchema }`, and on a built connector's transport its read or write mark too (N50). The snapshot keeps
// it as `defHash`; a confirm is made for one hash, and a hash that isn't the confirmed one hides the tool (drift.ts).
//
// Canonical JSON: object keys sorted (by UTF-16 code unit, as JSON.stringify's own order can't be relied on), arrays in
// their order except the set-like ones, whose order means nothing: the values of a schema's `required` and `type`, sorted
// (and kept as they are when they hold anything but strings). A missing field and `undefined` are left out, so a server
// that drops an empty `title` doesn't change the hash; `null` is kept. Nothing else is normalised: a different string,
// number or nesting is a different definition.
//
// Said plainly (the write-up): a hash catches a changed description or schema, not a server that changes what a tool does
// under the same definition.

/** What is hashed. Every field but `name` may be absent. */
export type HashedDefinition = {
  name: string
  title?: string | null
  description?: string | null
  inputSchema?: unknown
  outputSchema?: unknown
}

/** The keys whose arrays are sets (JSON Schema's `required` and `type`): their order is never part of the hash. */
const SET_KEYS: ReadonlySet<string> = new Set(['required', 'type'])

const byCodeUnit = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** The value in canonical form: plain data, keys sorted, set-like arrays sorted. Throws on anything JSON can't hold. */
export function canonical(value: unknown, key: string | null = null): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('a definition holds a number JSON cannot')
    return value
  }
  if (Array.isArray(value)) {
    const items = value.map(v => canonical(v))
    if (key !== null && SET_KEYS.has(key) && items.every(v => typeof v === 'string')) return [...(items as string[])].sort(byCodeUnit)
    return items
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const k of Object.keys(value).sort(byCodeUnit)) {
      const v = (value as Record<string, unknown>)[k]
      if (v === undefined) continue
      out[k] = canonical(v, k)
    }
    return out
  }
  throw new TypeError('a definition holds a value JSON cannot')
}

/** The canonical JSON text of a value. */
export const canonicalJson = (value: unknown): string => JSON.stringify(canonical(value))

/** The definition's hash: 64 lowercase hex characters. `mark`: a built connector's read or write mark (N50). */
export async function definitionHash(def: HashedDefinition, mark?: 'read' | 'write'): Promise<string> {
  const hashed: Record<string, unknown> = {
    name: def.name,
    title: def.title,
    description: def.description,
    inputSchema: def.inputSchema,
    outputSchema: def.outputSchema,
    ...(mark !== undefined ? { mark } : {}),
  }
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonicalJson(hashed))))
  return [...bytes].map(b => b.toString(16).padStart(2, '0')).join('')
}

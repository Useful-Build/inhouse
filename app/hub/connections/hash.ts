// A tool definition's hash: SHA-256 of the canonical JSON of `{ name, title, description,
// inputSchema, outputSchema }`, and on a built connector's transport its read or write mark too. The snapshot keeps
// it as `defHash`; a confirm is made for one hash, and a list that brings another hash for a confirmed tool moves the
// confirm to it, in the same mode (snapshot.ts `nextTools`: the approval follows the tool, decision 0033 as amended).
//
// Canonical JSON: object keys sorted (by UTF-16 code unit, as JSON.stringify's own order can't be relied on), arrays in
// their order except the set-like ones, whose order means nothing: the values of a schema's `required` and `type`, sorted
// (and kept as they are when they hold anything but strings). Data inside a schema (`const`, `default`, `enum`,
// `examples`) is kept exactly, a `required` or `type` key there included. A missing field and `undefined` are left out,
// so a server that drops an empty `title` doesn't change the hash; `null` is kept. Nothing else is normalised: a
// different string, number or nesting is a different definition. Every object is built with no prototype, so an own
// `__proto__` key (JSON.parse makes one) is kept and hashed like any other.
//
// Not hashed: `annotations` (the server's read-only label is a hint the reviewer sees, never the authority).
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

/** The keys whose values are data, not schemas: kept exactly, set-like names inside them included. */
const DATA_KEYS: ReadonlySet<string> = new Set(['const', 'default', 'enum', 'examples'])

/** The keywords whose values map names to schemas: their keys are names, never keywords. */
const NAME_MAPS: ReadonlySet<string> = new Set(['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas', 'dependencies'])

/**
 * The value in canonical form: plain data, keys sorted, set-like arrays sorted. Throws on anything JSON can't hold.
 * `key`: the keyword this value sits under (null under a name, an array item or the root); `data`: inside a data keyword.
 */
export function canonical(value: unknown, key: string | null = null, data = false): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('a definition holds a number JSON cannot')
    return value
  }
  if (Array.isArray(value)) {
    const items = value.map(v => canonical(v, null, data))
    if (!data && key !== null && SET_KEYS.has(key) && items.every(v => typeof v === 'string')) return [...(items as string[])].sort(byCodeUnit)
    return items
  }
  if (typeof value === 'object') {
    // No prototype: `out['__proto__'] = v` makes an own key here, as JSON.parse did.
    const out = Object.create(null) as Record<string, unknown>
    // Under a name map the keys are names (a property called `enum` holds a schema, not data).
    const names = !data && key !== null && NAME_MAPS.has(key)
    for (const k of Object.keys(value).sort(byCodeUnit)) {
      const v = (value as Record<string, unknown>)[k]
      if (v === undefined) continue
      out[k] = names ? canonical(v, null, false) : canonical(v, k, data || DATA_KEYS.has(k))
    }
    return out
  }
  throw new TypeError('a definition holds a value JSON cannot')
}

/** The canonical JSON text of a value. */
export const canonicalJson = (value: unknown): string => JSON.stringify(canonical(value))

export async function sha256Hex(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
  return [...digest].map(b => b.toString(16).padStart(2, '0')).join('')
}

/** The definition's hash: 64 lowercase hex characters. `mark`: a built connector's read or write mark. */
export async function definitionHash(def: HashedDefinition, mark?: 'read' | 'write'): Promise<string> {
  const hashed: Record<string, unknown> = Object.assign(Object.create(null) as Record<string, unknown>, {
    name: def.name,
    title: def.title,
    description: def.description,
    inputSchema: def.inputSchema,
    outputSchema: def.outputSchema,
    ...(mark !== undefined ? { mark } : {}),
  })
  return sha256Hex(canonicalJson(hashed))
}

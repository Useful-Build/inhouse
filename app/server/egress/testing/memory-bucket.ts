/**
 * R2 in memory, for a property's many runs: keys listed in order (pages of `limit`, 1,000 at most), an object's etag
 * the MD5 of its bytes (as R2's for a single upload), and a put's `sha256` checked as R2 checks it.
 * memory-bucket.test.ts holds it to the real one. An option it doesn't have throws: ignored, a test would pass on an
 * answer R2 never gives. Test code only.
 */
export function memoryBucket(): Env['FILES'] {
  const objects = new Map<string, { text: string; etag: string; size: number }>()
  const hex = async (algorithm: 'MD5' | 'SHA-256', s: string) => [...new Uint8Array(await crypto.subtle.digest(algorithm, new TextEncoder().encode(s)))].map(b => b.toString(16).padStart(2, '0')).join('')
  const only = (call: string, o: object | undefined, known: string[]) => {
    const other = Object.keys(o ?? {}).filter(k => !known.includes(k))
    if (other.length > 0) throw new Error(`memoryBucket: ${call} has no ${other.join(', ')}`)
  }
  return {
    async put(key: string, text: string, o?: R2PutOptions) {
      only('put', o, ['sha256', 'httpMetadata'])
      if (o?.sha256 !== undefined && typeof o.sha256 !== 'string') throw new Error('memoryBucket: put takes sha256 as hex only')
      if (o?.sha256 !== undefined && o.sha256 !== (await hex('SHA-256', text))) throw new Error('put: sha256 mismatch')
      objects.set(key, { text, etag: await hex('MD5', text), size: new TextEncoder().encode(text).length })
      return null
    },
    async get(key: string, options?: R2GetOptions) {
      only('get', options, [])
      const o = objects.get(key)
      return o === undefined ? null : { key, etag: o.etag, size: o.size, text: async () => o.text }
    },
    async delete(keys: string | string[]) {
      for (const k of typeof keys === 'string' ? [keys] : keys) objects.delete(k)
    },
    async list(o?: R2ListOptions) {
      only('list', o, ['prefix', 'cursor', 'limit'])
      const keys = [...objects.keys()].filter(k => k.startsWith(o?.prefix ?? '')).sort()
      const from = o?.cursor === undefined ? 0 : Number(o.cursor)
      const page = keys.slice(from, from + Math.min(o?.limit ?? 1000, 1000))
      const truncated = from + page.length < keys.length
      return { objects: page.map(key => ({ key, etag: objects.get(key)!.etag, size: objects.get(key)!.size })), truncated, cursor: truncated ? String(from + page.length) : undefined, delimitedPrefixes: [] }
    },
  } as unknown as Env['FILES']
}

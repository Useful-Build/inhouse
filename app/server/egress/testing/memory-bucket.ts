/**
 * R2 in memory, for a property's many runs: keys listed in order (pages of `limit`, 1,000 at most), an object's etag
 * the MD5 of its bytes (as R2's for a single upload), and a put's `sha256` checked as R2 checks it.
 * memory-bucket.test.ts holds it to the real one. Test code only.
 */
export function memoryBucket(): R2Bucket {
  const objects = new Map<string, { text: string; etag: string; size: number }>()
  const hex = async (algorithm: 'MD5' | 'SHA-256', s: string) => [...new Uint8Array(await crypto.subtle.digest(algorithm, new TextEncoder().encode(s)))].map(b => b.toString(16).padStart(2, '0')).join('')
  return {
    async put(key: string, text: string, o?: R2PutOptions) {
      if (typeof o?.sha256 === 'string' && o.sha256 !== (await hex('SHA-256', text))) throw new Error('put: sha256 mismatch')
      objects.set(key, { text, etag: await hex('MD5', text), size: new TextEncoder().encode(text).length })
      return null
    },
    async get(key: string) {
      const o = objects.get(key)
      return o === undefined ? null : { key, etag: o.etag, size: o.size, text: async () => o.text }
    },
    async delete(keys: string | string[]) {
      for (const k of typeof keys === 'string' ? [keys] : keys) objects.delete(k)
    },
    async list(o?: R2ListOptions) {
      const keys = [...objects.keys()].filter(k => k.startsWith(o?.prefix ?? '')).sort()
      const from = o?.cursor === undefined ? 0 : Number(o.cursor)
      const page = keys.slice(from, from + Math.min(o?.limit ?? 1000, 1000))
      const truncated = from + page.length < keys.length
      return { objects: page.map(key => ({ key, etag: objects.get(key)!.etag, size: objects.get(key)!.size })), truncated, cursor: truncated ? String(from + page.length) : undefined, delimitedPrefixes: [] }
    },
  } as unknown as R2Bucket
}

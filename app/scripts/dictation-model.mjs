// Copies dictation's speech model from its publisher into a brand's R2 bucket, where route 195 serves it from. A release
// of the product runs it before the Worker goes live. What's already there is skipped, so a repeat run costs one listing.
// Every file is checked against the hash in shared/dictation/model.ts before it's stored, and its licence and notice go
// beside it (Apache 2.0, section 4).
//
//   CLOUDFLARE_ACCOUNT_ID=<account> CLOUDFLARE_API_TOKEN=<token with R2 write> node scripts/dictation-model.mjs <bucket>
//
// https://developers.cloudflare.com/api/resources/r2/subresources/buckets/subresources/objects/ (read 2026-12-29)
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { dictationModelKey } from '../server/db/r2-keys.ts'
import { DICTATION_MODEL_FILES, DICTATION_MODEL_SOURCE, DICTATION_MODEL_VERSION } from '../shared/dictation/model.ts'

const PAPERS = {
  LICENSE: { source: 'LICENSE', bytes: 11_358, sha256: 'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30' },
  'NOTICE.md': { source: 'NOTICE.md', bytes: 1_047, sha256: '04a97d8d67c65624225f57f43a505157ec20eb997070364bc628c118c76ce374' },
}
/** The largest file is 206 MB. */
const FETCH_MS = 10 * 60_000
/** Everything a bucket has to hold. */
export const FILES = { ...DICTATION_MODEL_FILES, ...PAPERS }

/** `bucket` holds `sizes(prefix)`, each key's length, and `put(key, bytes)`. Answers the keys it copied. */
export async function copyModel(bucket, { files = FILES, download = fetch, log = console.log } = {}) {
  const have = await bucket.sizes(dictationModelKey(DICTATION_MODEL_VERSION, ''))
  const copied = []
  for (const [name, file] of Object.entries(files)) {
    const key = dictationModelKey(DICTATION_MODEL_VERSION, name)
    // The version is in the key and only checked bytes are ever stored, so a file of the right length is the right file.
    if (have.get(key) === file.bytes) { log(`${key}: already there`); continue }
    const res = await download(new URL(file.source, DICTATION_MODEL_SOURCE), { signal: AbortSignal.timeout(FETCH_MS) })
    if (!res.ok) throw new Error(`${file.source}: the source answered ${res.status}`)
    const bytes = new Uint8Array(await res.arrayBuffer())
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    if (bytes.length !== file.bytes || sha256 !== file.sha256) throw new Error(`${file.source}: got ${bytes.length} bytes with hash ${sha256}, expected ${file.bytes} with ${file.sha256}`)
    await bucket.put(key, bytes)
    log(`${key}: copied ${bytes.length} bytes`)
    copied.push(key)
  }
  return copied
}

export function r2Bucket({ accountId, token, name, call = fetch }) {
  const root = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/r2/buckets/${encodeURIComponent(name)}/objects`
  const headers = { authorization: `Bearer ${token}` }
  const answer = async res => {
    const json = await res.json().catch(() => null)
    if (!res.ok || json?.success !== true) throw new Error(`R2 answered ${res.status}: ${(json?.errors ?? []).map(e => e.message).join('; ')}`)
    return json
  }
  return {
    async sizes(prefix) {
      const sizes = new Map()
      let cursor = ''
      do {
        const query = new URLSearchParams({ prefix, per_page: '100', ...(cursor ? { cursor } : {}) })
        const { result, result_info: page } = await answer(await call(`${root}?${query}`, { headers, signal: AbortSignal.timeout(FETCH_MS) }))
        for (const object of result) sizes.set(object.key, Number(object.size))
        cursor = page?.is_truncated ? page.cursor : ''
      } while (cursor)
      return sizes
    },
    put: async (key, bytes) => { await answer(await call(`${root}/${key.split('/').map(encodeURIComponent).join('/')}`, { method: 'PUT', headers: { ...headers, 'content-type': 'application/octet-stream' }, body: bytes, signal: AbortSignal.timeout(FETCH_MS) })) },
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const name = process.argv[2]
  const { CLOUDFLARE_ACCOUNT_ID: accountId, CLOUDFLARE_API_TOKEN: token } = process.env
  if (!name || !accountId || !token) {
    console.error('Usage: CLOUDFLARE_ACCOUNT_ID=<account> CLOUDFLARE_API_TOKEN=<token> node scripts/dictation-model.mjs <bucket>')
    process.exit(2)
  }
  const copied = await copyModel(r2Bucket({ accountId, token, name }))
  console.log(copied.length === 0 ? 'The model is all there.' : `Copied ${copied.length} files.`)
}

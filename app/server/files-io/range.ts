// A stored file's bytes over HTTP, whole or one range of them (RFC 9110 §13.1.5 and §14): what a <video> or <audio>
// needs to show its first frame without the whole file, and to seek. Both file downloads answer through `fileResponse`
// (routes 41 and 64), so a range means the same on each.
import { parseRange, type RangeAsk } from '../../shared/byte-range.ts'
import { FILE_RESPONSE_HEADERS } from '../http.ts'

export { parseRange, type RangeAsk }

const SHA256 = /^[0-9a-f]{64}$/

/**
 * A strong ETag from the stored SHA-256: the same bytes always carry the same one, so a browser may stitch ranges it
 * fetched apart. None for a row without a hash.
 */
export const fileETag = (sha256: string): string | null => (SHA256.test(sha256) ? `"${sha256}"` : null)

/**
 * The file's bytes as an attachment under the file routes' own headers: 200 with all of it, 206 with the one range
 * asked for, or 416 for a range it doesn't have (nothing is read for that one). `If-Range` with anything but this
 * file's ETag (another version's, a date, a weak one) gets the whole file. `read` reads the object, or only `range` of
 * it; null (the object is gone) is this function's null, which the route answers as not found.
 */
export async function fileResponse(
  request: Request,
  file: { size: number; sha256: string; contentType: string; disposition: string },
  read: (range?: { offset: number; length: number }) => Promise<ReadableStream | null>,
): Promise<Response | null> {
  const etag = fileETag(file.sha256)
  const ifRange = request.headers.get('if-range')
  const ask: RangeAsk = ifRange !== null && ifRange !== etag ? { kind: 'whole' } : parseRange(request.headers.get('range'), file.size)
  const shared = { 'Accept-Ranges': 'bytes', ...(etag === null ? {} : { ETag: etag }), 'X-Content-Type-Options': 'nosniff', ...FILE_RESPONSE_HEADERS }
  if (ask.kind === 'unsatisfiable') return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${file.size}`, ...shared } })
  const part = ask.kind === 'part' ? { offset: ask.start, length: ask.end - ask.start + 1 } : undefined
  const body = await read(part)
  if (!body) return null
  return new Response(body, {
    status: part ? 206 : 200,
    headers: {
      'Content-Type': file.contentType,
      'Content-Length': String(part?.length ?? file.size),
      'Content-Disposition': file.disposition,
      ...(ask.kind === 'part' ? { 'Content-Range': `bytes ${ask.start}-${ask.end}/${file.size}` } : {}),
      ...shared,
    },
  })
}

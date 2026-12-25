// A stored file's bytes over HTTP, whole or one range of them (RFC 9110 §13.1.5 and §14): what a <video> or <audio>
// needs to show its first frame without the whole file, and to seek. Both file downloads answer through `fileResponse`
// (routes 41 and 64), so a range means the same on each.
import { FILE_RESPONSE_HEADERS } from '../http.ts'

/** What a `Range` header asks of a file of `size` bytes: all of it, the bytes `start` to `end` (both included), or none it has. */
export type RangeAsk = { kind: 'whole' } | { kind: 'part'; start: number; end: number } | { kind: 'unsatisfiable' }

/** One `first-last`, `first-` or `-suffix` in bytes. A unit's name is read in any case. */
const ONE_RANGE = /^bytes=(\d*)-(\d*)$/i

/**
 * Reads a `Range` header against a file of `size` bytes. A header that isn't one byte range (another unit, several
 * ranges, a last byte before the first, not a range at all) is ignored, as the RFC lets a server do: the whole file
 * goes out. A range that starts at or past the end, or asks for the last 0 bytes, can't be met. A last byte past the
 * end is the end.
 */
export function parseRange(header: string | null, size: number): RangeAsk {
  if (header === null) return { kind: 'whole' }
  const m = ONE_RANGE.exec(header.trim())
  if (!m || (m[1] === '' && m[2] === '')) return { kind: 'whole' }
  if (m[1] === '') {
    const suffix = Number(m[2])
    return suffix === 0 || size === 0 ? { kind: 'unsatisfiable' } : { kind: 'part', start: Math.max(0, size - suffix), end: size - 1 }
  }
  const start = Number(m[1])
  const last = m[2] === '' ? size - 1 : Number(m[2])
  if (last < start && m[2] !== '') return { kind: 'whole' }
  if (start >= size) return { kind: 'unsatisfiable' }
  return { kind: 'part', start, end: Math.min(last, size - 1) }
}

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

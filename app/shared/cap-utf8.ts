// A text cut to a size in UTF-8 bytes. No imports: the runner's tests load it through the egress's write listing.
const utf8 = new TextEncoder()

/** Cuts `text` to at most `maxBytes` UTF-8 bytes at a whole Unicode scalar value (no split surrogate pair). */
export function capUtf8(text: string, maxBytes: number): string {
  if (maxBytes <= 0 || text === '') return ''
  // Every UTF-16 code unit encodes to at most 3 UTF-8 bytes (a surrogate pair of 2 units is 4 bytes <= 6),
  // and at least 1 byte, so we only encode when the length sits between maxBytes/3 and maxBytes.
  if (text.length * 3 <= maxBytes) return text
  if (text.length <= maxBytes && utf8.encode(text).byteLength <= maxBytes) return text
  let out = ''
  let bytes = 0
  for (const ch of text) {
    const n = utf8.encode(ch).byteLength
    if (bytes + n > maxBytes) break
    out += ch
    bytes += n
  }
  return out
}

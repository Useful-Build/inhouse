// The pictures a `tools/call` answer carries itself: `image` parts, base64 (MCP 2025-11-25 server/tools "Image
// Content"). Read from the raw result, before its parts are flattened to text (sdk.ts `lenientResult`), and kept
// beside the answer for the product to save. A part's `mimeType` is the server's word and is never read here: the save
// takes the type from the bytes. The whole answer is also held to the call's byte cap (oauth/http.ts `MCP_MAX_BYTES`),
// so these bounds are upper ones: an answer past that cap is refused before any part is read.

/** The most pictures one answer hands on. */
export const INLINE_PICTURES_MAX = 4
/** The largest picture handed on, decoded. */
export const INLINE_PICTURE_MAX_BYTES = 3 * 1024 * 1024

/** Standard base64 with its padding, nothing else: `atob` would let white space through. */
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/

function isPicture(data: unknown): data is string {
  if (typeof data !== 'string' || data.length % 4 !== 0 || !BASE64.test(data)) return false
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0
  return (data.length / 4) * 3 - padding <= INLINE_PICTURE_MAX_BYTES
}

/** The base64 of each `image` part kept, in the answer's order. */
export function inlinePictures(raw: unknown): string[] {
  const content = (raw as { content?: unknown } | null)?.content
  if (!Array.isArray(content)) return []
  const kept: string[] = []
  for (const part of content as unknown[]) {
    if (kept.length === INLINE_PICTURES_MAX) break
    const p = part as { type?: unknown; data?: unknown } | null
    if (p?.type === 'image' && isPicture(p.data)) kept.push(p.data)
  }
  return kept
}

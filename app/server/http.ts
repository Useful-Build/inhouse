// The product Worker's API responses: every one carries the security headers and `Cache-Control: no-store`, and an
// error's body is `{ "error": { code, reason?, current? } }`.
import headersFile from '../public/_headers?raw'
import { parseHeaders, respond } from '../shared/security-headers.ts'
import { PAGE_CSP, PAGE_SANDBOX } from '../shared/files/safe-markup.ts'
import type { AgentErrorCode, FilesMarked } from '../shared/contract/index.ts'

/** The `/*` block of public/_headers, parsed once per isolate. */
export const SECURITY_HEADERS = parseHeaders(headersFile)

/** Each error code's status. The codes are the contract's `AgentErrorCode`, the one list of them. */
const STATUS: Record<AgentErrorCode, number> = {
  unauthorized: 401, forbidden: 403, not_found: 404, conflict: 409, invalid: 400, rate_limited: 429,
  // cap_reached is 429, the same as rate_limited (the client tells them apart by code, not status).
  cap_reached: 429, bad_answer: 502, unavailable: 503, unknown: 500, offline: 503,
}

/** An error answer. `reason` and `current` only where section 4 lists them; never a detail of why auth failed. */
export function apiError(code: AgentErrorCode, extra: { reason?: string; detail?: string; current?: unknown; headers?: HeadersInit } = {}): Response {
  const error: { code: AgentErrorCode; reason?: string; detail?: string; current?: unknown } = { code }
  if (extra.reason !== undefined) error.reason = extra.reason
  if (extra.detail !== undefined) error.detail = extra.detail
  if (extra.current !== undefined) error.current = extra.current
  const headers = new Headers(extra.headers)
  headers.set('Content-Type', 'application/json; charset=utf-8')
  return respond(SECURITY_HEADERS, STATUS[code], { headers, body: JSON.stringify({ error }) })
}

/** The response header that names the request id an `/api` answer was logged and traced under. */
export const REQUEST_ID_HEADER = 'X-Request-Id'

/**
 * `response` with `X-Request-Id` set, so a person's report or a browser error can name the request its logs and spans
 * carry. Rebuilt, as a fetched or upgraded response's headers are immutable; a 101 keeps its socket.
 */
export function withRequestId(response: Response, requestId: string): Response {
  const { webSocket } = response as Response & { webSocket?: unknown }
  const headers = new Headers(response.headers)
  headers.set(REQUEST_ID_HEADER, requestId)
  const init = { status: response.status, statusText: response.statusText, headers, ...(webSocket ? { webSocket } : {}) }
  return new Response(response.body, init as ResponseInit)
}

/** A JSON answer. */
export function apiJson(value: unknown, status = 200): Response {
  return respond(SECURITY_HEADERS, status, { headers: { 'Content-Type': 'application/json; charset=utf-8' }, body: JSON.stringify(value) })
}

/**
 * A member photo's own headers (route 15): no script, no plugin, no navigation from the bytes
 * (`default-src 'none'; sandbox`, stricter than the site's CSP), and private revalidated caching (`private, no-cache`:
 * the design's value for photos, which lets a browser keep the bytes and revalidate; it is not stricter than
 * `no-store`).
 */
export const PHOTO_RESPONSE_HEADERS = { 'Content-Security-Policy': "default-src 'none'; sandbox", 'Cache-Control': 'private, no-cache' } as const

/**
 * A chat file download's own headers (route 41): the photo's sandbox CSP, and `private, no-store`, since a file can hold
 * chat content and no cache, the browser's included, should keep it.
 */
export const FILE_RESPONSE_HEADERS = { 'Content-Security-Policy': "default-src 'none'; sandbox", 'Cache-Control': 'private, no-store' } as const

/**
 * An HTML file's preview (route 172): the preview's policy (PAGE_CSP, the one its preview stamp carries: the file's own
 * plus a few public CDNs), shown only in a frame of the app itself, as a sandbox (PAGE_SANDBOX) that may run script, use
 * its own forms, open a new tab and save a download, but never shares the app's origin: no cookie, no storage, no call
 * to the app with its sign-in, no fetch, no form post, no dialog, no top-level navigation.
 */
export const HTML_PREVIEW_HEADERS = {
  'Content-Security-Policy': `${PAGE_CSP}; frame-ancestors 'self'; sandbox ${PAGE_SANDBOX}`,
  'Cache-Control': 'private, no-store',
  'Cross-Origin-Resource-Policy': 'same-origin',
  // No DNS prefetch: a lookup of a name the page writes is a message out too.
  'X-DNS-Prefetch-Control': 'off',
} as const

/** An SVG file's preview (route 172): a picture, with no script at all, its inline style and inline pictures only. */
export const SVG_PREVIEW_HEADERS = {
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; frame-ancestors 'self'; sandbox",
  'Cache-Control': 'private, no-store',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-DNS-Prefetch-Control': 'off',
} as const

/**
 * A connected tool's icon (route 176): the photo's sandbox CSP and `nosniff` (the type is the one its bytes proved, never
 * guessed), and kept a year: the icon's hash is in its address, so a new icon is a new address and this one never changes.
 */
export const ICON_RESPONSE_HEADERS = {
  'Content-Security-Policy': PHOTO_RESPONSE_HEADERS['Content-Security-Policy'],
  'Cache-Control': 'private, max-age=31536000, immutable',
  'X-Content-Type-Options': 'nosniff',
} as const

/** The only values a handler may put in place of the site's CSP and `no-store` (`keepPhotoHeaders`). */
const KEPT_VALUES: Record<string, readonly string[]> = {
  'Content-Security-Policy': [PHOTO_RESPONSE_HEADERS['Content-Security-Policy'], HTML_PREVIEW_HEADERS['Content-Security-Policy'], SVG_PREVIEW_HEADERS['Content-Security-Policy']],
  'Cache-Control': [PHOTO_RESPONSE_HEADERS['Cache-Control'], FILE_RESPONSE_HEADERS['Cache-Control'], ICON_RESPONSE_HEADERS['Cache-Control']],
}

/**
 * `wrapped` (the handler's response with the security headers) with the photo's or a file's own headers put back when,
 * and only when, the handler set exactly one of those values. Any other CSP or Cache-Control a handler sets stays
 * overwritten.
 */
export function keepPhotoHeaders(handler: Response, wrapped: Response): Response {
  for (const [name, values] of Object.entries(KEPT_VALUES)) {
    const value = handler.headers.get(name)
    if (value !== null && values.includes(value)) wrapped.headers.set(name, value)
  }
  return wrapped
}

/** Answers a handler marked as changing none of its row's lists (`changedNothing`): the request path tells no tab. */
const unchanged = new WeakSet<Response>()
/**
 * `response`, marked as changing nothing its route row's `changes` names: a read that writes only sometimes (the
 * sign-in's return, which writes nothing for a return it can't tie to an account) tells the open tabs only when it did.
 */
export function changedNothing(response: Response): Response {
  unchanged.add(response)
  return response
}
/** The files a handler's write deleted or restored, by its answer (`markedFiles`): the request path's notice names them. */
const marked = new WeakMap<Response, FilesMarked>()
/** `response`, saying which Library files its write deleted or restored, so an open task that shows one follows. */
export function markedFiles(response: Response, files: FilesMarked): Response {
  marked.set(response, files)
  return response
}
export const markedBy = (response: Response): FilesMarked | undefined => marked.get(response)

/** Whether the handler marked its answer as changing nothing (`changedNothing`). */
export const isUnchanged = (response: Response): boolean => unchanged.has(response)

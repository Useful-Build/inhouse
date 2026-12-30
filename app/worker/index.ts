// The demo's Worker. Static assets are served before it runs, so it gets three things: every request to /api/* and for a
// sample video or recording (`assets.run_worker_first`, navigations included), and every path no asset has (`not_found_handling: none`).
import headersFile from '../public/_headers?raw'
import { parseRange } from '../shared/byte-range.ts'
import { answerMissing } from '../shared/missing-path.ts'
import { parseHeaders, respond } from '../shared/security-headers.ts'
import { clientError } from './client-error.ts'

/** The `/*` block of public/_headers. `_headers` doesn't apply to Worker responses, so the Worker sets the same ones. */
const SECURITY_HEADERS = parseHeaders(headersFile)

/**
 * A sample video or recording, with the byte ranges a player needs to seek: static assets answer a `Range` request with the whole
 * file. The asset is asked without the range, and every answer keeps the headers it came with: `_headers` is applied to
 * what `ASSETS.fetch` returns, so a 206 or 416 has the same ones as the 200.
 * https://developers.cloudflare.com/workers/static-assets/binding/ (read 2026-12-27)
 */
async function answerMedia(request: Request, assets: Env['ASSETS']): Promise<Response> {
  const forAsset = new Headers(request.headers)
  forAsset.delete('Range')
  forAsset.delete('If-Range')
  const asset = await assets.fetch(new Request(request, { headers: forAsset }))
  if (asset.status === 404) return answerMissing(request, assets, SECURITY_HEADERS)
  if (asset.status !== 200) return asset
  const headers = new Headers(asset.headers)
  headers.set('Accept-Ranges', 'bytes')
  // A range only means something on a GET (RFC 9110 §14.2), and one named for another version gets the whole file.
  const range = request.method === 'GET' ? request.headers.get('Range') : null
  const ifRange = request.headers.get('If-Range')
  if (range === null || (ifRange !== null && ifRange !== headers.get('ETag'))) return new Response(asset.body, { headers })
  const file = await asset.arrayBuffer()
  const ask = parseRange(range, file.byteLength)
  if (ask.kind === 'whole') return new Response(file, { headers })
  if (ask.kind === 'unsatisfiable') {
    headers.set('Content-Range', `bytes */${file.byteLength}`)
    headers.delete('Content-Length')
    return new Response(null, { status: 416, headers })
  }
  const part = file.slice(ask.start, ask.end + 1)
  headers.set('Content-Range', `bytes ${ask.start}-${ask.end}/${file.byteLength}`)
  headers.set('Content-Length', String(part.byteLength))
  return new Response(part, { status: 206, headers })
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url)
    if (pathname === '/api/client-error') return clientError(request, SECURITY_HEADERS)
    if (pathname.startsWith('/library/') && /\.(mp4|webm|m4a)$/.test(pathname)) return answerMedia(request, env.ASSETS)
    return pathname.startsWith('/api/') ? respond(SECURITY_HEADERS, 404) : answerMissing(request, env.ASSETS, SECURITY_HEADERS)
  },
} satisfies ExportedHandler<Env>

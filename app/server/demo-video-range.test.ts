// The demo Worker's byte ranges for its sample videos and recording (worker/index.ts). Static assets answer a `Range` request with
// the whole file, so a player can't seek unless the Worker cuts the range itself, and the cut answer must not lose the
// headers the asset came with.
import { describe, expect, it } from 'vitest'
import worker from '../worker/index.ts'
import config from '../wrangler.jsonc?raw'

const VIDEO = '/library/walkthrough.mp4'
const BYTES = Uint8Array.from({ length: 100 }, (_, i) => i)
const HEADERS = { 'Content-Type': 'video/mp4', ETag: '"v1"', 'Content-Security-Policy': 'sandbox', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'public, max-age=0, must-revalidate' }

/** ASSETS as it behaves: the one file and the app's page, with no ranges. */
async function ask(init: RequestInit = {}, path = VIDEO, file = { path: VIDEO, type: HEADERS['Content-Type'] }) {
  const headers = { ...HEADERS, 'Content-Type': file.type }
  const asked: Request[] = []
  const ASSETS = {
    async fetch(request: Request) {
      asked.push(request)
      const { pathname } = new URL(request.url)
      if (pathname === '/') return new Response('the app', { headers: { 'Content-Type': 'text/html' } })
      if (pathname !== file.path) return new Response(null, { status: 404 })
      if (request.headers.get('If-None-Match') === '"v1"') return new Response(null, { status: 304, headers })
      return new Response(request.method === 'HEAD' ? null : BYTES, { headers })
    },
  }
  const res = await worker.fetch(new Request(`https://demo.example${path}`, init) as never, { ASSETS } as never)
  return { res, asked, body: new Uint8Array(await res.arrayBuffer()) }
}

const headersOf = (res: Response) => Object.fromEntries(Object.keys(HEADERS).map(name => [name, res.headers.get(name)]))

describe('the demo Worker\'s sample videos', () => {
  it.each([
    ['bytes=10-19', 10, 19], ['bytes=90-', 90, 99], ['bytes=-5', 95, 99], ['bytes=95-500', 95, 99],
  ])('%s is 206 with those bytes under the asset\'s own headers', async (range, start, end) => {
    const { res, asked, body } = await ask({ headers: { Range: range } })
    expect(res.status).toBe(206)
    expect(res.headers.get('Content-Range')).toBe(`bytes ${start}-${end}/100`)
    expect(res.headers.get('Content-Length')).toBe(String(end - start + 1))
    expect(body).toEqual(BYTES.slice(start, end + 1))
    expect(headersOf(res)).toEqual(HEADERS)
    expect(asked[0].headers.has('Range')).toBe(false)
  })

  it.each([
    ['/library/clip.webm', 'video/webm'], ['/library/call.m4a', 'audio/mp4'],
  ])('%s answers a range as %s', async (path, type) => {
    const { res, body } = await ask({ headers: { Range: 'bytes=10-19' } }, path, { path, type })
    expect(res.status).toBe(206)
    expect(res.headers.get('Content-Type')).toBe(type)
    expect(res.headers.get('Content-Range')).toBe('bytes 10-19/100')
    expect(body).toEqual(BYTES.slice(10, 20))
  })

  it('a range past the end is 416 with the file\'s size, under the same headers', async () => {
    const { res, body } = await ask({ headers: { Range: 'bytes=100-' } })
    expect(res.status).toBe(416)
    expect(res.headers.get('Content-Range')).toBe('bytes */100')
    expect(headersOf(res)).toEqual(HEADERS)
    expect(body).toHaveLength(0)
  })

  it.each<[string, Record<string, string>]>([
    ['no range', {}],
    ['several ranges', { Range: 'bytes=0-1,5-6' }],
    ['a malformed range', { Range: 'bytes=a-b' }],
    ['a range of another version', { Range: 'bytes=0-1', 'If-Range': '"v0"' }],
  ])('%s is the whole file, and says ranges are accepted', async (_what, headers) => {
    const { res, body } = await ask({ headers })
    expect(res.status).toBe(200)
    expect(res.headers.get('Accept-Ranges')).toBe('bytes')
    expect(res.headers.has('Content-Range')).toBe(false)
    expect(body).toEqual(BYTES)
  })

  it('a range named for this version is served', async () => {
    expect((await ask({ headers: { Range: 'bytes=0-1', 'If-Range': '"v1"' } })).res.status).toBe(206)
  })

  it('HEAD ignores a range, and an unchanged file stays a 304', async () => {
    expect((await ask({ method: 'HEAD', headers: { Range: 'bytes=0-1' } })).res.status).toBe(200)
    expect((await ask({ headers: { Range: 'bytes=0-1', 'If-None-Match': '"v1"' } })).res.status).toBe(304)
  })

  it('a video the build does not have gets the app\'s page, as any other missing path does', async () => {
    const { res, body } = await ask({}, '/library/gone.mp4')
    expect(res.status).toBe(200)
    expect(new TextDecoder().decode(body)).toBe('the app')
  })

  // Every path listed here runs the Worker before its static file, so the list stays this narrow.
  it('only the API and the sample videos reach the Worker before the assets', () => {
    expect(/"run_worker_first":\s*(\[[^\]]*\])/.exec(config)?.[1]).toBe('["/api/*", "/library/*.mp4", "/library/*.webm", "/library/*.m4a"]')
  })
})

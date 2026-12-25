// The product Worker's answer under the two paths Access opens without a sign-in, the client ID page and the diagram
// frame's script. An Access path covers its sub-paths, so whatever answers there answers past Access. Ways it could fail:
//  1. a sub-path gets the app's page, as any other path no file has does;
//  2. the 404 drops the security headers;
//  3. the client ID page stops being route 170's document, or a build without the script answers the app's page there;
//  4. a near path that is not under an open path (a sibling with the same prefix) is caught as one;
//  5. another spelling of an open path, or a path under one, gets the app's page: Access matches paths
//     case-insensitively, so /OAUTH/CLIENT.JSON/x is open too (#1077);
//  6. a percent-encoded spelling gets past the check, or a path that doesn't decode is handed on;
//  7. a missing script or font gets the app's page, or a 404 a browser may keep.
// That these paths reach the Worker at all is the configs' (scripts/check-product-config.test.mjs)
// and the test build's (e2e/api/connect-signin.spec.ts).
import { env, tracing } from 'cloudflare:workers'
import { afterEach, describe, expect, it, vi } from 'vitest'
import worker from './index.ts'
import { withSpan } from './trace/span.ts'
import { withRequestId } from './http.ts'

const BRAND = 'https://brand.example.com'
const CONFIG = JSON.stringify({ teamDomain: 'https://example-team.cloudflareaccess.com', origin: BRAND, aud: 'a1'.repeat(32), serviceTokens: {} })
const ASSET_BODY = 'the assets binding answered'

function serve(path: string, init: RequestInit = {}) {
  const assets = vi.fn(async (_asked: Request) => new Response(ASSET_BODY))
  const e = { ...env, INHOUSE_ACCESS: CONFIG, ASSETS: { fetch: assets } } as unknown as Env
  return { assets, res: worker.fetch(new Request(`${BRAND}${path}`, init) as never, e, {} as ExecutionContext) }
}
afterEach(() => { vi.restoreAllMocks() })

describe('under an open path', () => {
  const UNDER = [
    '/oauth/client.json/', '/oauth/client.json/x', '/oauth/client.json/x/y', '/oauth/client.json//', '/oauth/client.json/index.html',
    '/diagram-frame.js/', '/diagram-frame.js/x', '/diagram-frame.js/x/y', '/diagram-frame.js//', '/diagram-frame.js/index.html',
    // Other spellings (#1077): under the open paths, and the open paths themselves.
    '/OAUTH/CLIENT.JSON/x', '/Oauth/Client.json/x', '/oauth/CLIENT.json/', '/DIAGRAM-FRAME.JS/x', '/Diagram-Frame.js/x/y',
    '/OAUTH/CLIENT.JSON', '/Oauth/Client.json', '/oauth/client.JSON', '/DIAGRAM-FRAME.JS', '/diagram-frame.JS',
    // Encoded spellings: an encoded slash or dot, in any case, under or in place of an open path.
    '/oauth/client.json%2Fx', '/oauth/client.json%2fx', '/oauth/client.json%2F', '/diagram-frame.js%2Fx/y', '/diagram-frame.js%2F..%2Fx',
    '/oauth/client%2Ejson/x', '/oauth/client%2ejson/x', '/OAUTH/CLIENT%2EJSON%2Fx', '/oauth%2Fclient.json/x', '/%6Fauth/client.json/x',
    '/diagram-frame%2Ejs', '/diagram%2Dframe.js/x', '/oauth/client%2Ejson',
    // Repeated slashes: the assets binding collapses them, so these are the open paths, or under them, there.
    '/oauth//client.json', '//oauth/client.json', '//oauth/client.json/x', '/oauth/client.json//x', '//diagram-frame.js/x',
    '//diagram-frame.js', '///OAUTH//CLIENT.JSON/x', '/oauth%2F/client.json',
    // Slack's two addresses in any spelling that isn't the API's own `/api/`.
    '/API/webhooks/slack/events', '/Api/Webhooks/Slack/Actions', '/api%2Fwebhooks%2Fslack%2Fevents', '//api/webhooks/slack/actions', '/%61pi/webhooks/slack/events/x',
  ]
  it('answers an empty 404 with the security headers for every method, never the assets binding', async () => {
    for (const path of UNDER) {
      for (const method of ['GET', 'HEAD', 'POST', 'OPTIONS']) {
        const { assets, res } = serve(path, { method, ...(method === 'POST' ? { body: '{}' } : {}) })
        const r = await res
        expect(r.status, `${method} ${path}`).toBe(404)
        expect(await r.text(), `${method} ${path}`).toBe('')
        expect(r.headers.get('X-Content-Type-Options'), `${method} ${path}`).toBe('nosniff')
        expect(r.headers.get('Content-Security-Policy'), `${method} ${path}`).toContain("frame-ancestors 'none'")
        expect(assets, `${method} ${path}`).not.toHaveBeenCalled()
      }
    }
  })
  it('a query changes nothing', async () => {
    const r = await serve('/diagram-frame.js/x?y=1').res
    expect(r.status).toBe(404)
  })
  it('a path that does not decode gets the same empty 404, never the assets binding', async () => {
    for (const path of ['/oauth/client.json%', '/oauth/client.json%2', '/oauth/client.json%zz/x', '/diagram-frame.js%E0%A4%A', '/x%ff']) {
      for (const method of ['GET', 'HEAD', 'POST']) {
        const { assets, res } = serve(path, { method, ...(method === 'POST' ? { body: '{}' } : {}) })
        const r = await res
        expect(r.status, `${method} ${path}`).toBe(404)
        expect(await r.text(), `${method} ${path}`).toBe('')
        expect(r.headers.get('X-Content-Type-Options'), `${method} ${path}`).toBe('nosniff')
        expect(assets, `${method} ${path}`).not.toHaveBeenCalled()
      }
    }
  })
  it('an encoded path that is not an open path still goes to the assets binding', async () => {
    for (const path of ['/oauth/client.jsonx%2Fy', '/a%20b.txt', '/oauth%2Fx', '/diagram-frame.js%3Fd=1']) {
      const { assets, res } = serve(path)
      expect(await (await res).text(), path).toBe(ASSET_BODY)
      expect(assets, path).toHaveBeenCalledTimes(1)
    }
  })
  it("Slack's two addresses, and anything under them, are the API's: refused without Slack's signature or a sign-in", async () => {
    for (const [method, path] of [['POST', '/api/webhooks/slack/events'], ['POST', '/api/webhooks/slack/actions'], ['GET', '/api/webhooks/slack/events'], ['POST', '/api/webhooks/slack/events/x'], ['GET', '/api/webhooks/slack/events%2Fx'], ['GET', '/api/webhooks/slack/EVENTS']]) {
      const { assets, res } = serve(path!, { method, headers: { Origin: BRAND }, ...(method === 'POST' ? { body: '{}' } : {}) })
      expect((await res).status, `${method} ${path}`).toBe(401)
      expect(assets, `${method} ${path}`).not.toHaveBeenCalled()
    }
  })
  it('an encoded path under /api is the API\'s: not caught as an open path', async () => {
    const { assets, res } = serve('/api/x%zz')
    await res
    expect(assets).not.toHaveBeenCalled()
  })
})

describe('the open paths themselves, and their neighbours', () => {
  it('the client ID page is still route 170\'s document', async () => {
    const { assets, res } = serve('/oauth/client.json')
    const r = await res
    expect(r.status).toBe(200)
    expect(((await r.json()) as { client_id: string }).client_id).toBe(`${BRAND}/oauth/client.json`)
    expect(assets).not.toHaveBeenCalled()
  })
  it('a build without the diagram frame\'s script answers a 404 there, never the app\'s page', async () => {
    for (const path of ['/diagram-frame.js', '/diagram-frame.js?d=1']) {
      const { assets, res } = serve(path)
      expect((await res).status, path).toBe(404)
      expect(assets, path).not.toHaveBeenCalled()
    }
  })
  it('paths beside the open paths, and any other path no file has, get the app\'s page, asked for as /', async () => {
    for (const path of [
      '/diagram-frame.jsx', '/diagram-frame.js.map', '/oauth/client.jsonx', '/oauth/x',
      '/OAUTH/CLIENT.JSONX', '/Diagram-Frame.js.map', '/x/oauth/client.json/y', '/index.html', '/wp-login.php',
      '/chat', '/chat/c_123?q=1', '/assets',
    ]) {
      const { assets, res } = serve(path, { method: 'HEAD', headers: { 'If-None-Match': '"x"' } })
      await res
      expect(assets, path).toHaveBeenCalledTimes(1)
      const asked = assets.mock.calls[0]![0]
      expect([asked.url, asked.method, asked.headers.get('If-None-Match')], path).toEqual([`${BRAND}/`, 'HEAD', '"x"'])
    }
  })
})

describe('a missing file in a folder a browser keeps', () => {
  it('is an empty 404 that is never stored, with the security headers', async () => {
    for (const path of ['/assets/index-gone.js', '/assets/x/y.css', '/assets/', '/fonts/gone.woff2']) {
      const { assets, res } = serve(path)
      const r = await res
      expect([r.status, r.headers.get('Cache-Control'), await r.text()], path).toEqual([404, 'no-store', ''])
      expect(r.headers.get('X-Content-Type-Options'), path).toBe('nosniff')
      expect(assets, path).not.toHaveBeenCalled()
    }
  })
})

describe('custom spans', () => {
  it('the main module hands the runtime\'s tracing to the span helper, so every handler it exports is traced', () => {
    const enter = vi.spyOn(tracing, 'enterSpan')
    expect(withSpan('test.installed', {}, () => 1)).toBe(1)
    expect(enter).toHaveBeenCalledWith('test.installed', expect.any(Function))
  })
})

describe('the request id', () => {
  it('every /api answer names it in X-Request-Id, a fresh one each time; nothing else carries it', async () => {
    const ids: string[] = []
    // Without a sign-in (401) and on a path no route has: the refusals carry it too.
    for (const path of ['/api/me', '/api/nope', '/api/x%zz']) {
      const r = await serve(path).res
      const id = r.headers.get('X-Request-Id')
      expect(id, path).toMatch(/^[0-9a-f-]{36}$/)
      expect(r.headers.get('X-Content-Type-Options'), path).toBe('nosniff')
      ids.push(id!)
    }
    expect(new Set(ids).size).toBe(ids.length)
    expect((await serve('/oauth/client.json').res).headers.get('X-Request-Id')).toBeNull()
    expect((await serve('/index.html').res).headers.get('X-Request-Id')).toBeNull()
  })
})

describe('withRequestId on an upgrade', () => {
  it('a 101 keeps its status and its socket, and gains the header; a plain answer keeps its body and headers', async () => {
    const [client] = Object.values(new WebSocketPair())
    const up = withRequestId(new Response(null, { status: 101, webSocket: client }), 'req-ws')
    expect(up.status).toBe(101)
    expect(up.webSocket).toBe(client)
    expect(up.headers.get('X-Request-Id')).toBe('req-ws')
    const plain = withRequestId(new Response('{"a":1}', { status: 409, headers: { 'Content-Type': 'application/json', 'X-Content-Type-Options': 'nosniff' } }), 'req-p')
    expect([plain.status, plain.headers.get('Content-Type'), plain.headers.get('X-Content-Type-Options'), plain.headers.get('X-Request-Id'), await plain.text()])
      .toEqual([409, 'application/json', 'nosniff', 'req-p', '{"a":1}'])
  })
})

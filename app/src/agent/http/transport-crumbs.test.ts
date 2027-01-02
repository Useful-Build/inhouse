import { beforeEach, describe, expect, test, vi } from 'vitest'
import { resetBreadcrumbs, traceOf } from '../../breadcrumbs'
import { Transport } from './transport'

beforeEach(() => { resetBreadcrumbs(); vi.stubGlobal('location', { hash: '#/today' }) })

const transport = (doFetch: typeof fetch) => new Transport({ fetch: doFetch })

describe('what a client error report learns from the transport', () => {
  test('the last X-Request-Id seen, whether the answer was a success or not', async () => {
    const answers = [new Response('x', { headers: { 'X-Request-Id': 'req-1' } }), new Response('{}', { status: 503, headers: { 'X-Request-Id': 'req-2' } })]
    const t = transport(() => Promise.resolve(answers.shift()!))
    await t.download('/api/files/f_1')
    expect(traceOf().req).toBe('req-1')
    await expect(t.download('/api/files/f_1')).rejects.toMatchObject({ code: 'unavailable' })
    expect(traceOf().req).toBe('req-2')
  })

  test('an answer without the header leaves the last one', async () => {
    const answers = [new Response('x', { headers: { 'X-Request-Id': 'req-1' } }), new Response('x')]
    const t = transport(() => Promise.resolve(answers.shift()!))
    await t.download('/api/files/f_1')
    await t.download('/api/files/f_1')
    expect(traceOf().req).toBe('req-1')
  })

  test('a failed answer leaves its status and path template, no id or query', async () => {
    const t = transport(() => Promise.resolve(new Response('{}', { status: 409 })))
    await expect(t.download('/api/chats/c_9f2k1/files/f_77?name=Quarterly+Plan.pdf')).rejects.toBeDefined()
    expect(traceOf().crumbs).toEqual([{ k: 'fetch.fail', t: expect.any(Number), n: 409, p: '/api/chats/:id/files/:id' }])
  })

  test("a file cut off partway isn't called offline while the browser has a connection", async () => {
    const cut = () => {
      let sent = false
      return new Response(new ReadableStream({ pull(c) { if (sent) return c.error(new TypeError('network error')); sent = true; c.enqueue(new Uint8Array([1])) } }))
    }
    const t = transport(() => Promise.resolve(cut()))
    await expect(t.download('/api/audit/export.csv')).rejects.toMatchObject({ code: 'unavailable' })
    vi.stubGlobal('navigator', { onLine: false })
    await expect(t.download('/api/audit/export.csv')).rejects.toMatchObject({ code: 'offline' })
    vi.unstubAllGlobals()
  })

  test('no answer at all is status 0', async () => {
    const t = transport(() => Promise.reject(new TypeError('Failed to fetch')))
    await expect(t.download('/api/files/f_1')).rejects.toMatchObject({ code: 'offline' })
    expect(traceOf().crumbs).toMatchObject([{ k: 'fetch.fail', n: 0, p: '/api/files/:id' }])
  })
})

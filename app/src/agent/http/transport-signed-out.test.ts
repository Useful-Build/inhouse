// What the transport tells its owner when the sign-in is gone, so what was kept for that person (the saved chat list) is
// removed before any screen can paint it: every way an answer says so, on every kind of call, and no other answer does.
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { resetBreadcrumbs } from '../../breadcrumbs'
import { Transport } from './transport'

beforeEach(() => { resetBreadcrumbs(); vi.stubGlobal('location', { hash: '#/today' }) })

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const refused = (code: string) => json(401, { error: { code } })
/** Access answering a fetch made with `redirect: 'manual'` with its login page: the response is opaque, status 0. */
const redirect = () => ({ type: 'opaqueredirect', ok: false, status: 0, headers: new Headers(), text: () => Promise.resolve('') }) as unknown as Response
const GET = { method: 'GET', path: '/api/me', schema: 'me' } as const

function watched(answer: () => Response) {
  const signedOut = vi.fn()
  const t = new Transport({ fetch: () => Promise.resolve(answer()), onSignedOut: signedOut })
  return { t, signedOut }
}

describe('onSignedOut', () => {
  test.each([
    ['a 401 with our error body', () => refused('unauthorized')],
    ['a 401 from in front of the Worker (no body we know)', () => new Response('<html>', { status: 401 })],
    ['Access redirecting to its login page', redirect],
  ])('runs for %s, on a read, before the error is thrown', async (_name, answer) => {
    const order: string[] = []
    const t = new Transport({ fetch: () => Promise.resolve(answer()), onSignedOut: () => { order.push('forgotten') } })
    await t.call(GET).catch((e: unknown) => { order.push(`thrown ${(e as { code: string }).code}`) })
    expect(order).toEqual(['forgotten', 'thrown unauthorized'])
  })

  test('runs for a download and for a write too', async () => {
    const a = watched(() => refused('unauthorized'))
    await expect(a.t.download('/api/files/f_1')).rejects.toMatchObject({ code: 'unauthorized' })
    expect(a.signedOut).toHaveBeenCalledOnce()
    const b = watched(redirect)
    await expect(b.t.call({ method: 'POST', path: '/api/chats', schema: 'chat', json: {} })).rejects.toMatchObject({ code: 'unauthorized' })
    expect(b.signedOut).toHaveBeenCalledOnce()
  })

  test('runs for a check of a file whose address answers with the login page', async () => {
    const { t, signedOut } = watched(redirect)
    await expect(t.check('/api/library/f_1/download')).rejects.toMatchObject({ code: 'unauthorized' })
    expect(signedOut).toHaveBeenCalledOnce()
  })

  test.each([
    ['a 403 (still signed in, just not allowed)', () => json(403, { error: { code: 'forbidden' } })],
    ['a 404', () => json(404, { error: { code: 'not_found' } })],
    ['a 503', () => new Response('', { status: 503 })],
  ])('does not run for %s', async (_name, answer) => {
    const { t, signedOut } = watched(answer)
    await expect(t.call(GET)).rejects.toBeDefined()
    expect(signedOut).not.toHaveBeenCalled()
  })

  test('is optional: a transport without it still throws the same error', async () => {
    const t = new Transport({ fetch: () => Promise.resolve(refused('unauthorized')) })
    await expect(t.call(GET)).rejects.toMatchObject({ code: 'unauthorized' })
  })
})

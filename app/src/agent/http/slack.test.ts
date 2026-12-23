// The client's calls for Inhouse in Slack. Ways they can fail: the wrong path or method, a cursor not escaped, a choice the
// shared schema refuses sent, a refusal's reason lost, a stale save's settings passed on unread.
import { describe, expect, test } from 'vitest'
import { AgentError } from '../types'
import { Transport } from './transport'
import { putSlack, readSlack, readSlackChannels, removeSlackLink, startSlackLink } from './slack'

const SLACK = { state: 'on', working: true, rev: 3, channels: [{ id: 'C0TEST0001', name: 'ops' }], me: { linked: false } }
const conflict = (more: Record<string, unknown>) => ({ error: { code: 'conflict', ...more } })

function server(status: number, body: unknown) {
  const calls: unknown[] = []
  const fetch: typeof globalThis.fetch = async (input, init) => {
    calls.push([init?.method ?? 'GET', String(input), ...(init?.body ? [JSON.parse(String(init.body))] : [])])
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  }
  return { http: new Transport({ fetch }), calls }
}
const refusal = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as AgentError)

describe('Inhouse in Slack over HTTP', () => {
  test('each call has its own method and path, and answers through the shared schema', async () => {
    const s = server(200, SLACK)
    expect(await readSlack(s.http)).toEqual(SLACK)
    expect(await putSlack(s.http, { on: true, channelIds: ['C0TEST0001'], ifRev: 2 })).toEqual(SLACK)
    expect(await removeSlackLink(s.http)).toEqual(SLACK)
    expect(s.calls).toEqual([['GET', '/api/slack'], ['PUT', '/api/slack', { on: true, channelIds: ['C0TEST0001'], ifRev: 2 }], ['DELETE', '/api/slack/link']])
    const page = { channels: [{ id: 'C0TEST0003', name: 'partner', shared: true }], nextCursor: 'dGVhbQ==' }
    const c = server(200, page)
    expect(await readSlackChannels(c.http)).toEqual(page)
    await readSlackChannels(c.http, 'a+b/c=')
    expect(c.calls).toEqual([['GET', '/api/slack/channels'], ['GET', '/api/slack/channels?cursor=a%2Bb%2Fc%3D']])
    const l = server(200, { url: 'https://slack.test/authorize?x=1' })
    expect(await startSlackLink(l.http)).toBe('https://slack.test/authorize?x=1')
    expect(l.calls).toEqual([['POST', '/api/slack/link', {}]])
  })
  test("a sign-in address that isn't https never reaches the browser", async () => {
    expect(await refusal(startSlackLink(server(200, { url: 'javascript:alert(1)' }).http))).toMatchObject({ code: 'unknown' })
  })
  test('a 31st channel, or an id that is no channel, is refused before it is sent', async () => {
    const s = server(200, SLACK)
    const ids = Array.from({ length: 31 }, (_, i) => `C1TEST${String(i).padStart(4, '0')}`)
    for (const channelIds of [ids, ['U0TEST0001']]) expect(await refusal(putSlack(s.http, { on: true, channelIds, ifRev: 0 }))).toMatchObject({ code: 'invalid' })
    expect(s.calls).toEqual([])
  })
  test('a refused channel keeps its reason; a stale save carries the settings only when they parse', async () => {
    const put = (body: unknown) => refusal(putSlack(server(409, body).http, { on: true, channelIds: [], ifRev: 1 }))
    expect(await put(conflict({ reason: 'shared_channel', current: { channelId: 'C0TEST0003' } }))).toMatchObject({ code: 'conflict', reason: 'shared_channel' })
    const stale = await put(conflict({ current: SLACK }))
    expect(stale).toMatchObject({ code: 'conflict', current: SLACK })
    expect(stale!.reason).toBeUndefined()
    const odd = await put(conflict({ current: { rev: 'four' } }))
    expect([odd!.code, odd!.current]).toEqual(['conflict', undefined])
  })
})

// Where a sign-in's return goes, at the gateway, before any SignIn object is addressed. Ways it
// can fail, written first (each a planted break):
//  1. a state naming a connection the index doesn't list wakes that connection's object (one object per made-up slug);
//  2. deps that can't say whether a connection is listed let the return through (it must fail closed);
//  3. a return on Slack's state misses Slack's object, or its member binding lets another person finish it.
// A spy stands in for the objects and the index; the real Slack connector is the registry's.
import { describe, expect, it } from 'vitest'
import { slackConnector } from '../connectors/mcp/slack/route'
import { buildRegistry } from '../registry/registry'
import type { CallerScope, HubResult } from '../index/contract'
import * as G from './gateway'
import { BRAND_REDIRECT_URI, MEMBER as KIT_MEMBER, SLACK, world } from './testing/kit'
import { mintTestCode } from '../../test/upstreams/mcp/server'

const server: CallerScope = { kind: 'server', job: 'test', requestId: 'req-routed' }
const MEMBER = 'mem_test_routed'
const stateFor = (accountId: string) => `${Buffer.from(accountId).toString('base64url')}.${Buffer.alloc(32, 9).toString('base64url')}`

function deps(listed: readonly string[] | null) {
  const woken: string[] = []
  const asked: string[] = []
  const answer = async (): Promise<HubResult<never>> => ({ ok: false, error: { code: 'state_invalid', message: 'from the object' } })
  const d: G.ConnectDeps = {
    registry: buildRegistry([slackConnector]),
    isConfigured: () => true,
    signIn: accountId => {
      woken.push(accountId)
      return { completeConnect: answer, failConnect: answer } as unknown as G.ConnectStub
    },
    ...(listed === null ? {} : { connectionListed: async (accountId: string) => { asked.push(accountId); return listed.includes(accountId) } }),
  }
  return { d, woken, asked }
}
const complete = (d: G.ConnectDeps, accountId: string, actorKind: 'admin' | 'inhouse') =>
  G.completeConnect(d, server, { state: stateFor(accountId), code: 'c', memberId: MEMBER, actorKind, iss: null })
const fail = (d: G.ConnectDeps, accountId: string, actorKind: 'admin' | 'inhouse') =>
  G.failConnect(d, server, { state: stateFor(accountId), memberId: MEMBER, error: 'access_denied', actorKind, iss: null })

describe('a sign-in return at the gateway', () => {
  it('an unlisted connection is refused before its object: state_invalid, or no account on an error reply (failure 1)', async () => {
    for (const kind of ['admin', 'inhouse'] as const) {
      const f = deps(['mcp:listed'])
      expect(await complete(f.d, 'mcp:madeup', kind)).toMatchObject({ ok: false, error: { code: 'state_invalid' } })
      expect(await fail(f.d, 'mcp:madeup', kind)).toEqual({ ok: true, value: { accountId: null } })
      expect(f.asked).toEqual(['mcp:madeup', 'mcp:madeup'])
      expect(f.woken).toEqual([])
      // The control: a listed connection's return reaches its object.
      await complete(f.d, 'mcp:listed', kind)
      await fail(f.d, 'mcp:listed', kind)
      expect(f.woken).toEqual(['mcp:listed', 'mcp:listed'])
    }
  })

  it('deps that can\'t say what is listed refuse every connection return (failure 2)', async () => {
    const f = deps(null)
    expect(await complete(f.d, 'mcp:listed', 'inhouse')).toMatchObject({ ok: false, error: { code: 'state_invalid' } })
    expect(await fail(f.d, 'mcp:listed', 'admin')).toEqual({ ok: true, value: { accountId: null } })
    expect(f.woken).toEqual([])
  })

  it('a return on Slack\'s state reaches Slack\'s object, whoever started it (failure 3)', async () => {
    const f = deps([])
    await complete(f.d, 'slack:workspace', 'admin')
    await fail(f.d, 'slack:workspace', 'admin')
    await complete(f.d, 'slack:workspace', 'inhouse')
    expect(f.woken).toEqual(['slack:workspace', 'slack:workspace', 'slack:workspace'])
    // Slack isn't a connection: the index is never asked for it.
    expect(f.asked).toEqual([])
  })
})

describe('Slack\'s object: an Admin\'s connect comes back to the brand\'s host, bound to the member who started it (failure 3)', () => {
  it('the start names the brand\'s return address, another member\'s return spends the state and saves nothing, and the Admin\'s own return completes', async () => {
    const w = world()
    const start = async () => {
      const started = await w.core(SLACK).beginConnect({ accountId: SLACK, memberId: KIT_MEMBER, actorKind: 'admin' })
      if (!started.ok) throw new Error(JSON.stringify(started))
      expect(new URL(started.value.authorizeUrl).searchParams.get('redirect_uri')).toBe(BRAND_REDIRECT_URI)
      return mintTestCode(started.value.authorizeUrl)
    }
    const first = await start()
    expect(await w.core(SLACK).completeConnect({ state: first.state, code: first.code, memberId: 'mem_someone_else', actorKind: 'admin', iss: null })).toEqual({ ok: false, error: expect.objectContaining({ code: 'state_invalid' }) })
    expect(await w.core(SLACK).completeConnect({ state: first.state, code: first.code, memberId: KIT_MEMBER, actorKind: 'admin', iss: null })).toEqual({ ok: false, error: expect.objectContaining({ code: 'state_invalid' }) })
    const second = await start()
    expect(await w.core(SLACK).completeConnect({ state: second.state, code: second.code, memberId: KIT_MEMBER, actorKind: 'admin', iss: null })).toEqual({ ok: true, value: { accountId: SLACK } })
  })

  it('an actor kind the hub doesn\'t know, or no brand return address, refuses the start before anything is written', async () => {
    const w = world()
    expect(await w.core(SLACK).beginConnect({ accountId: SLACK, memberId: KIT_MEMBER, actorKind: 'member' as never })).toEqual({ ok: false, error: { code: 'invalid_args', message: 'invalid arguments: actorKind' } })
    delete w.env.CONNECT_REDIRECT_URI_BRAND
    expect(await w.core(SLACK).beginConnect({ accountId: SLACK, memberId: KIT_MEMBER, actorKind: 'admin' })).toMatchObject({ ok: false, error: { code: 'not_configured' } })
    // The Inhouse team's own address is still set: its start goes on.
    expect((await w.core(SLACK).beginConnect({ accountId: SLACK, memberId: KIT_MEMBER, actorKind: 'inhouse' })).ok).toBe(true)
  })

  it('a brand return address that isn\'t the product\'s callback (a bare origin, another path) fails closed as not configured', async () => {
    for (const mistyped of ['https://brand.example.com', 'https://brand.example.com/', 'https://brand.example.com/api/connect', 'https://brand.example.com/api/connect/callback/']) {
      const w = world()
      w.env.CONNECT_REDIRECT_URI_BRAND = mistyped
      expect(await w.core(SLACK).beginConnect({ accountId: SLACK, memberId: KIT_MEMBER, actorKind: 'admin' })).toEqual({ ok: false, error: expect.objectContaining({ code: 'not_configured', message: expect.stringContaining('return_address') }) })
      expect(w.store(SLACK).record()).toBeUndefined()
    }
  })
})


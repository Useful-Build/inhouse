// #813 round 1 (Stage 1 M4-X): where a sign-in's return goes, at the gateway, before any SignIn object is addressed. Ways it
// can fail, written first (each a planted break in the PR body):
//  1. a state naming a connection the index doesn't list wakes that connection's object (one object per made-up slug);
//  2. deps that can't say whether a connection is listed let the return through (it must fail closed);
//  3. an admin-kind return on a state that isn't a connection's (Slack's) reaches Slack's object, where it could finish
//     Slack's connect or spend the Inhouse team's pending state; and Slack's own object (defense in depth) takes one.
// A spy stands in for the objects and the index; the real Slack connector is the registry's.
import { describe, expect, it } from 'vitest'
import { slackConnector } from '../connectors/mcp/slack/route'
import { buildRegistry } from '../registry/registry'
import type { CallerScope, HubResult } from '../index/contract'
import * as G from './gateway'
import { MEMBER as KIT_MEMBER, SLACK, world } from './testing/kit'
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

  it('an admin-kind return on Slack\'s state is refused (actor) before Slack\'s object; the Inhouse team\'s reaches it (failure 3)', async () => {
    const f = deps([])
    expect(await complete(f.d, 'slack:workspace', 'admin')).toEqual({ ok: false, error: { code: 'invalid_args', message: 'invalid arguments: actor' } })
    expect(await fail(f.d, 'slack:workspace', 'admin')).toEqual({ ok: false, error: { code: 'invalid_args', message: 'invalid arguments: actor' } })
    expect(f.woken).toEqual([])
    await complete(f.d, 'slack:workspace', 'inhouse')
    expect(f.woken).toEqual(['slack:workspace'])
    // Slack isn't a connection: the index is never asked for it.
    expect(f.asked).toEqual([])
  })
})

describe('Slack\'s object refuses an admin-kind return on its own (defense in depth, failure 3)', () => {
  it('complete and fail as `admin` answer actor and spend nothing; the Inhouse team\'s return then completes', async () => {
    const w = world()
    const started = await w.core(SLACK).beginConnect({ accountId: SLACK, memberId: KIT_MEMBER })
    if (!started.ok) throw new Error(JSON.stringify(started))
    const { code, state } = await mintTestCode(started.value.authorizeUrl)
    const actor = { ok: false, error: { code: 'invalid_args', message: 'invalid arguments: actor' } }
    expect(await w.core(SLACK).completeConnect({ state, code, memberId: KIT_MEMBER, actorKind: 'admin', iss: null })).toEqual(actor)
    expect(await w.core(SLACK).failConnect({ state, memberId: KIT_MEMBER, actorKind: 'admin', iss: null })).toEqual(actor)
    expect(await w.core(SLACK).completeConnect({ state, code, memberId: KIT_MEMBER, actorKind: 'inhouse', iss: null })).toEqual({ ok: true, value: { accountId: SLACK } })
  })
})


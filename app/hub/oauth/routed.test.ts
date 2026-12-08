// Where a sign-in's return goes, at the gateway, before any SignIn object is addressed. Ways it
// can fail, written first (each a planted break):
//  1. a state naming a connection the index doesn't list wakes that connection's object (one object per made-up slug);
//  2. deps that can't say whether a connection is listed let the return through (it must fail closed);
//  3. a state naming an account that isn't a connection (a compiled connector's, or the static Slack account removed
//     in open-tools T3b) wakes an object.
// A spy stands in for the objects and the index. The return address and the member binding of a connection's sign-in are
// oauth/flow.test.ts's.
import { describe, expect, it } from 'vitest'
import { connectors } from '../connectors/index'
import { buildRegistry, type HubConnector } from '../registry/registry'
import type { CallerScope, HubResult } from '../index/contract'
import * as G from './gateway'

const server: CallerScope = { kind: 'server', job: 'test', requestId: 'req-routed' }
const MEMBER = 'mem_test_routed'
const stateFor = (accountId: string) => `${Buffer.from(accountId).toString('base64url')}.${Buffer.alloc(32, 9).toString('base64url')}`

function deps(listed: readonly string[] | null) {
  const woken: string[] = []
  const asked: string[] = []
  const answer = async (): Promise<HubResult<never>> => ({ ok: false, error: { code: 'state_invalid', message: 'from the object' } })
  const d: G.ConnectDeps = {
    registry: buildRegistry(connectors as readonly HubConnector[]),
    isConfigured: () => true,
    signIn: accountId => {
      woken.push(accountId)
      return { completeConnect: answer, failConnect: answer } as unknown as G.ConnectStub
    },
    ...(listed === null ? {} : { connectionListed: async (accountId: string) => { asked.push(accountId); return listed.includes(accountId) } }),
  }
  return { d, woken, asked }
}
const complete = (d: G.ConnectDeps, accountId: string) =>
  G.completeConnect(d, server, { state: stateFor(accountId), code: 'c', memberId: MEMBER, iss: null })
const fail = (d: G.ConnectDeps, accountId: string) =>
  G.failConnect(d, server, { state: stateFor(accountId), memberId: MEMBER, error: 'access_denied', iss: null })

describe('a sign-in return at the gateway', () => {
  it('an unlisted connection is refused before its object: state_invalid, or no account on an error reply (failure 1)', async () => {
    const f = deps(['mcp:listed'])
    expect(await complete(f.d, 'mcp:madeup')).toMatchObject({ ok: false, error: { code: 'state_invalid' } })
    expect(await fail(f.d, 'mcp:madeup')).toEqual({ ok: true, value: { accountId: null } })
    expect(f.asked).toEqual(['mcp:madeup', 'mcp:madeup'])
    expect(f.woken).toEqual([])
    // The control: a listed connection's return reaches its object.
    await complete(f.d, 'mcp:listed')
    await fail(f.d, 'mcp:listed')
    expect(f.woken).toEqual(['mcp:listed', 'mcp:listed'])
  })

  it('deps that can\'t say what is listed refuse every connection return (failure 2)', async () => {
    const f = deps(null)
    expect(await complete(f.d, 'mcp:listed')).toMatchObject({ ok: false, error: { code: 'state_invalid' } })
    expect(await fail(f.d, 'mcp:listed')).toEqual({ ok: true, value: { accountId: null } })
    expect(f.woken).toEqual([])
  })

  it('a state naming an account that isn\'t a connection wakes no object, listed or not (failure 3)', async () => {
    for (const accountId of ['slack:workspace', 'shopify:store']) {
      const f = deps([accountId])
      expect(await complete(f.d, accountId), accountId).toMatchObject({ ok: false, error: { code: 'state_invalid' } })
      expect(await fail(f.d, accountId), accountId).toEqual({ ok: true, value: { accountId: null } })
      expect(f.woken, accountId).toEqual([])
    }
  })
})

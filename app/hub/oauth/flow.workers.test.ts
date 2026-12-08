// In workerd: a connection's sign-in starts through the Worker's ConnectGateway with the real SignIn
// objects, the test seam's fixture login server and the hub's one return address from wrangler.hub.test.jsonc
// (CONNECT_REDIRECT_URI, and our ID page named from it). The whole flow, each refusal and the plants are oauth/flow.test.ts's (plain Node, same code).
import { exports } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import type { CallerScope, HubResult } from '../index/contract'
import { endpointBaseOf, issuerOf } from '../../test/upstreams/mcp/as'
import { HOSTS } from '../../test/upstreams/mcp/wire'

const server: CallerScope = { kind: 'server', job: 'test', requestId: 'req-o1a' }
type Method = (scope: CallerScope, req?: unknown) => Promise<HubResult<unknown>>
const connect = (exports as unknown as Record<'ConnectGateway', Record<string, Method>>).ConnectGateway
const firstAdmin = { memberId: 'mem_test_o1a' }
const admin = { memberId: 'mem_test_o1a_admin' }
const MODERN = `https://${HOSTS.modern}`
// A server with our ID page and no registration, so the client is the page (one that offers registration gets that first).
const P = 'cimd-only'
const iu = new URL(issuerOf(P))
const destinations = {
  mcp: `${MODERN}/as/${P}/mcp`,
  metadata: [`${MODERN}/.well-known/oauth-protected-resource/as/${P}/mcp`, `${iu.origin}/.well-known/oauth-authorization-server${iu.pathname}`],
  issuer: issuerOf(P),
  authorize: `${endpointBaseOf(P)}/authorize`,
  token: `${endpointBaseOf(P)}/token`,
  registration: null,
  revoke: `${endpointBaseOf(P)}/revoke`,
}

describe('a connection\'s sign-in starts through the gateway', () => {
  it('the authorize address is the binding\'s, the return address the hub\'s one, the client our ID page', async () => {
    const prepared = await connect.prepareConnection!(server, { actor: firstAdmin, slug: 'wksignin', binding: { transport: 'https', path: 'signin', destinations, settings: {} } })
    expect(prepared).toMatchObject({ ok: true, value: { state: 'waiting_signin' } })
    const byFirst = await connect.startConnectionSignIn!(server, { actor: firstAdmin, accountId: 'mcp:wksignin' })
    expect(byFirst, JSON.stringify(byFirst)).toMatchObject({ ok: true, value: { host: HOSTS.login } })
    const u = new URL((byFirst as { ok: true; value: { authorizeUrl: string } }).value.authorizeUrl)
    expect(`${u.origin}${u.pathname}`).toBe(destinations.authorize)
    expect(u.searchParams.get('redirect_uri')).toBe('https://brand.example.com/api/connect/callback')
    expect(u.searchParams.get('client_id')).toBe('https://brand.example.com/oauth/client.json')
    expect(u.searchParams.get('resource')).toBe(destinations.mcp)
    const byAdmin = await connect.startConnectionSignIn!(server, { actor: admin, accountId: 'mcp:wksignin' })
    expect(new URL((byAdmin as { ok: true; value: { authorizeUrl: string } }).value.authorizeUrl).searchParams.get('redirect_uri')).toBe('https://brand.example.com/api/connect/callback')
    expect(await connect.removeConnection!(server, { actor: firstAdmin, accountId: 'mcp:wksignin' })).toMatchObject({ ok: true })
  })
})

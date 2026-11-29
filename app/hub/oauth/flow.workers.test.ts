// Stage 1 M4-O1a in workerd (N40): a connection's sign-in starts through the Worker's ConnectGateway with the real SignIn
// objects, the test seam's fixture login server and the hub's own two return addresses from wrangler.hub.test.jsonc
// (CONNECT_REDIRECT_URI for the Inhouse team, CONNECT_REDIRECT_URI_BRAND for an Admin, and our ID page named from the
// brand's). The whole flow, each refusal and the plants are oauth/flow.test.ts's (plain Node, same code).
import { exports } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import type { CallerScope, HubResult } from '../index/contract'
import { endpointBaseOf, issuerOf } from '../../test/upstreams/mcp/as'
import { HOSTS } from '../../test/upstreams/mcp/wire'

const server: CallerScope = { kind: 'server', job: 'test', requestId: 'req-o1a' }
type Method = (scope: CallerScope, req?: unknown) => Promise<HubResult<unknown>>
const connect = (exports as unknown as Record<'ConnectGateway', Record<string, Method>>).ConnectGateway
const inhouse = { kind: 'inhouse', memberId: 'mem_test_o1a' }
const admin = { kind: 'admin', memberId: 'mem_test_o1a_admin' }
const MODERN = `https://${HOSTS.modern}`
const iu = new URL(issuerOf('std'))
const destinations = {
  mcp: `${MODERN}/as/std/mcp`,
  metadata: [`${MODERN}/.well-known/oauth-protected-resource/as/std/mcp`, `${iu.origin}/.well-known/oauth-authorization-server${iu.pathname}`],
  issuer: issuerOf('std'),
  authorize: `${endpointBaseOf('std')}/authorize`,
  token: `${endpointBaseOf('std')}/token`,
  registration: `${endpointBaseOf('std')}/register`,
  revoke: `${endpointBaseOf('std')}/revoke`,
}

describe('a connection\'s sign-in starts through the gateway', () => {
  it('the authorize address is the binding\'s, the return address the hub\'s own by actor, the client our ID page', async () => {
    const prepared = await connect.prepareConnection!(server, { actor: inhouse, slug: 'wksignin', adminMaySignIn: true, binding: { transport: 'https', path: 'signin', destinations, settings: {} } })
    expect(prepared).toMatchObject({ ok: true, value: { state: 'waiting_signin' } })
    const byInhouse = await connect.startConnectionSignIn!(server, { actor: inhouse, accountId: 'mcp:wksignin' })
    expect(byInhouse, JSON.stringify(byInhouse)).toMatchObject({ ok: true, value: { host: HOSTS.login } })
    const u = new URL((byInhouse as { ok: true; value: { authorizeUrl: string } }).value.authorizeUrl)
    expect(`${u.origin}${u.pathname}`).toBe(destinations.authorize)
    expect(u.searchParams.get('redirect_uri')).toBe('https://inhouse.example.com/api/connect/callback')
    expect(u.searchParams.get('client_id')).toBe('https://brand.example.com/oauth/client.json')
    expect(u.searchParams.get('resource')).toBe(destinations.mcp)
    const byAdmin = await connect.startConnectionSignIn!(server, { actor: admin, accountId: 'mcp:wksignin' })
    expect(new URL((byAdmin as { ok: true; value: { authorizeUrl: string } }).value.authorizeUrl).searchParams.get('redirect_uri')).toBe('https://brand.example.com/api/connect/callback')
    expect(await connect.removeConnection!(server, { actor: inhouse, accountId: 'mcp:wksignin' })).toMatchObject({ ok: true })
  })
})

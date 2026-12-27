// The login fixture (app/test/upstreams/mcp/as.ts): a clean sign-in round trip as basic/authorization (2026-07-28)
// lays it out, the client sources (client-registration), the `iss` table, and one plant per row of E1 to E12 and F1 to
// F4 (the connect plan's sections 6.3 and 7). The fixture only plants; how the hub reacts is M4-O1a's, M4-O2's and
// M4-O3's to prove.
import { beforeEach, describe, expect, it } from 'vitest'
import { FIXTURE_REDIRECT_URIS, pkcePair } from '../../../test/upstreams/mcp/as'
import type { McpFixtures } from '../../../test/upstreams/mcp/index'
import { CLIENT_DOC_URL, fixtures, modern, MODERN, rpcOf } from './kit'

let fx: McpFixtures
beforeEach(() => {
  fx = fixtures()
})

const meta = async (url: string) => fx.fetch(new Request(url))

describe('a clean sign-in round trip (basic/authorization "Authorization Flow Steps")', () => {
  it('401, resource metadata, login metadata, our ID document fetched, the code with state and iss, the token, then the call', async () => {
    // 1. The MCP request without a token: 401 and where the metadata is.
    const first = await modern(fx, `${MODERN}/mcp`, 'tools/list')
    expect(first.status).toBe(401)
    const prmUrl = /resource_metadata="([^"]+)"/.exec(first.headers.get('WWW-Authenticate')!)![1]!
    // 2. The protected resource metadata names the resource (our endpoint) and one login server.
    const prm = (await (await meta(prmUrl)).json()) as { resource: string; authorization_servers: string[] }
    expect(prm.resource).toBe(`${MODERN}/mcp`)
    // 3. RFC 8414 path insertion for an issuer with a path; the document's issuer equals the one the address was built from.
    const issuer = prm.authorization_servers[0]!
    const asUrl = new URL(issuer)
    const doc = (await (await meta(`${asUrl.origin}/.well-known/oauth-authorization-server${asUrl.pathname}`)).json()) as Record<string, unknown>
    expect(doc).toMatchObject({ issuer, client_id_metadata_document_supported: true, authorization_response_iss_parameter_supported: true, code_challenge_methods_supported: ['S256'] })
    // 4. Authorize with our ID document as the client: the login server really fetches it and checks it.
    const { verifier, challenge } = await pkcePair('round-trip')
    const redirect = FIXTURE_REDIRECT_URIS[0]
    const q = new URLSearchParams({ response_type: 'code', client_id: CLIENT_DOC_URL, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: 'S256', state: 'st-1', scope: 'notes:read', resource: prm.resource })
    const back = await fx.fetch(new Request(`${doc.authorization_endpoint}?${q}`))
    expect(back.status).toBe(302)
    expect(fx.as.clientDocFetches).toEqual([{ url: CLIENT_DOC_URL, outcome: 'ok' }])
    const cb = new URL(back.headers.get('Location')!)
    expect(`${cb.origin}${cb.pathname}`).toBe(redirect)
    expect(cb.searchParams.get('state')).toBe('st-1')
    // RFC 9207: iss present, byte-equal to the recorded issuer.
    expect(cb.searchParams.get('iss')).toBe(issuer)
    // 5. The code exchange: PKCE verifier and the same resource.
    const tok = await fx.fetch(new Request(doc.token_endpoint as string, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code: cb.searchParams.get('code')!, redirect_uri: redirect, code_verifier: verifier, client_id: CLIENT_DOC_URL, resource: prm.resource }) }))
    expect(tok.status).toBe(200)
    expect(tok.headers.get('Cache-Control')).toBe('no-store')
    const t = (await tok.json()) as { access_token: string; token_type: string; scope: string; refresh_token: string }
    expect(t).toMatchObject({ token_type: 'Bearer', scope: 'notes:read' })
    // 6. The MCP request with the token works.
    const list = await modern(fx, `${MODERN}/mcp`, 'tools/list', {}, { headers: { Authorization: `Bearer ${t.access_token}` } })
    expect(list.status).toBe(200)
    expect((await rpcOf(list)).result!.cacheScope).toBe('private')
    // The code is single use (OAuth 2.1 section 4.1.3).
    const again = await fx.fetch(new Request(doc.token_endpoint as string, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code: cb.searchParams.get('code')!, redirect_uri: redirect, code_verifier: verifier, client_id: CLIENT_DOC_URL, resource: prm.resource }) }))
    expect(again.status).toBe(400)
    // The log never carried the token's value, only its kind.
    expect(JSON.stringify(fx.log.entries)).not.toContain(t.access_token)
    expect(fx.log.entries.at(-2)).toMatchObject({ path: '/mcp', credential: 'bearer', status: 200 })
  })
})

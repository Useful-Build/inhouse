// The catalog servers' sign-in edges, hub half, over the fixture login server (oauth/testing/flow-kit.ts). What the
// catalog's live metadata showed, each as a fixture: an issuer with a path (Airtable, Stripe), a resource spelled other
// than our normalised endpoint, a login server that lists plain PKCE (Canva), and a registration the login server no
// longer takes. Ways it could go wrong: the root metadata address read for a pathed issuer; our own spelling of the
// resource sent; plain PKCE sent or a plain-only server signed in to; a stale registration kept forever, or an Admin's
// own app dropped with it.
import { describe, expect, it } from 'vitest'
import { endpointBaseOf, FIXTURE_APP, issuerOf } from '../../test/upstreams/mcp/as'
import { HOSTS } from '../../test/upstreams/mcp/wire'
import { parseKeyRing } from '../crypto/keyring'
import { MODERN } from '../testing/fixtures/kit'
import { storedClients } from './flow'
import { authorize, codeOf, complete, guardConsole, prep, raw, refusedWith, signIn, signinDestinations, start, started, storeApp, world } from './testing/flow-kit'

guardConsole()

describe('the catalog\'s sign-in edges (Stripe, Airtable, Canva)', () => {
  it('an issuer with a path: its metadata is read at the path-inserted address, and the sign-in completes', async () => {
    const { w, fx } = world()
    const id = await prep(w, 'pathed', signinDestinations('pathed'))
    expect(issuerOf('pathed')).toBe(`https://${HOSTS.login}/pathed/oauth2/v1`)
    await signIn(w, fx, id)
    // Signed in, it is still untrusted (the leak guard is on) until an Admin marks it trusted: catalog connections included.
    expect(raw(w, id).trusted).toBe(false)
    const metadataReads = fx.log.entries.filter(e => e.host === HOSTS.login && e.path.includes('/.well-known/')).map(e => e.path)
    expect(metadataReads).toContain('/.well-known/oauth-authorization-server/pathed/oauth2/v1')
    expect(metadataReads).not.toContain('/.well-known/oauth-authorization-server')
  })

  it('`resource` is the resource metadata\'s own string on the authorize and token requests, never our normalised endpoint', async () => {
    const { w, fx } = world()
    const spelled = `https://${HOSTS.modern}:443/spelled/mcp`
    const sentResources: (string | null)[] = []
    const base = fx.fetch
    w.upstream = async req => {
      if (req.method === 'POST' && req.url === `${endpointBaseOf('std')}/token`) sentResources.push(new URLSearchParams(await req.clone().text()).get('resource'))
      return base(req)
    }
    const id = await prep(w, 'spelled', signinDestinations('std', { mcp: `${MODERN}/spelled/mcp`, metadata: [`${MODERN}/.well-known/oauth-protected-resource/spelled/mcp`, `https://${HOSTS.login}/.well-known/oauth-authorization-server/std`] }))
    const s = started(await start(w, id))
    expect(new URL(s.authorizeUrl).searchParams.get('resource')).toBe(spelled)
    const cb = await authorize(fx, s.authorizeUrl)
    expect(await complete(w, id, cb)).toEqual({ ok: true, value: { accountId: id } })
    expect(sentResources).toEqual([spelled])
    // Control: the endpoint itself, in its one spelling, is not what was sent.
    expect(spelled).not.toBe(`${MODERN}/spelled/mcp`)
  })

  it('PKCE: a login server that lists plain alone gets no sign-in; one that lists plain before S256 gets S256', async () => {
    const { w, fx } = world()
    const plain = await prep(w, 'pkceplain', signinDestinations('pkce-plain'))
    const before = raw(w, plain)
    expect(refusedWith(await start(w, plain))).toBe('metadata_unreadable')
    expect(raw(w, plain)).toEqual(before)
    const both = await prep(w, 'pkceboth', signinDestinations('pkce-both'))
    const s = started(await start(w, both))
    expect(new URL(s.authorizeUrl).searchParams.get('code_challenge_method')).toBe('S256')
    const cb = await authorize(fx, s.authorizeUrl)
    expect(await complete(w, both, cb)).toEqual({ ok: true, value: { accountId: both } })
  })

  it('`invalid_client` at the token endpoint for a saved registration: the registration is dropped, and the next sign-in registers again and completes', async () => {
    const { w, fx } = world()
    const id = await prep(w, 'regstale', signinDestinations('reg-only'))
    await signIn(w, fx, id)
    expect(fx.as.registrations).toHaveLength(1)
    // The login server no longer takes the registration's secret; the authorize endpoint still knows the client.
    fx.as.forgetRegistrations('reg-only')
    const stale = started(await start(w, id))
    const first = new URL(stale.authorizeUrl).searchParams.get('client_id')
    expect(codeOf(await complete(w, id, await authorize(fx, stale.authorizeUrl)))).toBe('client_fault')
    expect(fx.as.tokenRequests.at(-1)).toMatchObject({ grant: 'authorization_code', outcome: 'invalid_client' })
    const ring = await parseKeyRing(w.ringJson)
    if (!ring.ok) throw new Error('ring')
    expect((await storedClients(ring.ring, raw(w, id)))?.registered).toBeNull()
    // Register again: a new client, and the sign-in completes on it.
    const again = started(await start(w, id))
    expect(fx.as.registrations).toHaveLength(2)
    expect(new URL(again.authorizeUrl).searchParams.get('client_id')).not.toBe(first)
    expect(await complete(w, id, await authorize(fx, again.authorizeUrl))).toEqual({ ok: true, value: { accountId: id } })
  })

  it('`invalid_client` for the app an Admin registered keeps that app: only a registration of ours is ever dropped', async () => {
    const { w, fx } = world()
    // Registration is refused there, so the app is the client; its secret is one the login server doesn't take.
    const id = await prep(w, 'appfault', signinDestinations('reg-refused'))
    await storeApp(w, id, { clientId: FIXTURE_APP.clientId, clientSecret: 'test-only-wrong-secret' })
    const before = raw(w, id).client
    const s = started(await start(w, id))
    expect(codeOf(await complete(w, id, await authorize(fx, s.authorizeUrl)))).toBe('client_fault')
    expect(raw(w, id).client).toEqual(before)
  })
})

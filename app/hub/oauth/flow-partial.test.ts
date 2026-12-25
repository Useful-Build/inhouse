// A connection's sign-in (oauth/flow.ts) at a server whose challenge doesn't describe it in full: no resource metadata
// (the login server found at the endpoint's origin, no `resource` sent), resource metadata that appears after a binding
// confirmed none, and a resource spelled as a same-origin prefix of the endpoint. And
// at one whose addresses aren't one login server's. Over real connection objects and the
// fixture login server, in plain Node; what was sent is read from the fixtures' request log and the login server's logs.
import { describe, expect, it } from 'vitest'
import { HOSTS } from '../../test/upstreams/mcp/wire'
import { firstAdmin } from '../connections/testing/kit'
import { fixtures, LOGIN, MODERN } from '../testing/fixtures/kit'
import { authorize, codeOf, complete, guardConsole, prep, raw, refusedWith, signIn, signinDestinations, start, started, world } from './testing/flow-kit'

guardConsole()

describe('a server the challenge doesn\'t describe in full', () => {
  it('no resource metadata: detect finds the login server at the endpoint\'s origin, and the sign-in starts there with no resource sent, end to end', async () => {
    const { w, fx } = world()
    const url = `https://${HOSTS.originLogin}/mcp`
    const found = await w.deps().hooks.detectConnection({ deps: w.deps() }, { actor: firstAdmin, url })
    expect(found.ok && found.value.outcome, JSON.stringify(found)).toBe('signin')
    if (!found.ok) return
    const id = await prep(w, 'origin', found.value.destinations)
    const afterDetect = fx.log.seq
    const s = started(await start(w, id))
    expect(s.host).toBe(HOSTS.originLogin)
    const u = new URL(s.authorizeUrl)
    expect(`${u.origin}${u.pathname}`).toBe(`https://${HOSTS.originLogin}/origin/authorize`)
    // No resource metadata names a resource, so none is sent (the SDK's rule); the token is bound to none.
    expect(u.searchParams.has('resource')).toBe(false)
    const cb = await authorize(fx, s.authorizeUrl)
    expect(await complete(w, id, cb)).toEqual({ ok: true, value: { accountId: id } })
    expect(raw(w, id).state).toBe('needs_review')
    // The origin's login server offers registration, which comes before our ID page: a registered client's secret.
    expect(fx.as.tokenRequests).toEqual([{ profile: 'origin', grant: 'authorization_code', authMethod: 'client_secret_post', resourceSent: false, outcome: 'ok' }])
    // The sign-in read the origin's login-server document, and no resource metadata address (detect already looked).
    const read = fx.log.entries.filter(e => e.method === 'GET' && e.seq > afterDetect && e.path.startsWith('/.well-known/')).map(e => e.path)
    expect(read).toContain('/.well-known/oauth-authorization-server')
    expect(read.filter(p => p.startsWith('/.well-known/oauth-protected-resource'))).toEqual([])
  })

  it('a binding whose resource metadata now appears where none was confirmed refuses the start: signin_changed', async () => {
    const { w } = world()
    // Confirmed as "no resource metadata" (the origin's document alone), at an endpoint whose challenge names some.
    const id = await prep(w, 'flipped', signinDestinations('std', { metadata: [`${MODERN}/.well-known/oauth-authorization-server`] }))
    expect(refusedWith(await start(w, id))).toBe('signin_changed')
  })

  it('a resource that is a same-origin prefix of the endpoint is taken, and sent exactly as the metadata spells it', async () => {
    const { w } = world()
    const id = await prep(w, 'spelledp', signinDestinations('std', { mcp: `${MODERN}/spelled/mcp`, metadata: [`${MODERN}/.well-known/oauth-protected-resource/spelled/mcp`, `${LOGIN}/.well-known/oauth-authorization-server/std`] }))
    const u = new URL(started(await start(w, id)).authorizeUrl)
    expect(u.searchParams.get('resource')).toBe(`https://${HOSTS.modern}:443/spelled/mcp`)
  })
})

describe('whose login server a stored connection names', () => {
  it('a connection set up with a known vendor\'s sign-in page and another host\'s token address doesn\'t start: nothing is sent', async () => {
    const fx = fixtures()
    const page = 'https://mcp.notion.com/authorize'
    const sent: string[] = []
    // The login server's document says the same as the connection, so only whose addresses they are can refuse it.
    const through = async (req: Request): Promise<Response> => {
      sent.push(req.url)
      const res = await fx.fetch(req)
      if (!new URL(req.url).pathname.startsWith('/.well-known/oauth-authorization-server')) return res
      return Response.json({ ...((await res.json()) as object), authorization_endpoint: page })
    }
    const { w } = world({ ...fx, fetch: through })
    const id = await prep(w, 'mixed', signinDestinations('std', { authorize: page }))
    sent.length = 0
    expect(refusedWith(await start(w, id))).toBe('metadata_mismatch')
    expect(sent).toEqual([])
  })

  it('a login set up with such addresses isn\'t renewed: nothing is sent, and the person signs in again', async () => {
    const { w, fx } = world()
    const id = await prep(w, 'renewed', signinDestinations('std'))
    await signIn(w, fx, id)
    const r = raw(w, id)
    if (r.binding.transport !== 'https' || r.binding.destinations === null) throw new Error('binding')
    const { destinations } = r.binding
    w.store(id).put('record', { ...r, binding: { ...r.binding, destinations: { ...destinations, authorize: 'https://mcp.notion.com/authorize' } } })
    w.clock.ms += 2 * 3600_000
    fx.setClock(w.clock.ms)
    const before = fx.log.seq
    expect(codeOf(await w.core(id).connectionCall(id, { kind: 'list' }))).toBe('credentials_rejected')
    expect(fx.log.entries.filter(e => e.seq > before && e.host === HOSTS.login)).toEqual([])
    expect(fx.as.tokenRequests.filter(t => t.grant === 'refresh_token')).toEqual([])
    expect(raw(w, id)).toMatchObject({ state: 'sign_in_again', token: null, refresh: null })
  })

  it('a login for a tool of the brand\'s own at an account many tools take is renewed as it was made', async () => {
    for (const [slug, host] of [['airtablelike', 'airtable.com'], ['slacklike', 'slack.com'], ['mailchimplike', 'oauth.mailchimp.com'], ['higgsfieldlike', 'higgsfield.ai'], ['microsoftlike', 'login.microsoftonline.com'], ['githublike', 'github.com']] as const) {
      const { w, fx } = world()
      const id = await prep(w, slug, signinDestinations('std'))
      await signIn(w, fx, id)
      const r = raw(w, id)
      if (r.binding.transport !== 'https' || r.binding.destinations === null) throw new Error('binding')
      const { destinations } = r.binding
      const token = new URL(destinations.token!)
      token.host = host
      w.store(id).put('record', { ...r, binding: { ...r.binding, destinations: { ...destinations, authorize: `https://${host}/authorize`, token: token.href } } })
      // The account's token address, answered by the fixture login server.
      const base = fx.fetch
      w.upstream = async req => (new URL(req.url).host === host ? base(new Request(req.url.replace(host, HOSTS.login), req)) : base(req))
      w.clock.ms += 2 * 3600_000
      fx.setClock(w.clock.ms)
      expect(codeOf(await w.core(id).connectionCall(id, { kind: 'list' })), host).toBe('ok')
      expect(fx.as.tokenRequests.filter(t => t.grant === 'refresh_token').map(t => t.outcome), host).toEqual(['ok'])
      expect(raw(w, id).state, host).not.toBe('sign_in_again')
    }
  })
})

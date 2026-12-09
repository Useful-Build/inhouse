// A connection's sign-in (oauth/flow.ts) at a server whose challenge doesn't describe it in full: no resource metadata
// (the login server found at the endpoint's origin, no `resource` sent), resource metadata that appears after a binding
// confirmed none, and a resource spelled as a same-origin prefix of the endpoint. Over real connection objects and the
// fixture login server, in plain Node; what was sent is read from the fixtures' request log and the login server's logs.
import { describe, expect, it } from 'vitest'
import { HOSTS } from '../../test/upstreams/mcp/wire'
import { firstAdmin } from '../connections/testing/kit'
import { LOGIN, MODERN } from '../testing/fixtures/kit'
import { authorize, complete, guardConsole, prep, raw, refusedWith, signinDestinations, start, started, world } from './testing/flow-kit'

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

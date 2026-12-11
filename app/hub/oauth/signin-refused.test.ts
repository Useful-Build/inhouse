// A refused sign-in, hub half (oauth/flow.ts): what a connection keeps when the login server's answer is refused. The
// control in each test is the same connection with a sign-in that works.
import { describe, expect, it, vi } from 'vitest'
import { issuerOf } from '../../test/upstreams/mcp/as'
import { listConnectionTools } from '../connections/gateway'
import { firstAdmin, server } from '../connections/testing/kit'
import { authorize, complete, guardConsole, prep, raw, refusedWith, signIn, signinDestinations, start, started, world } from './testing/flow-kit'

guardConsole()

// The plain-Node build leaves the fixtures' manifests out (`__INHOUSE_HUB_TEST__` is false here); read them as the test
// bundle does.
vi.mock('../connectors/mcp/manifests/index', async importOriginal => {
  const real = await importOriginal<typeof import('../connectors/mcp/manifests/index')>()
  const { FIXTURE_MANIFESTS } = await import('../connectors/mcp/manifests/fixtures')
  return { ...real, loadManifests: async () => [...real.MANIFESTS, ...FIXTURE_MANIFESTS] }
})

describe('a refused sign-in', () => {
  it('a refused sign-in on a connection with no login is kept as its last error, and the same connection stays waiting', async () => {
    const { w, fx } = world()
    // The login server's error reply.
    const id = await prep(w, 'refusedreply', signinDestinations('std'))
    const s = new URL(started(await start(w, id)).authorizeUrl)
    expect(raw(w, id).lastError).toBeNull()
    expect(await w.core(id).failConnect({ state: s.searchParams.get('state')!, memberId: firstAdmin.memberId, iss: [issuerOf('std')] })).toEqual({ ok: true, value: { accountId: id } })
    expect(raw(w, id)).toMatchObject({ state: 'waiting_signin', token: null, lastError: { code: 'connect_refused' } })
    // The refusal is no failed list: the tools answer is what it was before (no tools yet), never that failure.
    expect(await listConnectionTools(w.deps(), server, { actor: firstAdmin, accountId: id })).toMatchObject({ ok: true, value: { tools: [] } })
    // A token the product can't use (DPoP), refused at the return.
    const id2 = await prep(w, 'refuseddpop', signinDestinations('e2-dpop'))
    const cb = await authorize(fx, started(await start(w, id2)).authorizeUrl)
    expect(refusedWith(await complete(w, id2, cb))).toBe('signin_refused')
    expect(raw(w, id2)).toMatchObject({ state: 'waiting_signin', token: null, lastError: { code: 'connect_refused' } })
    // A wrong iss is a refused sign-in too.
    const id3 = await prep(w, 'refusediss', signinDestinations('std'))
    const s3 = new URL(started(await start(w, id3)).authorizeUrl)
    expect(refusedWith(await w.core(id3).failConnect({ state: s3.searchParams.get('state')!, memberId: firstAdmin.memberId, iss: ['https://other.example'] }))).toBe('issuer_mismatch')
    expect(raw(w, id3).lastError).toMatchObject({ code: 'connect_refused' })
  })

  it('a refused sign-in over a login that works leaves it as it was, and a clean sign-in clears the refusal', async () => {
    const { w, fx } = world()
    const id = await prep(w, 'refusedlive', signinDestinations('std'))
    await signIn(w, fx, id)
    expect(raw(w, id).lastError).toBeNull()
    const s = new URL(started(await start(w, id)).authorizeUrl)
    await w.core(id).failConnect({ state: s.searchParams.get('state')!, memberId: firstAdmin.memberId, iss: [issuerOf('std')] })
    expect(raw(w, id).lastError).toBeNull()
    // Control: with no login, the refusal is kept, then a sign-in that works clears it.
    const id2 = await prep(w, 'refusedthenok', signinDestinations('std'))
    const s2 = new URL(started(await start(w, id2)).authorizeUrl)
    await w.core(id2).failConnect({ state: s2.searchParams.get('state')!, memberId: firstAdmin.memberId, iss: [issuerOf('std')] })
    expect(raw(w, id2).lastError).not.toBeNull()
    await signIn(w, fx, id2)
    expect(raw(w, id2)).toMatchObject({ lastError: null })
    expect(raw(w, id2).token).not.toBeNull()
  })
})

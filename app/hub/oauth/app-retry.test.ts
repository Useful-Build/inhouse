// A hand-registered app the login server turns away at the code exchange, then fixed by an Admin, over the fixture login
// server in plain Node (a login server with no registration and no ID page, as GitHub's is). Ways it can fail, written first:
//  1. the refused app is kept in a way the next sign-in uses again, so pasting a new one never helps;
//  2. a new app is refused while the connection still waits for its sign-in after the refusal;
//  3. the refused sign-in marks the connection as anything but waiting for a sign-in (it holds no login).
import { describe, expect, it } from 'vitest'
import { FIXTURE_APP } from '../../test/upstreams/mcp/as'
import { setConnectionCredential } from '../connections/gateway'
import { firstAdmin, server } from '../connections/testing/kit'
import { authorize, complete, guardConsole, prep, raw, signinDestinations, start, started, world } from './testing/flow-kit'

guardConsole()

/** Route 166's hub half for the app, through the gateway (its parse and its actor rules). */
const giveApp = (w: ReturnType<typeof world>['w'], accountId: string, clientSecret: string) =>
  setConnectionCredential(w.deps(), server, { actor: firstAdmin, accountId, credential: { kind: 'client', clientId: FIXTURE_APP.clientId, clientSecret } })

describe('a registered app the login server refused', () => {
  it('is replaced by the next one an Admin pastes, and that one signs in', async () => {
    const { w, fx } = world()
    const id = await prep(w, 'forge', signinDestinations('noreg'))
    expect(await giveApp(w, id, 'wrong-secret-a1')).toEqual({ ok: true, value: { state: 'waiting_signin' } })

    // The person signs in, and the code exchange is refused: the secret doesn't match the app.
    const first = started(await start(w, id))
    const refused = await complete(w, id, await authorize(fx, first.authorizeUrl))
    expect(refused).toMatchObject({ ok: false, error: { code: 'client_fault' } })
    expect(fx.as.tokenRequests.at(-1)).toMatchObject({ outcome: 'invalid_client' })
    expect(raw(w, id)).toMatchObject({ state: 'waiting_signin', token: null, lastError: { code: 'client_fault' } })

    // The connection still waits for its sign-in, so a new app is taken, and the next sign-in uses it.
    expect(await giveApp(w, id, FIXTURE_APP.clientSecret)).toEqual({ ok: true, value: { state: 'waiting_signin' } })
    const second = started(await start(w, id))
    const done = await complete(w, id, await authorize(fx, second.authorizeUrl))
    expect(done, JSON.stringify(done)).toEqual({ ok: true, value: { accountId: id } })
    expect(fx.as.tokenRequests.at(-1)).toMatchObject({ outcome: 'ok' })
    expect(raw(w, id).token).not.toBeNull()
  })
})

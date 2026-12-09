// Route 34 (p3-design sections 3 and 4.10) through the whole /api/* path (server/api.ts) with the real sign-in, a local
// key set, in-memory auth stores, the real routes and matrix, and the real BrandAgent holding real sockets. Expected
// statuses and codes are literals. Ways it can fail, written down first:
//  1. an upgrade without a valid sign-in, or from another origin, gets a socket (must be 401, 403 `bad_origin`);
//  2. a plain GET answers 2xx (the route only upgrades) or reaches the object;
//  3. a principal header the browser sent reaches the object (a socket for someone else's runs);
//  4. a version this build doesn't speak streams anything (must close `4409`);
//  5. an upgrade on any host but the app's gets a socket, or reaches a store (must be 401 first);
//  6. an Admin's socket follows a run that isn't theirs (a Member's, another Admin's or a routine's, owned by the routine
//     principal), or is refused differently from a Member's;
//  7. the heartbeat's ping gets no answer from the real object (every tab would then take its socket for dead and open a
//     new one every 35 seconds), or reaches the object's own message handler (waking it for nothing).
import { runInDurableObject } from 'cloudflare:test'
import { env as baseEnv } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { api } from '../api.ts'
import type { ApiParts } from '../api.ts'
import { routes } from '../routes.ts'
import { accessMatrix } from '../access-matrix.ts'
import { authenticate, checkAccess, checkOrigin } from '../auth/index.ts'
import { mintPerson } from '../auth/test-issuer-mint.ts'
import { BRAND, OTHER_HOST, TEAM, authEnv, fakeStores, issuer } from '../testing/auth-fixtures.ts'
import type { Issuer } from '../testing/auth-fixtures.ts'
import { brandAgent } from '../do/brand-agent/client.ts'
import { PRINCIPAL_HEADER } from '../do/brand-agent/sockets.ts'
import { SOCKET_PING, SOCKET_PONG } from '../../shared/contract/keys.ts'

let good: Issuer
beforeAll(async () => { good = await issuer() })
const ctx = { waitUntil: () => {}, passThroughOnException: () => {}, props: {} } as unknown as ExecutionContext

function setup() {
  const s = fakeStores({ people: { member: { role: 'member' }, admin: { role: 'admin' }, admin2: { role: 'admin' } } })
  const parts: ApiParts = {
    authenticate: (r, e, st, n, id) => authenticate(r, e, st, n, id, good.keys),
    checkOrigin, checkAccess, stores: () => s.stores, routes, accessMatrix, changed: async () => {},
  }
  const env = { ...baseEnv, ...authEnv() } as Env
  const call = (origin: string, path: string, headers: Record<string, string>) =>
    api(parts, new Request(`${origin}${path}`, { headers }), env, ctx, 'req-sock')
  return { call, calls: s.calls }
}
const jwt = (who: 'member' | 'admin' | 'admin2') =>
  mintPerson({ key: good.key.privateJwk, iss: TEAM, aud: BRAND.aud, sub: who, email: `${who}@example.test` })
const upgrade = { Upgrade: 'websocket' }
const quiet = () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
}

/** The next message or close on a client socket. */
function next(ws: WebSocket): Promise<{ message: unknown } | { close: number }> {
  return new Promise(resolve => {
    const onMessage = (e: MessageEvent) => { done(); resolve({ message: JSON.parse(e.data as string) }) }
    const onClose = (e: CloseEvent) => { done(); resolve({ close: e.code }) }
    const done = () => { ws.removeEventListener('message', onMessage); ws.removeEventListener('close', onClose) }
    ws.addEventListener('message', onMessage)
    ws.addEventListener('close', onClose)
  })
}

describe('route 34 (4.10)', () => {
  it('an upgrade without a sign-in is 401; from another origin 403 bad_origin; a plain GET 400', async () => {
    quiet()
    const { call } = setup()
    expect((await call(BRAND.origin, '/api/socket?v=1', { ...upgrade, Origin: BRAND.origin })).status).toBe(401)
    const res = await call(BRAND.origin, '/api/socket?v=1', { ...upgrade, Origin: 'https://elsewhere.example.test', 'Cf-Access-Jwt-Assertion': await jwt('member') })
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: { code: 'forbidden', reason: 'bad_origin' } })
    const plain = await call(BRAND.origin, '/api/socket?v=1', { Origin: BRAND.origin, 'Cf-Access-Jwt-Assertion': await jwt('member') })
    expect(plain.status).toBe(400)
    vi.restoreAllMocks()
  })

  it('a signed-in upgrade needs the exact Origin and, when sent, Sec-Fetch-Site same-origin: anything else is 403 bad_origin', async () => {
    quiet()
    const { call } = setup()
    const signedIn = { ...upgrade, 'Cf-Access-Jwt-Assertion': await jwt('member') }
    for (const headers of [
      signedIn,
      { ...signedIn, Origin: OTHER_HOST },
      { ...signedIn, Origin: `${BRAND.origin}/` },
      { ...signedIn, Origin: BRAND.origin, 'Sec-Fetch-Site': 'cross-site' },
      { ...signedIn, Origin: BRAND.origin, 'Sec-Fetch-Site': 'same-site' },
    ]) {
      const res = await call(BRAND.origin, '/api/socket?v=1', headers)
      expect(res.status, JSON.stringify(headers)).toBe(403)
      expect(await res.json()).toEqual({ error: { code: 'forbidden', reason: 'bad_origin' } })
    }
    const ok = await call(BRAND.origin, '/api/socket?v=1', { ...signedIn, Origin: BRAND.origin, 'Sec-Fetch-Site': 'same-origin' })
    expect(ok.status).toBe(101)
    ok.webSocket!.accept()
    ok.webSocket!.close(1000)
    vi.restoreAllMocks()
  })

  it('a member gets a socket; a principal header the browser sent never reaches the object', async () => {
    const runId = 'r_SpoofSpoofSpoofSpoof01'
    await runInDurableObject(brandAgent(baseEnv), async (_i, state) => {
      state.storage.sql.exec("INSERT OR IGNORE INTO runs (run_id, chat_id, owner_id, state, last_seq, started_at_ms) VALUES (?, 'c_spoof', 'm_spoofed', 'ended', 0, 0)", runId)
    })
    const spoof = JSON.stringify({ kind: 'person', memberId: 'm_spoofed', role: 'member', expMs: Date.now() + 3_600_000 })
    const { call } = setup()
    const res = await call(BRAND.origin, '/api/socket?v=1', { ...upgrade, Origin: BRAND.origin, 'Cf-Access-Jwt-Assertion': await jwt('member'), [PRINCIPAL_HEADER]: spoof })
    expect(res.status).toBe(101)
    const ws = res.webSocket!
    ws.accept()
    const answer = next(ws)
    ws.send(JSON.stringify({ type: 'attach', runId, fromSeq: 0 }))
    expect(await answer, 'the socket is m_member\'s, not the spoofed one').toEqual({ message: { type: 'refused', runId, code: 'not_found' } })
    ws.close(1000)
  })

  it("the heartbeat's ping is answered pong by the runtime, and never reaches the object's message handler", async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { call } = setup()
    const res = await call(BRAND.origin, '/api/socket?v=1', { ...upgrade, Origin: BRAND.origin, 'Cf-Access-Jwt-Assertion': await jwt('member') })
    expect(res.status).toBe(101)
    const ws = res.webSocket!
    ws.accept()
    const heard: unknown[] = []
    const two = new Promise<void>(resolve => ws.addEventListener('message', e => { heard.push(e.data); if (heard.length === 2) resolve() }))
    ws.send(SOCKET_PING)
    // A socket's messages are handled in order: this refusal comes after whatever the ping did.
    const runId = 'r_NoSuchRunNoSuchRun0001'
    ws.send(JSON.stringify({ type: 'attach', runId, fromSeq: 0 }))
    await two
    expect(heard).toEqual([SOCKET_PONG, JSON.stringify({ type: 'refused', runId, code: 'not_found' })])
    // The handler says so when a message it can't read reaches it: the ping never did.
    expect(warned).not.toHaveBeenCalledWith({ event: 'socket_bad_message' })
    ws.close(1000)
    vi.restoreAllMocks()
  })

  it('a version this build does not speak closes 4409', async () => {
    const { call } = setup()
    const res = await call(BRAND.origin, '/api/socket?v=2', { ...upgrade, Origin: BRAND.origin, 'Cf-Access-Jwt-Assertion': await jwt('member') })
    expect(res.status).toBe(101)
    const ws = res.webSocket!
    const closed = next(ws)
    ws.accept()
    expect(await closed).toEqual({ close: 4409 })
  })

  it("an upgrade on any host but the app's is 401 before any store call: no socket", async () => {
    quiet()
    const { call, calls } = setup()
    const refused = await call(OTHER_HOST, '/api/socket?v=1', { ...upgrade, Origin: OTHER_HOST, 'Cf-Access-Jwt-Assertion': await jwt('member') })
    expect(refused.status).toBe(401)
    expect(refused.webSocket).toBeNull()
    expect(calls.resolvePerson).toEqual([])
    vi.restoreAllMocks()
  })

  // One door (plan 2.5): an Admin's socket gets the same refusal as a Member's on a run that isn't theirs, a Member's,
  // another Admin's or a routine's (`m_system`'s); each socket still follows its own principal's run.
  it("an Admin's socket is refused a Member's run, another Admin's run and a routine's run exactly as a Member's is", async () => {
    const tag = Math.random().toString(36).slice(2, 8).padEnd(6, 'x')
    const run = (who: string) => `r_${`${who}${tag}`.padEnd(22, 'P').slice(0, 22)}`
    await runInDurableObject(brandAgent(baseEnv), async (_i, state) => {
      for (const who of ['member', 'admin', 'admin2', 'system']) {
        state.storage.sql.exec("INSERT OR IGNORE INTO runs (run_id, chat_id, owner_id, state, last_seq, started_at_ms) VALUES (?, ?, ?, 'ended', 0, 0)", run(who), `c_${who}`, `m_${who}`)
      }
    })
    const { call } = setup()
    const open = async (who: 'member' | 'admin' | 'admin2') => {
      const res = await call(BRAND.origin, '/api/socket?v=1', { ...upgrade, Origin: BRAND.origin, 'Cf-Access-Jwt-Assertion': await jwt(who) })
      expect(res.status, who).toBe(101)
      res.webSocket!.accept()
      return res.webSocket!
    }
    const attach = async (ws: WebSocket, runId: string) => {
      const answer = next(ws)
      ws.send(JSON.stringify({ type: 'attach', runId, fromSeq: 0 }))
      return answer
    }
    const asMember = await open('member')
    const asAdmin = await open('admin')
    for (const other of [run('admin2'), run('admin'), run('system')]) {
      expect(await attach(asMember, other), `member on ${other}`).toEqual({ message: { type: 'refused', runId: other, code: 'not_found' } })
    }
    for (const other of [run('member'), run('admin2'), run('system')]) {
      expect(await attach(asAdmin, other), `admin on ${other}`).toEqual({ message: { type: 'refused', runId: other, code: 'not_found' } })
    }
    expect(await attach(asAdmin, run('admin'))).toEqual({ message: { type: 'attached', runId: run('admin'), lastSeq: 0, live: false } })
    asMember.close(1000)
    asAdmin.close(1000)
  })
})

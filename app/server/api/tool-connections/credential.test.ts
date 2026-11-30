// Route 166 (Stage 1 M4-B, N42): `PUT /api/tools/connections/:id/credential`, on real D1 migrations with a fake hub. Every
// expected value is written by hand. Ways it can fail, written first (each is a planted break in the PR body):
//  1. a key or a secret comes back: in the answer (any status), a header, an audit line or a copy row, or a hub refusal's
//     text (which may hold anything) is echoed;
//  2. an Admin, a Member or a service caller reaches the hub (the matrix refuses first; the handler refuses again);
//  3. a build with the switch off reads the body or asks the hub;
//  4. a malformed id or body reaches the hub, or the answer to a key is anything but an empty 204;
//  5. a hub refusal is answered as success, or as something but its one listed reason (a wrong key: 400 `invalid`,
//     `credential_rejected`), or a moved connection isn't a 409;
//  6. no audit line for a given key, or two, or one carrying the value, or one for a connection the hub doesn't know.
// Stage 1 M4-X (N40, W1), an Admin's key, through the matrix's real object check (`objectGate` on row 166):
//  7. an Admin reaches the hub on a connection not prepared for them, or not waiting for a key (one waiting for a sign-in,
//     one that has its credential), or with a hand-registered app; a refused step writes a line or a notice;
//  8. an Admin's saved key has no audit line naming them, or rings no admins' notice (or one for a refused key).
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import type { CallerScope, ConnectionActor, ConnectionCredential, HubError, HubResult } from '../../../hub/index/contract.ts'
import { accessMatrix } from '../../access-matrix.ts'
import { checkAccess, objectGate } from '../../auth/matrix.ts'
import type { Principal } from '../../auth/principal.ts'
import { openStores } from '../../db/stores.ts'
import { ctx, lastLineId, linesSince, person, personPrincipal, reqId } from '../../db/test-support.ts'
import { credentialHandlers } from './credential.ts'

const db = env.DB
const stores = openStores(env)
const T = 1_800_000_000_000
// The kill switch's paths: `constant: false` stands in for `CONNECTIONS_ON` off (switch.ts), now that it's on.
const ON = { testBuild: true, constant: false }
const OFF = { testBuild: false, constant: false }
const TEST_ENV = { INHOUSE_TEST_BUILD: '1' }
/** A fixture-only canary: every place a key could land is searched for it. */
const KEY = 'CANARY-key-5e91c7d2b0aa4f13'
const SECRET = 'CANARY-secret-0f77e1c9a3b24d68'
const ID = 'mcp:keydesk'

const json = async (r: Response) => (await r.json()) as Record<string, any>
const mid = (p: Principal): string => ('memberId' in p ? p.memberId : '')

type Seen = { scope: CallerScope; req: { actor: ConnectionActor; accountId: string; credential: ConnectionCredential } }
/** A hub that answers `setConnectionCredential` as told and records what it was asked. */
function fakeHub(answer: HubResult<{ state: string }> | (() => HubResult<{ state: string }>) = { ok: true, value: { state: 'needs_review' } }) {
  const seen: Seen[] = []
  const hub = {
    async setConnectionCredential(scope: CallerScope, req: Seen['req']) {
      seen.push({ scope, req })
      return typeof answer === 'function' ? answer() : answer
    },
  }
  return { hub, seen }
}
const refused = (code: HubError['code'], message: string): HubResult<never> => ({ ok: false, error: { code, message } })

let inhouse: Principal
let admin: Principal
let member: Principal
beforeAll(async () => {
  const s = `ih-cr-${Math.random().toString(36).slice(2, 8)}`
  const ih = await stores.members.resolveInhouse({ subject: s, email: `${s}@example.test`, requestId: reqId(), nowMs: T })
  inhouse = { kind: 'inhouse', memberId: ih.memberId, subject: ih.subject, grant: null, requestId: reqId(), expMs: 4_102_444_800_000 }
  const k = Math.random().toString(36).slice(2, 8)
  admin = personPrincipal(await person(stores, { email: `a-cr-${k}@example.test`, subject: `a-cr-${k}`, role: 'admin' }), 'admin')
  member = personPrincipal(await person(stores, { email: `m-cr-${k}@example.test`, subject: `m-cr-${k}`, role: 'member' }), 'member')
})

const call = (hub: unknown, p: Principal, id: string, body: unknown, env: Record<string, unknown> = TEST_ENV, raw?: string) => {
  const { c } = ctx(stores, p, { method: 'PUT', path: `/api/tools/connections/${id}/credential`, params: { id }, ...(raw === undefined ? { body } : {}), nowMs: T })
  const request = raw === undefined ? c.request : new Request(c.request.url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: raw })
  return { ...c, request, env: { HUB_CONNECT: hub, ...env } } as unknown as Parameters<ReturnType<typeof credentialHandlers>['setConnectionCredential']>[0]
}

/** Everything a key could land in, as one string: the answer (status, headers, body), the audit lines and the copy's rows. */
async function everywhere(r: Response, since: number): Promise<string> {
  const lines = JSON.stringify(await linesSince(db, since))
  const rows = JSON.stringify((await db.prepare('SELECT * FROM tool_connections').all()).results)
  return `${r.status}\n${JSON.stringify([...r.headers])}\n${await r.text()}\n${lines}\n${rows}`
}

describe('route 166, the credential', () => {
  it('gives the key to the hub once, as the Inhouse team, and answers 204 with no body; one audit line, never the key', async () => {
    const f = fakeHub()
    const since = await lastLineId(db)
    const r = await credentialHandlers(ON).setConnectionCredential(call(f.hub, inhouse, ID, { kind: 'key', key: KEY }))
    expect(r.status).toBe(204)
    expect(await r.text()).toBe('')
    expect(f.seen).toEqual([{ scope: { kind: 'server', job: 'tool_connections.credential', requestId: inhouse.requestId }, req: { actor: { kind: 'inhouse', memberId: mid(inhouse) }, accountId: ID, credential: { kind: 'key', key: KEY } } }])
    const lines = (await linesSince(db, since)).filter(l => l.target_id === ID)
    expect(lines.map(l => [l.action, l.actor_id, JSON.parse(l.args_json)])).toEqual([['connection.credential', mid(inhouse), { accountId: ID, kind: 'key', outcome: 'ok' }]])
    // The control above shows the line was written and the hub was asked; now nothing holds the key.
    expect(await everywhere(r.clone(), since)).not.toContain(KEY)
  })

  it("gives a hand-registered app's id and secret the same way (kind `client`), and never echoes the secret", async () => {
    const f = fakeHub({ ok: true, value: { state: 'waiting_signin' } })
    const since = await lastLineId(db)
    const r = await credentialHandlers(ON).setConnectionCredential(call(f.hub, inhouse, ID, { kind: 'client', clientId: 'app-client-1', clientSecret: SECRET }))
    expect(r.status).toBe(204)
    expect(f.seen[0]!.req.credential).toEqual({ kind: 'client', clientId: 'app-client-1', clientSecret: SECRET })
    expect((await linesSince(db, since)).filter(l => l.target_id === ID).map(l => JSON.parse(l.args_json))).toEqual([{ accountId: ID, kind: 'client', outcome: 'ok' }])
    expect(await everywhere(r.clone(), since)).not.toContain(SECRET)
    // A public app has no secret.
    const open = await credentialHandlers(ON).setConnectionCredential(call(f.hub, inhouse, ID, { kind: 'client', clientId: 'app-client-2', clientSecret: null }))
    expect(open.status).toBe(204)
  })

  // Changed for M4-X: an Admin now goes on to the object check (the connection step, the describe below); a Member and a
  // service caller are still refused before the hub.
  it('a Member and a service caller are refused (403) and the hub is never asked; an Admin needs the object check (failure 2)', async () => {
    const row = accessMatrix.find(x => x.method === 'PUT' && x.pattern === '/api/tools/connections/:id/credential')!
    expect(checkAccess(member, row, undefined, T)).toEqual({ refused: 'forbidden' })
    expect(checkAccess(admin, row, undefined, T)).toEqual({ ok: true, objectCheck: 'required' })
    expect(checkAccess(inhouse, row, undefined, T)).toEqual({ ok: true })
    const since = await lastLineId(db)
    for (const p of [member, { kind: 'service', name: 'smoke', memberId: 'mem_smoke', requestId: 'req-s' } as Principal]) {
      const f = fakeHub()
      const r = await credentialHandlers(ON).setConnectionCredential(call(f.hub, p, ID, { kind: 'key', key: KEY }))
      expect(r.status, p.kind).toBe(403)
      expect(await json(r)).toEqual({ error: { code: 'forbidden' } })
      expect(f.seen).toEqual([])
    }
    expect(await linesSince(db, since)).toEqual([])
  })

  it('a build with the switch off refuses first: 403 `connections_off`, the body unread, the hub unasked (failure 3)', async () => {
    const f = fakeHub()
    for (const env of [TEST_ENV, {}]) {
      const r = await credentialHandlers(OFF).setConnectionCredential(call(f.hub, inhouse, ID, undefined, env, 'not json at all'))
      expect(r.status).toBe(403)
      expect(await json(r)).toEqual({ error: { code: 'forbidden', reason: 'connections_off' } })
    }
    expect((await credentialHandlers(ON).setConnectionCredential(call(f.hub, inhouse, ID, { kind: 'key', key: KEY }, {}))).status).toBe(403)
    expect(f.seen).toEqual([])
  })

  it('a malformed id is 404 and a malformed body is 400, both before the hub, and neither echoes what was sent (failure 4)', async () => {
    const f = fakeHub()
    const h = credentialHandlers(ON)
    for (const id of ['slack:workspace', 'mcp:Bad', 'mcp:a']) expect((await h.setConnectionCredential(call(f.hub, inhouse, id, { kind: 'key', key: KEY }))).status, id).toBe(404)
    const bodies: unknown[] = [
      {}, { kind: 'key' }, { kind: 'key', key: '' }, { kind: 'key', key: 'two words' }, { kind: 'key', key: 'new\nline' }, { kind: 'key', key: `${KEY}é` },
      { kind: 'key', key: 'k'.repeat(4097) }, { kind: 'key', key: KEY, extra: KEY }, { kind: 'token', key: KEY }, { kind: 'client', clientId: 'x' },
      { kind: 'client', clientId: 'x', clientSecret: '' }, { kind: 'client', clientId: 'x', clientSecret: SECRET, key: KEY },
    ]
    for (const body of bodies) {
      const r = await h.setConnectionCredential(call(f.hub, inhouse, ID, body))
      expect(r.status, JSON.stringify(body)).toBe(400)
      expect(await json(r)).toEqual({ error: { code: 'invalid' } })
    }
    for (const raw of ['', 'null', '[]', '{"kind":"key","key":"CANARY-broken']) {
      const r = await h.setConnectionCredential(call(f.hub, inhouse, ID, undefined, TEST_ENV, raw))
      expect(r.status, raw).toBe(400)
      expect(await r.text()).not.toContain('CANARY')
    }
    expect(f.seen).toEqual([])
  })

  it('a refusal is its one listed reason, a moved connection is 409, and nothing the hub said is echoed (failure 5, 1)', async () => {
    const cases: [HubResult<never>, number, Record<string, unknown>][] = [
      [refused('connect_refused', 'connect refused by the provider: credential_rejected'), 400, { error: { code: 'invalid', reason: 'credential_rejected' } }],
      [refused('connect_refused', 'connect refused by the provider: open_without_credential'), 400, { error: { code: 'invalid', reason: 'open_without_credential' } }],
      [refused('connect_refused', `connect refused by the provider: ${KEY}`), 500, { error: { code: 'unknown' } }],
      [refused('connect_stale', `connect superseded ${KEY}`), 409, { error: { code: 'conflict' } }],
      [refused('paused', `connector paused ${KEY}`), 409, { error: { code: 'conflict' } }],
      [refused('invalid_args', `invalid arguments: actor ${KEY}`), 400, { error: { code: 'invalid' } }],
      [refused('upstream_unavailable', `upstream unavailable ${KEY}`), 503, { error: { code: 'unavailable' } }],
      [refused('key_unavailable', `token key unavailable ${KEY}`), 500, { error: { code: 'unknown' } }],
      [refused('internal', `internal error ${KEY}`), 500, { error: { code: 'unknown' } }],
      [refused('not_built', 'not built yet'), 503, { error: { code: 'unavailable', reason: 'not_built' } }],
    ]
    for (const [answer, status, body] of cases) {
      const since = await lastLineId(db)
      const f = fakeHub(answer)
      const r = await credentialHandlers(ON).setConnectionCredential(call(f.hub, inhouse, ID, { kind: 'key', key: KEY }))
      expect(r.status, JSON.stringify(answer)).toBe(status)
      expect(await everywhere(r.clone(), since), JSON.stringify(answer)).not.toContain(KEY)
      expect(await json(r)).toEqual(body)
      // One line, with the outcome the hub's code stands for, and never the value.
      const lines = (await linesSince(db, since)).filter(l => l.target_id === ID)
      expect(lines.map(l => JSON.parse(l.args_json).kind), JSON.stringify(answer)).toEqual(['key'])
    }
  })

  it('records how a refused key ended in its audit line, and writes none for a connection the hub does not know (failure 6)', async () => {
    const since = await lastLineId(db)
    const wrong = fakeHub(refused('connect_refused', 'connect refused by the provider: credential_rejected'))
    await credentialHandlers(ON).setConnectionCredential(call(wrong.hub, inhouse, ID, { kind: 'key', key: KEY }))
    const unknown = fakeHub(refused('unknown_tool', 'unknown tool'))
    const r = await credentialHandlers(ON).setConnectionCredential(call(unknown.hub, inhouse, 'mcp:nobodyhere', { kind: 'key', key: KEY }))
    expect(r.status).toBe(404)
    const lines = await linesSince(db, since)
    expect(lines.map(l => [l.action, l.target_id, JSON.parse(l.args_json).outcome])).toEqual([['connection.credential', ID, 'connect_refused']])
  })

  it('a hub that throws is not caught into a success: the request fails loud, and the error carries no key', async () => {
    const hub = { setConnectionCredential: async () => { throw new Error('hub down') } }
    await expect(credentialHandlers(ON).setConnectionCredential(call(hub, inhouse, ID, { kind: 'key', key: KEY }))).rejects.toThrow('hub down')
  })
})

describe('route 166, an Admin\'s key (M4-X, N40)', () => {
  const ROW = accessMatrix.find(x => x.method === 'PUT' && x.pattern === '/api/tools/connections/:id/credential')!
  type View = { path: 'signin' | 'key' | 'none'; state: string; adminMaySignIn: boolean }
  const view = (v: View) => ({
    accountId: ID, slug: 'keydesk', generation: 1, policyRev: 1, transport: 'https', connector: null, destinations: null, era: null, settings: {},
    trusted: false, paused: false, list: null, ...v,
  })
  /** A hub that answers the read with `v` and the credential as `fakeHub` does, recording both. */
  function stepHub(v: View | null, answer?: HubResult<{ state: string }>) {
    const f = fakeHub(answer)
    const reads: unknown[] = []
    const hub = { ...f.hub, async getConnection(scope: CallerScope, req: unknown) {
      reads.push({ scope, req })
      return v === null ? refused('unknown_tool', 'unknown tool') : { ok: true, value: view(v) }
    } }
    return { hub, seen: f.seen, reads }
  }
  /** The handler as api.ts runs it: the real object gate on row 166, and its outcome (a thrown refusal is a 403). */
  async function asAdmin(hub: unknown, body: unknown, who: Principal = { ...admin, requestId: reqId() }): Promise<{ status: number; reason?: string; passed: boolean }> {
    const c = call(hub, who, ID, body)
    const gate = objectGate(who, ROW, T)
    try {
      const r = await credentialHandlers(ON).setConnectionCredential({ ...c, access: { requireObject: gate.requireObject } })
      return { status: r.status, passed: gate.passed }
    } catch (e) {
      expect(gate.refusal).not.toBeNull()
      return { status: 403, reason: (e as { reason?: string }).reason, passed: gate.passed }
    }
  }
  const notices = async (since: number) => (await db.prepare('SELECT template, audience, person_id FROM notices WHERE at_ms = ? AND rowid > ?').bind(T, since).all()).results
  const noticeMark = async () => (await db.prepare('SELECT coalesce(max(rowid), 0) AS n FROM notices').first<{ n: number }>())!.n

  it('gives the key on a connection prepared for an Admin that waits for one: 204, one line by the Admin, one admins notice', async () => {
    for (const state of ['waiting_key', 'needs_key']) {
      const f = stepHub({ path: 'key', state, adminMaySignIn: true })
      const since = await lastLineId(db)
      const marked = await noticeMark()
      expect(await asAdmin(f.hub, { kind: 'key', key: KEY }), state).toEqual({ status: 204, passed: true })
      expect(f.reads).toEqual([{ scope: { kind: 'server', job: 'tool_connections.admin_step', requestId: expect.any(String) }, req: { actor: { kind: 'admin', memberId: mid(admin) }, accountId: ID } }])
      expect(f.seen.map(x => x.req)).toEqual([{ actor: { kind: 'admin', memberId: mid(admin) }, accountId: ID, credential: { kind: 'key', key: KEY } }])
      const lines = (await linesSince(db, since)).filter(l => l.target_id === ID)
      expect(lines.map(l => [l.action, l.actor_id, JSON.parse(l.args_json)])).toEqual([['connection.credential', mid(admin), { accountId: ID, kind: 'key', outcome: 'ok' }]])
      expect(await notices(marked)).toEqual([{ template: 'connection_login_given', audience: 'admins', person_id: null }])
      const all = JSON.stringify((await db.prepare('SELECT * FROM notices WHERE rowid > ?').bind(marked).all()).results)
      expect(all).not.toContain(KEY)
    }
  })

  it('refuses (403 admin_read_only) before the hub on a connection not prepared for an Admin, not waiting for a key, or for an app (failure 7)', async () => {
    const cases: [View, unknown][] = [
      [{ path: 'key', state: 'waiting_key', adminMaySignIn: false }, { kind: 'key', key: KEY }],
      [{ path: 'key', state: 'needs_review', adminMaySignIn: true }, { kind: 'key', key: KEY }],
      [{ path: 'key', state: 'live', adminMaySignIn: true }, { kind: 'key', key: KEY }],
      [{ path: 'key', state: 'unavailable', adminMaySignIn: true }, { kind: 'key', key: KEY }],
      [{ path: 'signin', state: 'waiting_signin', adminMaySignIn: true }, { kind: 'key', key: KEY }],
      [{ path: 'none', state: 'live', adminMaySignIn: true }, { kind: 'key', key: KEY }],
      [{ path: 'signin', state: 'waiting_signin', adminMaySignIn: true }, { kind: 'client', clientId: 'app-1', clientSecret: SECRET }],
      [{ path: 'key', state: 'waiting_key', adminMaySignIn: true }, { kind: 'client', clientId: 'app-1', clientSecret: null }],
    ]
    for (const [v, body] of cases) {
      const f = stepHub(v)
      const since = await lastLineId(db)
      const marked = await noticeMark()
      expect(await asAdmin(f.hub, body), JSON.stringify([v, body])).toEqual({ status: 403, reason: 'admin_read_only', passed: false })
      // The control: the connection was read (the check ran on it); the credential never left.
      expect(f.reads).toHaveLength(1)
      expect(f.seen).toEqual([])
      expect(await linesSince(db, since)).toEqual([])
      expect(await notices(marked)).toEqual([])
    }
  })

  it('a connection the hub does not hold is 404 with no step checked; the hub refusing the Admin after the read is not a success', async () => {
    const gone = stepHub(null)
    expect(await asAdmin(gone.hub, { kind: 'key', key: KEY })).toEqual({ status: 404, passed: false })
    expect(gone.seen).toEqual([])
    // The right switched off between the product's read and the hub's own turn: the hub refuses (its rule is the truth).
    const late = stepHub({ path: 'key', state: 'waiting_key', adminMaySignIn: true }, refused('invalid_args', 'invalid arguments: actor'))
    const marked = await noticeMark()
    expect(await asAdmin(late.hub, { kind: 'key', key: KEY })).toEqual({ status: 400, passed: true })
    expect(await notices(marked)).toEqual([])
  })
})

// Route 165 (Stage 1 M4-X with M4-O1a, N40, W1): `POST /api/tools/connections/:id/signin/start`, on real D1 migrations with a
// fake hub and the matrix's real object check (`objectGate` on row 165). Every expected value is written by hand. Ways it can
// fail, written first (each is a planted break in the PR body):
//  1. an Admin reaches the hub's start on a connection not prepared for them, or not waiting for a login (one waiting for a
//     key, one that has its login, one with no sign-in), or the step is taken from anything but the hub's answer now;
//  2. a Member or a service caller reaches the hub; a build with the switch off asks the hub;
//  3. the start is not written as the account's `tools.connect_start` line by who started it, or is written for a refusal;
//  4. the hub's refusal is answered as success, or its text is echoed; a malformed hub answer is written.
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import type { CallerScope, HubResult } from '../../../hub/index/contract.ts'
import { accessMatrix } from '../../access-matrix.ts'
import { checkAccess, objectGate } from '../../auth/matrix.ts'
import type { Principal } from '../../auth/principal.ts'
import { openStores } from '../../db/stores.ts'
import { ctx, lastLineId, linesSince, person, personPrincipal, reqId } from '../../db/test-support.ts'
import { signInHandlers } from './signin.ts'

const db = env.DB
const stores = openStores(env)
const T = 1_800_000_000_000
// The kill switch's paths: `constant: false` stands in for `CONNECTIONS_ON` off (switch.ts), now that it's on.
const ON = { testBuild: true, constant: false }
const OFF = { testBuild: false, constant: false }
const TEST_ENV = { INHOUSE_TEST_BUILD: '1' }
const ID = 'mcp:signdesk'
const ROW = accessMatrix.find(x => x.method === 'POST' && x.pattern === '/api/tools/connections/:id/signin/start')!
const STARTED = { authorizeUrl: 'https://login.mcp-fixtures.example.com/std/authorize?state=s', host: 'login.mcp-fixtures.example.com', expiresAt: { iso: new Date(T + 600_000).toISOString(), ms: T + 600_000 } }
const CANARY = 'CANARY-hub-text-41c2'

type View = { path: 'signin' | 'key' | 'none'; state: string; adminMaySignIn: boolean }
const view = (v: View) => ({
  accountId: ID, slug: 'signdesk', generation: 1, policyRev: 1, transport: 'https', connector: null, destinations: null, era: null, settings: {},
  trusted: false, paused: false, list: null, ...v,
})
const refused = (code: string, message: string) => ({ ok: false, error: { code, message } }) as HubResult<never>

/** A hub that answers the read with `v` (null: unknown) and the start with `answer`, recording both. */
function fakeHub(v: View | null, answer: HubResult<unknown> = { ok: true, value: STARTED }) {
  const reads: unknown[] = []
  const starts: unknown[] = []
  const hub = {
    async getConnection(scope: CallerScope, req: unknown) {
      reads.push({ scope, req })
      return v === null ? refused('unknown_tool', 'unknown tool') : { ok: true, value: view(v) }
    },
    async startConnectionSignIn(scope: CallerScope, req: unknown) {
      starts.push({ scope, req })
      return answer
    },
  }
  return { hub, reads, starts }
}

let inhouse: Principal
let admin: () => Principal
let member: Principal
beforeAll(async () => {
  const s = `ih-si-${Math.random().toString(36).slice(2, 8)}`
  const ih = await stores.members.resolveInhouse({ subject: s, email: `${s}@example.test`, requestId: reqId(), nowMs: T })
  inhouse = { kind: 'inhouse', memberId: ih.memberId, subject: ih.subject, grant: null, requestId: reqId(), expMs: 4_102_444_800_000 }
  const k = Math.random().toString(36).slice(2, 8)
  const a = personPrincipal(await person(stores, { email: `a-si-${k}@example.test`, subject: `a-si-${k}`, role: 'admin' }), 'admin')
  admin = () => ({ ...a, requestId: reqId() })
  member = personPrincipal(await person(stores, { email: `m-si-${k}@example.test`, subject: `m-si-${k}`, role: 'member' }), 'member')
})
const mid = (p: Principal): string => ('memberId' in p ? p.memberId : '')

/** The handler as api.ts runs it: the matrix decision first, then the real object gate (a thrown refusal is a 403). */
async function start(hub: unknown, p: Principal, o: { build?: { testBuild: boolean }; env?: Record<string, unknown>; id?: string } = {}) {
  const id = o.id ?? ID
  const d = checkAccess(p, ROW, undefined, T)
  if ('refused' in d) return { status: 403, reason: d.reason, passed: false, body: null }
  const { c } = ctx(stores, p, { method: 'POST', path: `/api/tools/connections/${id}/signin/start`, params: { id }, body: {}, nowMs: T })
  const gate = objectGate(p, ROW, T)
  try {
    const r = await signInHandlers(o.build ?? ON).startConnectionSignIn({ ...c, access: { requireObject: gate.requireObject }, env: { HUB_CONNECT: hub, ...(o.env ?? TEST_ENV) } } as never)
    // api.ts: a 2xx on a row whose rule needs the object, with no passing check, is a 500.
    if (d.objectCheck && r.status < 300 && !gate.passed) return { status: 500, passed: false, body: null }
    return { status: r.status, passed: gate.passed, body: await r.text() }
  } catch (e) {
    expect(gate.refusal).not.toBeNull()
    return { status: 403, reason: (e as { reason?: string }).reason, passed: false, body: null }
  }
}
const startLines = async (since: number) => (await linesSince(db, since)).filter(l => l.target_id === ID).map(l => [l.action, l.actor_id, JSON.parse(l.args_json)])

describe('route 165, a connection\'s sign-in start', () => {
  it('the Inhouse team starts it on any connection the hub takes: the authorize address and host, one start line by them', async () => {
    const f = fakeHub({ path: 'signin', state: 'live', adminMaySignIn: false })
    const since = await lastLineId(db)
    const r = await start(f.hub, inhouse)
    expect(r.status).toBe(200)
    expect(JSON.parse(r.body!)).toEqual(STARTED)
    // The Inhouse team's start isn't read first: the hub alone decides.
    expect(f.reads).toEqual([])
    expect(f.starts).toEqual([{ scope: { kind: 'server', job: 'tool_connections.signin', requestId: inhouse.requestId }, req: { actor: { kind: 'inhouse', memberId: mid(inhouse) }, accountId: ID } }])
    expect(await startLines(since)).toEqual([['tools.connect_start', mid(inhouse), { accountId: ID }]])
  })

  it('an Admin starts it on a connection prepared for them that waits for a login: the hub gets the Admin as actor (failure 1, the control)', async () => {
    for (const state of ['waiting_signin', 'sign_in_again']) {
      const f = fakeHub({ path: 'signin', state, adminMaySignIn: true })
      const since = await lastLineId(db)
      const p = admin()
      const r = await start(f.hub, p)
      expect(r, state).toMatchObject({ status: 200, passed: true })
      expect(f.reads).toEqual([{ scope: { kind: 'server', job: 'tool_connections.admin_step', requestId: p.requestId }, req: { actor: { kind: 'admin', memberId: mid(p) }, accountId: ID } }])
      expect(f.starts).toEqual([{ scope: { kind: 'server', job: 'tool_connections.signin', requestId: p.requestId }, req: { actor: { kind: 'admin', memberId: mid(p) }, accountId: ID } }])
      expect(await startLines(since)).toEqual([['tools.connect_start', mid(p), { accountId: ID }]])
    }
  })

  it('an Admin is refused (403 admin_read_only) before the hub\'s start on a connection not prepared for them or not waiting for a login (failure 1)', async () => {
    const cases: View[] = [
      { path: 'signin', state: 'waiting_signin', adminMaySignIn: false },
      { path: 'signin', state: 'sign_in_again', adminMaySignIn: false },
      { path: 'signin', state: 'needs_review', adminMaySignIn: true },
      { path: 'signin', state: 'live', adminMaySignIn: true },
      { path: 'signin', state: 'unavailable', adminMaySignIn: true },
      { path: 'key', state: 'waiting_key', adminMaySignIn: true },
      { path: 'key', state: 'needs_key', adminMaySignIn: true },
      { path: 'none', state: 'live', adminMaySignIn: true },
    ]
    for (const v of cases) {
      const f = fakeHub(v)
      const since = await lastLineId(db)
      expect(await start(f.hub, admin()), JSON.stringify(v)).toEqual({ status: 403, reason: 'admin_read_only', passed: false, body: null })
      expect(f.reads, 'the control: the connection was read').toHaveLength(1)
      expect(f.starts).toEqual([])
      expect(await linesSince(db, since)).toEqual([])
    }
  })

  it('a Member and a service caller never reach the hub; a build with the switch off asks nothing (failure 2)', async () => {
    const since = await lastLineId(db)
    for (const p of [member, { kind: 'service', name: 'smoke', memberId: 'mem_smoke', requestId: 'req-s' } as Principal]) {
      const f = fakeHub({ path: 'signin', state: 'waiting_signin', adminMaySignIn: true })
      expect((await start(f.hub, p)).status, p.kind).toBe(403)
      // The handler refuses too, called as if the matrix had let it through.
      const { c } = ctx(stores, p, { method: 'POST', path: `/api/tools/connections/${ID}/signin/start`, params: { id: ID }, body: {}, nowMs: T })
      const r = await signInHandlers(ON).startConnectionSignIn({ ...c, env: { HUB_CONNECT: f.hub, ...TEST_ENV } } as never)
      expect(r.status).toBe(403)
      expect([f.reads, f.starts]).toEqual([[], []])
    }
    for (const [build, e] of [[OFF, TEST_ENV], [ON, {}]] as const) {
      const f = fakeHub({ path: 'signin', state: 'waiting_signin', adminMaySignIn: true })
      for (const p of [inhouse, admin()]) {
        const r = await start(f.hub, p, { build, env: e })
        expect(r.status).toBe(403)
        expect(JSON.parse(r.body!)).toEqual({ error: { code: 'forbidden', reason: 'connections_off' } })
      }
      expect([f.reads, f.starts]).toEqual([[], []])
    }
    expect(await linesSince(db, since)).toEqual([])
  })

  it('an unknown or malformed connection is 404; a hub refusal is its listed answer, echoes nothing and writes nothing (failures 3, 4)', async () => {
    const since = await lastLineId(db)
    expect((await start(fakeHub(null).hub, admin())).status).toBe(404)
    expect((await start(fakeHub(null, refused('unknown_tool', 'unknown tool')).hub, inhouse)).status).toBe(404)
    expect((await start(fakeHub(null).hub, inhouse, { id: 'slack:workspace' })).status).toBe(404)
    const cases: [HubResult<never>, number, Record<string, unknown>][] = [
      [refused('connect_refused', 'connect refused by the provider: metadata_unreadable'), 400, { error: { code: 'invalid', reason: 'metadata_unreadable' } }],
      [refused('connect_refused', `connect refused by the provider: ${CANARY}`), 500, { error: { code: 'unknown' } }],
      [refused('invalid_args', `invalid arguments: actor ${CANARY}`), 400, { error: { code: 'invalid' } }],
      [refused('not_configured', `return address ${CANARY}`), 409, { error: { code: 'conflict' } }],
      [refused('connect_stale', CANARY), 409, { error: { code: 'conflict' } }],
      [refused('upstream_unavailable', CANARY), 503, { error: { code: 'unavailable' } }],
    ]
    for (const [answer, status, body] of cases) {
      // An Admin whose step passed and whose start the hub refused anyway (the right switched off meanwhile, say).
      for (const p of [inhouse, admin()]) {
        const r = await start(fakeHub({ path: 'signin', state: 'waiting_signin', adminMaySignIn: true }, answer).hub, p)
        expect(r.status, JSON.stringify(answer)).toBe(status)
        expect(JSON.parse(r.body!)).toEqual(body)
        expect(r.body).not.toContain(CANARY)
      }
    }
    // A malformed hub answer is a failure, never written.
    await expect(start(fakeHub({ path: 'signin', state: 'waiting_signin', adminMaySignIn: true }, { ok: true, value: { authorizeUrl: '' } }).hub, inhouse)).rejects.toThrow()
    expect(await linesSince(db, since)).toEqual([])
  })
})

// Routes 160 and 167 with a fake ConnectGateway. The handlers touch no D1 row, so nothing here
// opens a store. Every expected value is written by hand. Ways they can fail, written first:
//  1. a Member or a service caller reaches the hub (the matrix refuses first; each handler again), or an Admin can't;
//  2. a build with the switch off asks the hub anything, or reads the body first;
//  3. a hub refusal reaches the API as something other than one listed reason: a reason the list doesn't hold, or the
//     hub's message (what a server said) echoed;
//  4. a refusal with a listed reason read as success, or a success read as a refusal;
//  5. a malformed hub answer passes through unchecked.
import { describe, expect, it } from 'vitest'
import { fc, test } from '@fast-check/vitest'
import type { CallerScope, ConnectionActor, DetectResult, HubError, HubResult } from '../../../hub/index/contract.ts'
import type { Principal } from '../../auth/principal.ts'
import { CONNECT_REASON_TEXT } from '../../../shared/connect-reasons.ts'
import { detectHandlers, reasonOf } from './detect.ts'

const T = 1_800_000_000_000
// The kill switch's paths: `constant: false` stands in for `CONNECTIONS_ON` off (switch.ts), now that it's on.
const ON = { testBuild: true, constant: false }
const OFF = { testBuild: false, constant: false }
const TEST_ENV = { INHOUSE_TEST_BUILD: '1' }
const REASONS = Object.keys(CONNECT_REASON_TEXT)

const inhouse: Principal = { kind: 'inhouse', memberId: 'mem_ih_1', subject: 'ih-sub', grant: null, requestId: 'req-ih', expMs: T + 3_600_000 }
const admin: Principal = { kind: 'person', memberId: 'mem_admin_1', role: 'admin', subject: 'a-sub', requestId: 'req-a', expMs: T + 3_600_000 }
const member: Principal = { kind: 'person', memberId: 'mem_member_1', role: 'member', subject: 'm-sub', requestId: 'req-m', expMs: T + 3_600_000 }
const smoke: Principal = { kind: 'service', name: 'smoke', memberId: 'mem_smoke', requestId: 'req-s' }

const ANSWER: DetectResult = {
  outcome: 'signin', reason: null, era: 'modern', connector: null,
  destinations: { mcp: 'https://tool.example.com/mcp', metadata: ['https://tool.example.com/.well-known/oauth-protected-resource/mcp'], issuer: 'https://login.example.com', authorize: 'https://login.example.com/authorize', token: 'https://login.example.com/token', registration: null, revoke: null },
}

type Seen = { method: string; scope: CallerScope; req: unknown }
/** A hub that answers `detect` and `check` as told and records what it was asked. */
function fakeHub(answer: { detect?: HubResult<DetectResult>; check?: HubResult<{ listed: number }> | unknown } = {}) {
  const seen: Seen[] = []
  const hub = {
    async detectConnection(scope: CallerScope, req: { actor: ConnectionActor; url: string }) {
      seen.push({ method: 'detectConnection', scope, req })
      return answer.detect ?? { ok: true, value: ANSWER }
    },
    async checkConnection(scope: CallerScope, req: { actor: ConnectionActor; accountId: string }) {
      seen.push({ method: 'checkConnection', scope, req })
      return answer.check ?? { ok: true, value: { listed: 4 } }
    },
  }
  return { hub, seen }
}

const call = (hub: unknown, principal: Principal, init: { body?: unknown; raw?: string; params?: Record<string, string> } = {}, env: Record<string, unknown> = TEST_ENV) => {
  const body = init.raw ?? (init.body === undefined ? undefined : JSON.stringify(init.body))
  const request = new Request('https://app.example.com/api/tools/connections/detect', { method: 'POST', ...(body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body } : {}) })
  return { request, principal, params: init.params ?? {}, requestId: 'req-test', nowMs: T, env: { HUB_CONNECT: hub, ...env } } as unknown as Parameters<ReturnType<typeof detectHandlers>['detect']>[0]
}
const json = async (r: Response) => (await r.json()) as Record<string, any>
const refused = (message: string, code: HubError['code'] = 'connect_refused'): HubResult<never> => ({ ok: false, error: { code, message } })
const ID = 'mcp:helpdesk'

describe('route 160, detect', () => {
  it('asks the hub for the address as the Inhouse team and answers what it found', async () => {
    const f = fakeHub()
    const r = await detectHandlers(ON).detect(call(f.hub, inhouse, { body: { url: 'https://tool.example.com/mcp' } }))
    expect(r.status).toBe(200)
    expect(await json(r)).toEqual(ANSWER)
    expect(f.seen).toEqual([{ method: 'detectConnection', scope: { kind: 'server', job: 'tool_connections.detect', requestId: 'req-test' }, req: { actor: { kind: 'inhouse', memberId: 'mem_ih_1' }, url: 'https://tool.example.com/mcp' } }])
  })

  it('a Member and a service caller are refused (403) and the hub is never asked; an Admin asks it as an Admin (failure 1)', async () => {
    const h = detectHandlers(ON)
    for (const p of [member, smoke]) {
      const f = fakeHub()
      const r = await h.detect(call(f.hub, p, { body: { url: 'https://tool.example.com/mcp' } }))
      expect(r.status, p.kind).toBe(403)
      expect(await json(r)).toEqual({ error: { code: 'forbidden' } })
      expect(f.seen).toEqual([])
    }
    const f = fakeHub()
    const r = await h.detect(call(f.hub, admin, { body: { url: 'https://tool.example.com/mcp' } }))
    expect(r.status).toBe(200)
    expect(f.seen.map(x => (x.req as { actor: unknown }).actor)).toEqual([{ kind: 'admin', memberId: 'mem_admin_1' }])
  })

  it('a build with the switch off refuses first: 403 `connections_off`, the body unread, the hub unasked (failure 2)', async () => {
    const f = fakeHub()
    for (const body of [{ url: 'https://tool.example.com/mcp' }, { nonsense: true }]) {
      const r = await detectHandlers(OFF).detect(call(f.hub, inhouse, { body }, {}))
      expect(r.status).toBe(403)
      expect(await json(r)).toEqual({ error: { code: 'forbidden', reason: 'connections_off' } })
    }
    // A product build ignores a test flag in its env too.
    expect((await detectHandlers(OFF).detect(call(f.hub, inhouse, { body: { url: 'https://tool.example.com/mcp' } }, TEST_ENV))).status).toBe(403)
    expect(f.seen).toEqual([])
  })

  it('a body that isn\'t an exact https address is 400, and the hub is never asked', async () => {
    const f = fakeHub()
    const bad: unknown[] = [
      undefined, {}, { url: 7 }, { url: 'http://tool.example.com/mcp' }, { url: 'https://tool.example.com/mcp?x=1' }, { url: 'https://user:pw@tool.example.com/mcp' },
      { url: 'https://tool.example.com/mcp#f' }, { url: 'https://tool.example.com/mcp', extra: 1 }, { url: `https://tool.example.com/${'a'.repeat(3000)}` },
    ]
    for (const body of bad) expect((await detectHandlers(ON).detect(call(f.hub, inhouse, body === undefined ? {} : { body }))).status, JSON.stringify(body)).toBe(400)
    expect((await detectHandlers(ON).detect(call(f.hub, inhouse, { raw: '{not json' }))).status).toBe(400)
    expect(f.seen).toEqual([])
  })

  it('an answer from the hub that fails the contract is never passed on, and never a 500: `metadata_unreadable` (failure 5)', async () => {
    const long = `https://tool.example.com/${'a'.repeat(2100)}`
    const wrong = [
      { ...ANSWER, outcome: 'fine' }, { ...ANSWER, reason: 'Not A Code!' }, { outcome: 'open' },
      { ...ANSWER, destinations: { ...ANSWER.destinations, mcp: 'http://tool.example.com/mcp' } },
      { ...ANSWER, destinations: { ...ANSWER.destinations, metadata: [long] } },
      { ...ANSWER, destinations: { ...ANSWER.destinations, issuer: long } },
      // The connector is an id or null, never absent, never a name.
      { ...ANSWER, connector: 'Not An Id' }, { ...ANSWER, connector: undefined },
    ]
    for (const value of wrong) {
      const f = fakeHub({ detect: { ok: true, value } as unknown as HubResult<DetectResult> })
      const r = await detectHandlers(ON).detect(call(f.hub, inhouse, { body: { url: 'https://tool.example.com/mcp' } }))
      expect([r.status, await json(r)], JSON.stringify(value).slice(0, 80)).toEqual([400, { error: { code: 'invalid', reason: 'metadata_unreadable' } }])
    }
    // The connector the hub named is passed on as it is (the control for the two plants above).
    const named = fakeHub({ detect: { ok: true, value: { ...ANSWER, outcome: 'not_mcp', reason: 'not_mcp', era: null, connector: 'fixture-rest' } } })
    expect(await json(await detectHandlers(ON).detect(call(named.hub, inhouse, { body: { url: 'https://tool.example.com/mcp' } })))).toMatchObject({ outcome: 'not_mcp', connector: 'fixture-rest' })
    // A field the contract doesn't name is dropped, never passed on.
    const f = fakeHub({ detect: { ok: true, value: { ...ANSWER, body: 'SECRET_TEXT' } as unknown as DetectResult } })
    expect(await json(await detectHandlers(ON).detect(call(f.hub, inhouse, { body: { url: 'https://tool.example.com/mcp' } })))).toEqual(ANSWER)
  })
})

describe('route 167, the connection check', () => {
  it('asks the hub to check the connection as the Inhouse team and answers the count', async () => {
    const f = fakeHub({ check: { ok: true, value: { listed: 7 } } })
    const r = await detectHandlers(ON).check(call(f.hub, inhouse, { params: { id: ID } }))
    expect(r.status).toBe(200)
    expect(await json(r)).toEqual({ listed: 7 })
    expect(f.seen).toEqual([{ method: 'checkConnection', scope: { kind: 'server', job: 'tool_connections.check', requestId: 'req-test' }, req: { actor: { kind: 'inhouse', memberId: 'mem_ih_1' }, accountId: ID } }])
  })

  it('a Member and a service caller are refused (403), and a build with the switch off first of all; an Admin checks as an Admin', async () => {
    for (const p of [member, smoke]) {
      const f = fakeHub()
      expect((await detectHandlers(ON).check(call(f.hub, p, { params: { id: ID } }))).status, p.kind).toBe(403)
      expect(f.seen).toEqual([])
    }
    const byAdmin = fakeHub()
    expect((await detectHandlers(ON).check(call(byAdmin.hub, admin, { params: { id: ID } }))).status).toBe(200)
    expect(byAdmin.seen.map(x => (x.req as { actor: unknown }).actor)).toEqual([{ kind: 'admin', memberId: 'mem_admin_1' }])
    const f = fakeHub()
    const r = await detectHandlers(OFF).check(call(f.hub, inhouse, { params: { id: ID } }, {}))
    expect(r.status).toBe(403)
    expect(await json(r)).toEqual({ error: { code: 'forbidden', reason: 'connections_off' } })
    expect(f.seen).toEqual([])
  })

  it('an id that names no connection is 404, with no hub call', async () => {
    const f = fakeHub()
    for (const id of ['', 'shopify:store', 'mcp:', 'mcp:UPPER', 'mcp:a', 'mcp:ok/../x', `mcp:${'a'.repeat(30)}`]) {
      expect((await detectHandlers(ON).check(call(f.hub, inhouse, { params: { id } }))).status, id).toBe(404)
    }
    expect(f.seen).toEqual([])
  })

  it('a malformed count is never passed on', async () => {
    for (const value of [{ listed: -1 }, { listed: 'many' }, {}, { listed: 1.5 }]) {
      const f = fakeHub({ check: { ok: true, value } })
      await expect(detectHandlers(ON).check(call(f.hub, inhouse, { params: { id: ID } }))).rejects.toThrow()
    }
  })
})

describe('every refusal reaches the API as one listed reason (failures 3 and 4)', () => {
  it('each listed reason: 400 `invalid` with that reason, for detect and for the check', async () => {
    for (const reason of REASONS) {
      const answer = refused(`connect refused by the provider: ${reason}`)
      const d = await detectHandlers(ON).detect(call(fakeHub({ detect: answer }).hub, inhouse, { body: { url: 'https://tool.example.com/mcp' } }))
      expect([d.status, await json(d)], reason).toEqual([400, { error: { code: 'invalid', reason } }])
      const c = await detectHandlers(ON).check(call(fakeHub({ check: answer }).hub, inhouse, { params: { id: ID } }))
      expect([c.status, await json(c)], reason).toEqual([400, { error: { code: 'invalid', reason } }])
    }
  })

  it('a refusal that names no listed reason is 500 `unknown`, and nothing it said is echoed', async () => {
    for (const message of ['connect refused by the provider', 'connect refused by the provider: ', 'connect refused by the provider: SECRET_TEXT', 'connect refused by the provider: timed_out and more', 'SECRET_TEXT: timed_out', ': timed_out']) {
      const r = await detectHandlers(ON).detect(call(fakeHub({ detect: refused(message) }).hub, inhouse, { body: { url: 'https://tool.example.com/mcp' } }))
      const text = JSON.stringify(await json(r))
      expect([r.status, text], message).toEqual([500, '{"error":{"code":"unknown"}}'])
    }
  })

  it('the hub\'s other refusals keep their meaning, by code alone', async () => {
    const rows: [HubError['code'], number, string][] = [
      ['unknown_tool', 404, 'not_found'], ['not_built', 503, 'unavailable'], ['paused', 409, 'conflict'], ['not_configured', 409, 'conflict'], ['definition_changed', 409, 'conflict'],
      ['invalid_args', 400, 'invalid'], ['internal', 500, 'unknown'], ['rate_limited', 429, 'rate_limited'], ['upstream_unavailable', 503, 'unavailable'],
    ]
    for (const [code, status, name] of rows) {
      const r = await detectHandlers(ON).check(call(fakeHub({ check: refused('SECRET_TEXT', code) }).hub, inhouse, { params: { id: ID } }))
      expect(r.status, code).toBe(status)
      const body = await json(r)
      expect(body.error.code, code).toBe(name)
      expect(JSON.stringify(body), code).not.toContain('SECRET_TEXT')
    }
  })

  test.prop([fc.string({ maxLength: 60 }), fc.constantFrom<HubError['code']>('connect_refused', 'invalid_args', 'internal', 'not_built', 'upstream_rejected', 'credentials_rejected')], { numRuns: 200 })(
    'whatever the hub\'s message says, the body holds a code and at most a listed reason',
    async (text, code) => {
      const message = `${text}SECRET_TEXT`
      for (const r of [
        await detectHandlers(ON).detect(call(fakeHub({ detect: refused(message, code) }).hub, inhouse, { body: { url: 'https://tool.example.com/mcp' } })),
        await detectHandlers(ON).check(call(fakeHub({ check: refused(message, code) }).hub, inhouse, { params: { id: ID } })),
      ]) {
        const body = await json(r)
        expect(JSON.stringify(body)).not.toContain('SECRET_TEXT')
        if (body.error.reason !== undefined) expect([...REASONS, 'not_built']).toContain(body.error.reason)
      }
    },
  )

  it('reasonOf reads only the text after the first ": ", and only a listed code', () => {
    expect(reasonOf({ code: 'connect_refused', message: 'connect refused by the provider: firewall_page' })).toBe('firewall_page')
    expect(reasonOf({ code: 'connect_refused', message: 'connect refused by the provider: nope' })).toBeNull()
    expect(reasonOf({ code: 'connect_refused', message: 'no separator' })).toBeNull()
  })
})

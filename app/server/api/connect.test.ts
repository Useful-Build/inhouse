// Route B and the connector_accounts store, on the real migrations, with a fake ConnectGateway. Ways
// they can fail, written down first:
//  1. a Member reaches the hub (the matrix refuses first; the handler refuses again); an Admin reaches it as anything
//     but `admin` (the hub would send their sign-in back to the wrong host);
//  2. the callback forwards something besides `code` and `state`, or echoes the AS's `error` unbounded or for a state
//     the hub didn't accept, or redirects with any other text that isn't a closed-list code;
//  3. a row sticks on `connecting` after a refused or failed connect, or the row and its line aren't written exactly
//     once per accepted outcome, or a `state_invalid` writes anything;
//  4. a forged state prefix changes anything but the redirect path;
//  5. a row change lands without its audit line, or a line without its change (one batch).
import { isUnchanged } from '../http.ts'
import { env } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccountSummary, HubErrorCode, HubResult } from '../../hub/index/contract.ts'
import { openStores } from '../db/stores.ts'
import type { Stores } from '../db/stores.ts'
import { brokenAudit, ctx, lastLineId, linesSince, person, personPrincipal, reqId } from '../db/test-support.ts'
import type { Principal } from '../auth/principal.ts'
import { connectCallback, PROVEN, stateAccountHint } from './connect.ts'
import { HUB_ERROR_CODES } from '../egress/hub.ts'
import type { ConnectBinding } from './connect.ts'

const db = env.DB
const stores = openStores(env)
const T = 1_800_000_000_000
const SLACK = 'mcp:teamslack'
/** base64url('mcp:teamslack') + '.' + 43 random-looking characters. */
const STATE = `bWNwOnRlYW1zbGFjaw.${'A'.repeat(43)}`
const FORGED = `c2hvcGlmeTpzdG9yZQ.${'B'.repeat(43)}` // base64url('shopify:store')
let u = 0
const uniq = () => `${++u}-${Math.random().toString(36).slice(2, 7)}`

type Call = { method: string; args: unknown[] }

function fakeHub(answers: { complete?: HubResult<{ accountId: string }>; fail?: HubResult<{ accountId: string | null }>; state?: AccountSummary['status']['state'] } = {}) {
  const calls: Call[] = []
  const hub: ConnectBinding = {
    async completeConnect(...args) {
      calls.push({ method: 'completeConnect', args })
      return answers.complete ?? { ok: true, value: { accountId: SLACK } }
    },
    async failConnect(...args) {
      calls.push({ method: 'failConnect', args })
      return answers.fail ?? { ok: true, value: { accountId: SLACK } }
    },
    async listAccounts(...args) {
      calls.push({ method: 'listAccounts', args })
      const status: AccountSummary['status'] = { accountId: SLACK, state: answers.state ?? 'failed', kid: null, expiresAt: null, scopes: [], lastError: null, paused: false, kind: 'mcp_runtime', connectedBy: null, connectedAt: null, revokeFailedAt: null, needsReconnect: false }
      return { ok: true, value: [{ accountId: SLACK, connector: 'slack', configured: true, status }] }
    },
  }
  return { hub, calls }
}

async function anAdmin(s: Stores = stores): Promise<Principal> {
  return personPrincipal(await person(s, { email: `ad-${uniq()}@example.test`, subject: `sad-${uniq()}`, role: 'admin' }), 'admin')
}

const callback = (p: Principal, hub: ConnectBinding, query: string, s: Stores = stores) =>
  connectCallback({ ...ctx(s, p, { path: `/api/connect/callback?${query}`, nowMs: T }).c, env: { HUB_CONNECT: hub as unknown as Service } })
/** Route 165's mark (a sign-in started: the row `connecting`, its line), as the connection's sign-in start writes it. */
const start = (p: Principal) => stores.connectors.connectStarted(SLACK, 'mcp', { actorId: (p as { memberId: string }).memberId, requestId: p.requestId, nowMs: T })
const row = () => db.prepare('SELECT * FROM connector_accounts WHERE account_id = ?').bind(SLACK).first<Record<string, unknown>>()

beforeEach(async () => {
  await db.prepare('DELETE FROM connector_accounts').run()
})
afterEach(() => { vi.restoreAllMocks() })

describe('who may connect (failure 1)', () => {
  it('a Member never reaches the hub on route B', async () => {
    const p = personPrincipal(await person(stores, { email: `c-${uniq()}@example.test`, subject: `sc-${uniq()}`, role: 'member' }), 'member')
    const { hub, calls } = fakeHub()
    expect((await callback(p, hub, `code=c&state=${STATE}`)).status).toBe(403)
    expect(calls).toEqual([])
    expect(await row()).toBeNull()
  })

  it('an Admin finishes Slack\'s sign-in on route B, the hub told only which member did it', async () => {
    const p = personPrincipal(await person(stores, { email: `c-${uniq()}@example.test`, subject: `sc-${uniq()}`, role: 'admin' }), 'admin')
    const memberId = (p as { memberId: string }).memberId
    const { hub, calls } = fakeHub({ state: 'active' })
    const back = await callback(p, hub, `code=the-code&state=${STATE}`)
    expect(back.headers.get('Location')).toBe('/tools/mcp?connected=1')
    expect(calls.filter(c => c.method !== 'listAccounts').map(c => c.args[1])).toEqual([
      { state: STATE, code: 'the-code', memberId, iss: null },
    ])
    expect(await row()).toMatchObject({ last_state: 'connected', connected_by: memberId })
  })

  it('an Admin finishes a connection\'s sign-in: the hub decides, and no notice rings', async () => {
    const CONN = 'mcp:signdesk'
    const state = `${btoa(CONN).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')}.${'C'.repeat(43)}`
    const p = personPrincipal(await person(stores, { email: `c-${uniq()}@example.test`, subject: `sc-${uniq()}`, role: 'admin' }), 'admin')
    const memberId = (p as { memberId: string }).memberId
    const before = await lastLineId(db)
    const marked = (await db.prepare('SELECT coalesce(max(rowid), 0) AS n FROM notices').first<{ n: number }>())!.n
    const { hub, calls } = fakeHub({ complete: { ok: true, value: { accountId: CONN } } })
    const res = await callback(p, hub, `code=the-code&state=${state}&iss=${encodeURIComponent('https://login.example.com/std')}`)
    expect(res.status).toBe(303)
    expect(res.headers.get('Location')).toBe('/tools/mcp?connected=1')
    expect(calls).toEqual([{ method: 'completeConnect', args: [expect.anything(), { state, code: 'the-code', memberId, iss: ['https://login.example.com/std'] }] }])
    const lines = (await linesSince(db, before)).filter(l => l.target_id === CONN)
    expect(lines.map(l => [l.action, l.actor_id, JSON.parse(l.args_json)])).toEqual([['tools.connect', memberId, { accountId: CONN, outcome: 'ok' }]])
    const rung = (await db.prepare('SELECT template, audience, person_id FROM notices WHERE rowid > ?').bind(marked).all()).results
    expect(rung).toEqual([])
    // A refused return (the hub's own rule, say) rings nothing; the AS's error goes to failConnect with the same member.
    const refusing = fakeHub({ complete: { ok: false, error: { code: 'invalid_args', message: 'invalid arguments: actor' } }, fail: { ok: true, value: { accountId: CONN } } })
    const after = (await db.prepare('SELECT coalesce(max(rowid), 0) AS n FROM notices').first<{ n: number }>())!.n
    expect((await callback(p, refusing.hub, `code=c&state=${state}`)).headers.get('Location')).toBe('/tools/mcp?connect_error=invalid_args')
    expect((await callback(p, refusing.hub, `error=access_denied&state=${state}`)).headers.get('Location')).toBe('/tools/mcp?connect_error=connect_refused&connect_vendor_error=access_denied')
    expect(refusing.calls.filter(c => c.method !== 'listAccounts').map(c => [c.method, (c.args[1] as { memberId: string }).memberId])).toEqual([['completeConnect', memberId], ['failConnect', memberId]])
    expect((await db.prepare('SELECT count(*) AS n FROM notices WHERE rowid > ?').bind(after).first<{ n: number }>())!.n).toBe(0)
  })
})

describe('route B (failures 2 to 4)', () => {
  it('forwards only code and state, answers 303 to the connector, no-store and no-referrer', async () => {
    const p = await anAdmin()
    const { hub, calls } = fakeHub()
    const res = await callback(p, hub, `code=the-code&state=${STATE}&extra=injected&scope=x`)
    expect(res.status).toBe(303)
    expect(res.headers.get('Location')).toBe('/tools/mcp?connected=1')
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    expect(res.headers.get('Referrer-Policy')).toBe('no-referrer')
    // Who finished it and the return's `iss` always go along (null: the return carried none).
    expect(calls).toEqual([{ method: 'completeConnect', args: [expect.anything(), { state: STATE, code: 'the-code', memberId: (p as { memberId: string }).memberId, iss: null }] }])
    expect(await row()).toMatchObject({ last_state: 'connected', connected_by: (p as { memberId: string }).memberId, connected_at_ms: T })
  })

  // Every `iss` the return carried reaches the hub as it is, in order, a doubled one included,
  // on success and on the AS's error; the hub decides. Nothing else from the query goes along.
  it('forwards every iss and the member, on success and on error', async () => {
    const p = await anAdmin()
    const memberId = (p as { memberId: string }).memberId
    const { hub, calls } = fakeHub()
    await callback(p, hub, `code=the-code&state=${STATE}&iss=${encodeURIComponent('https://slack.com')}`)
    await callback(p, hub, `code=the-code&state=${STATE}&iss=a&iss=b`)
    await callback(p, hub, `error=access_denied&state=${STATE}&iss=${encodeURIComponent('https://slack.com')}`)
    await callback(p, hub, `error=access_denied&state=${STATE}`)
    expect(calls.filter(c => c.method === 'completeConnect' || c.method === 'failConnect').map(c => c.args[1])).toEqual([
      { state: STATE, code: 'the-code', memberId, iss: ['https://slack.com'] },
      { state: STATE, code: 'the-code', memberId, iss: ['a', 'b'] },
      { state: STATE, memberId, error: 'access_denied', iss: ['https://slack.com'] },
      { state: STATE, memberId, error: 'access_denied', iss: null },
    ])
  })

  // The return's `iss`, `code`, `state` and `error` go to the hub and nowhere else: not into the
  // redirect, a header, a log line or an audit line, whatever the hub answers (a refusal, a proven refusal, a throw).
  // The one exception, a refused return's bounded `error` for Copy details, is the next describe's.
  it('nothing from the query is logged or echoed, on any hub answer (control: the hub got the canary)', async () => {
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map(m => vi.spyOn(console, m).mockImplementation(() => {}))
    const canary = 'CANARY-return-61a9'
    const p = await anAdmin()
    const before = await lastLineId(db)
    const answers = [
      { complete: { ok: true, value: { accountId: SLACK } } },
      { complete: { ok: false, error: { code: 'connect_refused', message: `upstream words ${canary}` } } },
      { complete: { ok: false, error: { code: 'internal', message: canary } } },
    ] as const
    for (const a of answers) {
      const { hub, calls } = fakeHub(a as never)
      const q = `code=${canary}-code&state=${STATE}&iss=${canary}-iss&iss=${canary}-iss2`
      const res = await callback(p, hub, q)
      const sent = JSON.stringify(calls.filter(c => c.method === 'completeConnect').map(c => c.args[1]))
      expect(sent, 'control: the hub was given the canary').toContain(`${canary}-iss`)
      expect(`${res.headers.get('Location')}${JSON.stringify([...res.headers])}${await res.text()}`).not.toContain(canary)
    }
    const { hub: failing } = fakeHub()
    const throwing: ConnectBinding = { ...failing, completeConnect: async () => { throw new Error(canary) }, failConnect: async () => { throw new Error(canary) } }
    for (const q of [`code=${canary}&state=${STATE}&iss=${canary}`, `error=${canary}&state=${STATE}&iss=${canary}`]) {
      const res = await callback(p, throwing, q)
      expect(`${res.headers.get('Location')}${await res.text()}`).not.toContain(canary)
    }
    expect(logs.flatMap(l => l.mock.calls).map(a => JSON.stringify(a)).join(''), 'no log line').not.toContain(canary)
    expect(JSON.stringify(await linesSince(db, before)), 'no audit line').not.toContain(canary)
  })

  // A malformed `iss` is the hub's to judge: the product forwards each as it came, an empty one included.
  it('forwards a malformed iss as it came: empty, doubled and padded values are not trimmed, merged or dropped', async () => {
    const p = await anAdmin()
    const memberId = (p as { memberId: string }).memberId
    const { hub, calls } = fakeHub()
    await callback(p, hub, `code=c&state=${STATE}&iss=`)
    await callback(p, hub, `code=c&state=${STATE}&iss=&iss=`)
    await callback(p, hub, `code=c&state=${STATE}&iss=${encodeURIComponent(' https://slack.com/ ')}&iss=https://slack.com`)
    expect(calls.filter(c => c.method === 'completeConnect').map(c => (c.args[1] as { iss: unknown }).iss)).toEqual([[''], ['', ''], [' https://slack.com/ ', 'https://slack.com']])
    expect(calls.every(c => c.method !== 'completeConnect' || (c.args[1] as { memberId: string }).memberId === memberId)).toBe(true)
  })

  it("an AS error that isn't a plain code is never echoed: connect_refused, and the row goes back to the hub's state", async () => {
    const p = await anAdmin()
    const { hub } = fakeHub({ state: 'active' })
    await start(p)
    const res = await callback(p, hub, `error=access_denied%3Cscript%3E&error_description=hello&state=${STATE}`)
    expect(res.headers.get('Location')).toBe('/tools/mcp?connect_error=connect_refused')
    expect(await row()).toMatchObject({ last_state: 'connected', rev: 2 })
    expect(JSON.stringify(await linesSince(db, 0))).not.toContain('access_denied')
  })

  // The login server's own `error` and a cut `error_description`, for the Admin's Copy details. Only once the
  // hub accepted the state (a forged or stale state can't make the page carry text), never into a log or audit line.
  it("a refused return carries the login server's plain error code and cut description, and nothing reaches a log or audit line", async () => {
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map(m => vi.spyOn(console, m).mockImplementation(() => {}))
    const p = await anAdmin()
    const before = await lastLineId(db)
    const said = (loc: string | null) => {
      const q = new URL(loc!, 'https://h.example').searchParams
      return [q.get('connect_error'), q.get('connect_vendor_error'), q.get('connect_vendor_detail')]
    }
    const description = 'The redirect_uri is not registered for this client.'
    const ok = await callback(p, fakeHub().hub, `error=invalid_request&error_description=${encodeURIComponent(description)}&state=${STATE}`)
    expect(said(ok.headers.get('Location'))).toEqual(['connect_refused', 'invalid_request', description])
    // A code alone; a description cut to 300; one with a character RFC 6749 doesn't allow is dropped whole.
    expect(said((await callback(p, fakeHub().hub, `error=access_denied&state=${STATE}`)).headers.get('Location'))).toEqual(['connect_refused', 'access_denied', null])
    expect(said((await callback(p, fakeHub().hub, `error=x&error_description=${'a'.repeat(400)}&state=${STATE}`)).headers.get('Location'))[2]).toBe('a'.repeat(300))
    expect(said((await callback(p, fakeHub().hub, `error=x&error_description=${encodeURIComponent('say "hi"')}&state=${STATE}`)).headers.get('Location'))).toEqual(['connect_refused', 'x', null])
    // A state the hub refused, or a refused iss (the hub's own refusal), carries nothing of the server's.
    for (const fail of [{ ok: true, value: { accountId: null } }, { ok: false, error: { code: 'connect_refused', message: 'issuer_mismatch' } }] as const) {
      const res = await callback(p, fakeHub({ fail: fail as never }).hub, `error=invalid_request&error_description=words&state=${STATE}`)
      expect(res.headers.get('Location')).not.toMatch(/vendor|words|invalid_request/)
    }
    expect(logs.flatMap(l => l.mock.calls).map(a => JSON.stringify(a)).join(''), 'no log line').not.toContain('registered')
    expect(JSON.stringify(await linesSince(db, before)), 'no audit line').not.toMatch(/registered|invalid_request/)
  })

  it('a refusal with a listed reason carries it to the page; an unlisted one, or upstream words, never do', async () => {
    const p = await anAdmin()
    for (const [message, query] of [
      ['connect refused by the provider: list_unreadable', 'connect_error=connect_refused&connect_reason=list_unreadable'],
      ['connect refused by the provider: <b>not a reason</b>', 'connect_error=connect_refused'],
      ['ignored upstream words', 'connect_error=connect_refused'],
    ] as const) {
      const { hub } = fakeHub({ complete: { ok: false, error: { code: 'connect_refused', message } }, state: 'empty' })
      await start(p)
      expect((await callback(p, hub, `code=c&state=${STATE}`)).headers.get('Location'), message).toBe(`/tools/mcp?${query}`)
    }
  })

  it("an error return the hub refuses for its iss carries the listed reason too, never the AS's words", async () => {
    const p = await anAdmin()
    const { hub } = fakeHub({ fail: { ok: false, error: { code: 'connect_refused', message: 'connect refused by the provider: issuer_mismatch' } } })
    const res = await callback(p, hub, `error=access_denied&state=${STATE}&iss=${encodeURIComponent('https://evil.example.net/')}`)
    expect(res.headers.get('Location')).toBe('/tools/mcp?connect_error=connect_refused&connect_reason=issuer_mismatch')
  })

  // Every accepted-state failure against every hub state, in a plain loop (8 x 4). `internal` is
  // not among them: it doesn't prove the hub took the state, so it writes nothing (next test).
  const accepted: HubErrorCode[] = ['scope_mismatch', 'workspace_mismatch', 'connect_stale', 'connect_refused', 'client_fault', 'upstream_unavailable', 'rate_limited', 'not_configured']
  const states = ['failed', 'disconnected', 'active', 'empty'] as const
  it('an accepted state that failed: one row change and one line, never connecting, a closed-list code (8 x 4)', async () => {
    for (const code of accepted) {
      for (const hubState of states) {
        await db.prepare('DELETE FROM connector_accounts').run()
        const p = await anAdmin()
        const { hub } = fakeHub({ complete: { ok: false, error: { code, message: 'ignored upstream words' } }, state: hubState })
        await start(p)
        const before = await lastLineId(db)
        const res = await callback(p, hub, `code=c&state=${STATE}`)
        const at = `${code} with the hub ${hubState}`
        expect(res.headers.get('Location'), at).toBe(`/tools/mcp?connect_error=${code}`)
        const expected = { active: 'connected', failed: 'failed', disconnected: 'disconnected', empty: 'never' }[hubState]
        expect(await row(), at).toMatchObject({ last_state: expected, rev: 2 })
        const lines = await linesSince(db, before)
        expect(lines.map(l => JSON.parse(l.args_json)), at).toEqual([{ accountId: SLACK, outcome: code }])
      }
    }
  })

  // The codes that prove the hub took the state are an allow-list. Every hub code is tried; only the ones the hub
  // answers after its state check (written out here, as the hub's signin/core.ts and oauth/flow.ts give them) write a
  // row, and any code added later writes nothing until someone shows it's proof. No code exchange
  // answers `credentials_rejected` (only a refresh does), so it's not proof and writes nothing.
  const PROVEN_BY_HUB = ['not_configured', 'key_unavailable', 'upstream_rejected', 'upstream_unavailable', 'rate_limited',
    'connect_refused', 'client_fault', 'workspace_mismatch', 'scope_mismatch', 'connect_stale']
  it('only a code the hub gives after its state check writes the row; every other code, new ones included, writes nothing', async () => {
    expect([...PROVEN].sort()).toEqual([...PROVEN_BY_HUB].sort())
    for (const code of HUB_ERROR_CODES) {
      await db.prepare('DELETE FROM connector_accounts').run()
      const p = await anAdmin()
      const { hub } = fakeHub({ complete: { ok: false, error: { code, message: 'x' } } })
      const before = await lastLineId(db)
      const res = await callback(p, hub, `code=c&state=${STATE}`)
      expect(res.status, code).toBe(303)
      const rows = await db.prepare('SELECT COUNT(*) AS n FROM connector_accounts').first<number>('n')
      expect(rows, code).toBe(PROVEN_BY_HUB.includes(code) ? 1 : 0)
      // Only a return that wrote its row tells the open tabs Tools changed.
      expect(isUnchanged(res), code).toBe(!PROVEN_BY_HUB.includes(code))
      expect((await linesSince(db, before)).length, code).toBe(PROVEN_BY_HUB.includes(code) ? 1 : 0)
    }
    // Control: every remaining code is among those tried, and none is proof.
    for (const code of ['needs_key', 'definition_changed', 'needs_input', 'leak', 'not_built'] as const) {
      expect(HUB_ERROR_CODES, code).toContain(code)
      expect(PROVEN.has(code), code).toBe(false)
    }
  })

  it("the hub's internal, invalid_args and state_invalid answers write nothing, for a real or a forged prefix", async () => {
    for (const code of ['internal', 'invalid_args', 'state_invalid'] as const) {
      for (const state of [STATE, FORGED]) {
        await db.prepare('DELETE FROM connector_accounts').run()
        const p = await anAdmin()
        const { hub } = fakeHub({ complete: { ok: false, error: { code, message: 'x' } } })
        const before = await lastLineId(db)
        const res = await callback(p, hub, `code=c&state=${state}`)
        expect(res.status).toBe(303)
        expect(res.headers.get('Location')).toBe(`/tools/${state === STATE ? 'mcp' : 'shopify'}?connect_error=${code}`)
        expect(await db.prepare('SELECT COUNT(*) AS n FROM connector_accounts').first<number>('n'), `${code} ${state}`).toBe(0)
        expect(await linesSince(db, before)).toEqual([])
        expect(isUnchanged(res), `${code} ${state}`).toBe(true)
      }
    }
  })

  it('a thrown completeConnect or failConnect still redirects (connect_error=internal) and writes nothing', async () => {
    const p = await anAdmin()
    const { hub } = fakeHub()
    const throwing: ConnectBinding = {
      ...hub,
      completeConnect: async () => {
        throw new Error('rpc lost')
      },
      failConnect: async () => {
        throw new Error('rpc lost')
      },
    }
    const before = await lastLineId(db)
    for (const q of [`code=c&state=${STATE}`, `error=access_denied&state=${STATE}`]) {
      const res = await callback(p, throwing, q)
      expect(res.status).toBe(303)
      expect(res.headers.get('Location')).toBe('/tools/mcp?connect_error=internal')
    }
    expect(await row()).toBeNull()
    expect(await linesSince(db, before)).toEqual([])
  })

  it('a thrown completeConnect logs exactly one connect_callback_failed line: the request id and the safe name, never the message', async () => {
    const p = await anAdmin()
    const { hub } = fakeHub()
    const throwing: ConnectBinding = { ...hub, completeConnect: async () => { throw new TypeError('rpc lost CANARY-cb') } }
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const c = { ...ctx(stores, p, { path: `/api/connect/callback?code=c&state=${STATE}`, nowMs: T }).c, env: { HUB_CONNECT: throwing as unknown as Service } }
      expect(c.requestId).toMatch(/.+/)
      expect((await connectCallback(c)).headers.get('Location')).toBe('/tools/mcp?connect_error=internal')
      const lines = spy.mock.calls.map(a => a[0] as Record<string, unknown>).filter(l => l.event === 'connect_callback_failed')
      expect(lines).toEqual([{ event: 'connect_callback_failed', requestId: c.requestId, error: 'TypeError' }])
      expect(JSON.stringify(spy.mock.calls)).not.toContain('CANARY-cb')
    } finally {
      spy.mockRestore()
    }
  })

  it('a thrown listAccounts after an accepted failure records failed: the row and its line land, the redirect happens', async () => {
    const p = await anAdmin()
    const { hub } = fakeHub({ complete: { ok: false, error: { code: 'scope_mismatch', message: 'x' } } })
    await start(p)
    const throwing: ConnectBinding = {
      ...hub,
      listAccounts: async () => {
        throw new Error('rpc lost')
      },
    }
    const before = await lastLineId(db)
    const res = await callback(p, throwing, `code=c&state=${STATE}`)
    expect(res.headers.get('Location')).toBe('/tools/mcp?connect_error=scope_mismatch')
    expect(await row()).toMatchObject({ last_state: 'failed', rev: 2 })
    expect((await linesSince(db, before)).map(l => JSON.parse(l.args_json))).toEqual([{ accountId: SLACK, outcome: 'scope_mismatch' }])
  })

  it('a state the hub refuses writes nothing; an unreadable prefix redirects to /tools', async () => {
    const p = await anAdmin()
    const { hub } = fakeHub({ complete: { ok: false, error: { code: 'state_invalid', message: 'x' } }, fail: { ok: true, value: { accountId: null } } })
    const before = await lastLineId(db)
    expect((await callback(p, hub, `code=c&state=${STATE}`)).headers.get('Location')).toBe('/tools/mcp?connect_error=state_invalid')
    expect((await callback(p, hub, 'code=c&state=not-a-state')).headers.get('Location')).toBe('/tools?connect_error=state_invalid')
    expect((await callback(p, hub, 'error=access_denied&state=nope')).headers.get('Location')).toBe('/tools?connect_error=state_invalid')
    expect((await callback(p, hub, 'state=only')).headers.get('Location')).toBe('/tools?connect_error=state_invalid')
    expect(await row()).toBeNull()
    expect(await linesSince(db, before)).toEqual([])
  })

  it('a forged prefix only changes the redirect path, never the outcome or what is written (failure 4)', async () => {
    const p = await anAdmin()
    const { hub, calls } = fakeHub({ complete: { ok: false, error: { code: 'state_invalid', message: 'x' } } })
    const before = await lastLineId(db)
    const res = await callback(p, hub, `code=c&state=${FORGED}`)
    expect(res.headers.get('Location')).toBe('/tools/shopify?connect_error=state_invalid')
    expect(calls.map(c => c.method)).toEqual(['completeConnect'])
    expect(await db.prepare('SELECT COUNT(*) AS n FROM connector_accounts').first<number>('n')).toBe(0)
    expect(await linesSince(db, before)).toEqual([])
    expect(stateAccountHint(FORGED)).toBe('shopify:store')
    expect(stateAccountHint(STATE)).toBe(SLACK)
    expect(stateAccountHint(`${btoa('Not An Id')}.x`)).toBeNull()
  })

  it('a hub code outside the closed list redirects as internal', async () => {
    const p = await anAdmin()
    const { hub } = fakeHub({ complete: { ok: false, error: { code: '<b>raw</b>' as HubErrorCode, message: '' } } })
    expect((await callback(p, hub, `code=c&state=${STATE}`)).headers.get('Location')).toBe('/tools/mcp?connect_error=internal')
  })
})

describe('the store writes a change and its line together (failure 5)', () => {
  it('a broken audit insert rolls the row change back', async () => {
    const broken = openStores(env, brokenAudit)
    const p = await anAdmin()
    const { hub } = fakeHub()
    await expect(callback(p, hub, `code=c&state=${STATE}`, broken)).rejects.toThrow()
    expect(await row()).toBeNull()
  })

  it('W3 functions: list, recordPause (line only), recordDisconnect (row and line, rev + 1)', async () => {
    const p = await anAdmin()
    const at = { actorId: (p as { memberId: string }).memberId, requestId: reqId(), nowMs: T }
    await stores.connectors.connectStarted(SLACK, 'slack', at)
    const before = await lastLineId(db)
    await stores.connectors.recordPause(SLACK, { action: 'tools.connect_start', accountId: SLACK }, { ...at, requestId: reqId() })
    expect((await row())!.rev).toBe(1)
    await stores.connectors.recordDisconnect(SLACK, 'slack', { action: 'tools.connect', accountId: SLACK, outcome: 'ok' }, { ...at, requestId: reqId(), nowMs: T + 5 })
    expect(await stores.connectors.list()).toEqual([
      expect.objectContaining({ accountId: SLACK, lastState: 'disconnected', disconnectedBy: at.actorId, disconnectedAtMs: T + 5, rev: 2 }),
    ])
    expect((await linesSince(db, before)).map(l => l.target_kind)).toEqual(['connector', 'connector'])
  })
})

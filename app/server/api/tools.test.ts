// The Tools routes: route C's merge rules, route D and E's guards and audit lines. The hub is a fake and every
// expected value is written by hand (the oracle), never derived from the code under test. Ways it can fail, first:
//  1. a tool is listed that the hub didn't return, or one it says isn't configured;
//  2. an abandoned `connecting` row (past the 10-minute TTL) sticks in `beingConnected`;
//  3. a failed account or one that needs a reconnect reads as healthy; `connection` names a tool not in `connected`;
//  4. a Member reaches the hub on D or E, or an Admin can't; Shopify is disconnected; an audit line is written for a refused write
//     or goes missing for a made one; `revoked: false` is hidden.
import fc from 'fast-check'
import { describe, expect, it, vi } from 'vitest'
import type { Principal } from '../auth/index.ts'
import type { HandlerContext } from '../routes.ts'
import { catalogEntry } from '../../shared/catalog.ts'
import { ToolsDataSchema } from '../../shared/contract/tools.ts'
import { HubConnectionSchema } from '../db/tool-connections.ts'
import type { UnreadableConnection } from '../db/tool-connections.ts'
import { CONNECT_STATE_TTL_MS, buildToolsData, failureReason, toolsConnectionsOf, toolsHandlers } from './tools.ts'
import type { AccountSummary, ConnectionView, HubError } from '../../hub/index/contract.ts'
import type { ConnectorAccountRow, RuntimeConnection, ToolPause, ToolsAuditArgs, ToolsDeps, ToolsGateway } from './tools.ts'

const NOW = Date.parse('2026-11-20T12:00:00.000Z')
const inst = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })
const MIN = 60_000

/** The brand's Slack: a connection (`mcp:<slug>`) the hub's account list marks `slack` (open-tools T3b). */
const SLACK = 'mcp:teamslack'
const acct = (accountId: string, over: Partial<AccountSummary['status']> = {}, configured = true): AccountSummary => ({
  accountId, connector: accountId === SLACK ? 'slack' : accountId.split(':')[0]!, configured,
  status: {
    accountId, state: 'active', kid: null, expiresAt: null, scopes: [], lastError: null, paused: false, kind: accountId.startsWith('mcp:') ? 'mcp_runtime' : 'client_credentials',
    connectedBy: null, connectedAt: null, revokeFailedAt: null, needsReconnect: false, ...over,
  },
})
const row = (accountId: string, lastState: ConnectorAccountRow['lastState'], lastStateAtMs: number, over: Partial<ConnectorAccountRow> = {}): ConnectorAccountRow =>
  ({ accountId, connector: accountId.split(':')[0]!, lastState, lastStateAtMs, connectedBy: null, connectedAtMs: null, ...over })

describe('route C: the merge', () => {
  it('Shopify active and the brand\'s Slack connection active: Shopify connected, Slack a channel only, nothing else', () => {
    const data = buildToolsData({
      accounts: [acct('shopify:store', { connectedAt: inst(NOW - 3 * 86_400_000) }), acct(SLACK, { connectedAt: inst(NOW - 86_400_000), connectedBy: 'm_admin1' })],
      rows: [], nowMs: NOW,
    })
    expect(data.connected).toEqual(['shopify'])
    expect(data.beingConnected).toEqual([])
    expect(data.connection).toEqual({})
    expect(data.catalog).toEqual([])
    expect(data.readDone).toBe(1)
    expect(data.channels.map(c => [c.key, c.since.ms])).toEqual([['slack', NOW - 86_400_000]])
    // Slack's own page is its connection's (listed from the connections sync), never a catalog entry's.
    expect(Object.keys(data.details)).toEqual(['shopify'])
    expect(data.details.shopify).toMatchObject({ paused: false })
    expect(data.details.shopify!.canDisconnect).toBeUndefined()
    expect(ToolsDataSchema.safeParse(data).success).toBe(true)
  })
  it('a tool the hub did not return, or says is not configured, is not listed at all', () => {
    const none = buildToolsData({ accounts: [], rows: [row('mcp:teamslack', 'connected', NOW)], nowMs: NOW })
    expect(none).toMatchObject({ connected: [], beingConnected: [], catalog: [], details: {}, channels: [], readDone: 0 })
    const off = buildToolsData({ accounts: [acct('mcp:teamslack', {}, false)], rows: [], nowMs: NOW })
    expect(off.details).toEqual({})
    expect(off.catalog).toEqual([])
  })
  it('a configured account nobody has connected is in the catalog, not in connected', () => {
    const d = buildToolsData({ accounts: [acct('shopify:store', { state: 'empty' })], rows: [], nowMs: NOW })
    expect(d.connected).toEqual([])
    expect(d.catalog.map(c => [c.k, c.name, c.accountId])).toEqual([['shopify', 'Shopify', 'shopify:store']])
    expect(d.channels).toEqual([])
    // A catalog tool has no details (the UI's rule: details are for tools connected or being connected).
    expect(d.details).toEqual({})
  })
  it('a connecting row 2 minutes old is being connected; one 11 minutes old is not; exactly 10 minutes still is', () => {
    const at = (ageMs: number) => buildToolsData({ accounts: [acct('shopify:store', { state: 'empty' })], rows: [row('shopify:store', 'connecting', NOW - ageMs)], nowMs: NOW })
    expect(at(2 * MIN).beingConnected).toEqual(['shopify'])
    expect(at(2 * MIN).catalog).toEqual([])
    expect(at(11 * MIN).catalog.map(c => c.k)).toEqual(['shopify'])
    expect(Object.keys(at(11 * MIN).details)).toEqual(['shopify'])
    expect(at(2 * MIN).details.shopify!.liveBy).toEqual(inst(NOW - 2 * MIN + 10 * MIN))
    expect(at(11 * MIN).beingConnected).toEqual([])
    expect(at(10 * MIN).beingConnected).toEqual(['shopify'])
    expect(CONNECT_STATE_TTL_MS).toBe(10 * MIN)
  })
  it('a failed login stays listed as connected and is reported disconnected since its error', () => {
    const d = buildToolsData({ accounts: [acct('shopify:store', { state: 'failed', connectedAt: inst(NOW - 60 * MIN), lastError: { code: 'credentials_rejected', at: inst(NOW - 5 * MIN) } })], rows: [], nowMs: NOW })
    expect(d.connected).toEqual(['shopify'])
    expect(d.connection).toEqual({ shopify: { status: 'disconnected', since: inst(NOW - 5 * MIN) } })
  })
  it('an account whose scopes changed (needsReconnect) reads disconnected and is no channel', () => {
    const d = buildToolsData({ accounts: [acct('shopify:store', { needsReconnect: true, connectedAt: inst(NOW - 9 * MIN) })], rows: [row('shopify:store', 'connected', NOW - 7 * MIN)], nowMs: NOW })
    expect(d.connected).toEqual(['shopify'])
    expect(d.connection).toEqual({ shopify: { status: 'disconnected', since: inst(NOW - 7 * MIN) } })
    expect(buildToolsData({ accounts: [acct(SLACK, { needsReconnect: true, connectedAt: inst(NOW - 9 * MIN) })], rows: [], nowMs: NOW }).channels).toEqual([])
  })
  it('paused comes from the hub; a failed revoke is reported; a paused Slack is still a channel', () => {
    const d = buildToolsData({ accounts: [acct('shopify:store', { paused: true, revokeFailedAt: inst(NOW - MIN), connectedAt: inst(NOW - 2 * MIN) })], rows: [], nowMs: NOW })
    expect(d.details.shopify).toMatchObject({ paused: true, revokeFailed: true })
    const slack = buildToolsData({ accounts: [acct(SLACK, { paused: true, connectedAt: inst(NOW - 2 * MIN) })], rows: [], nowMs: NOW })
    expect(slack.channels.map(c => c.key)).toEqual(['slack'])
  })
  it('a paused tool carries who paused it and when from its newest pause line, and never when it is not paused', () => {
    const at = NOW - 5 * MIN
    const paused = buildToolsData({
      accounts: [acct('shopify:store', { paused: true, connectedAt: inst(NOW - 60 * MIN) })], rows: [], nowMs: NOW,
      pauses: { 'shopify:store': { by: 'm_admin1', atMs: at } },
    })
    expect(paused.details.shopify).toMatchObject({ paused: true, pausedBy: 'm_admin1', pausedAt: inst(at) })
    const running = buildToolsData({
      accounts: [acct('shopify:store', { paused: false, connectedAt: inst(NOW - 60 * MIN) })], rows: [], nowMs: NOW,
      pauses: { 'shopify:store': { by: 'm_admin1', atMs: at } },
    })
    expect([running.details.shopify!.pausedBy, running.details.shopify!.pausedAt]).toEqual([undefined, undefined])
    const conn = buildToolsData({
      accounts: [], rows: [], nowMs: NOW, pauses: { 'mcp:desk': { by: 'm_admin1', atMs: at } },
      connections: [{ id: 'mcp:desk', name: 'Desk', about: '', state: 'live', path: 'key', trusted: false, paused: true, changed: 0, owner: null }],
    })
    expect(conn.details['mcp:desk']).toMatchObject({ paused: true, pausedBy: 'm_admin1', pausedAt: inst(at) })
  })
  it('a failed tool with a fresh connecting row is in connected (failed) AND in beingConnected: a reconnect is in progress', () => {
    const d = buildToolsData({
      accounts: [acct('shopify:store', { state: 'failed', connectedAt: inst(NOW - 60 * MIN), lastError: { code: 'credentials_rejected', at: inst(NOW - 30 * MIN) } })],
      rows: [row('shopify:store', 'connecting', NOW - MIN)], nowMs: NOW,
    })
    expect(d.connected).toEqual(['shopify'])
    expect(d.beingConnected).toEqual(['shopify'])
    expect(d.connection).toEqual({ shopify: { status: 'disconnected', since: inst(NOW - 30 * MIN) } })
    const r = buildToolsData({ accounts: [acct('shopify:store', { needsReconnect: true, connectedAt: inst(NOW - 60 * MIN) })], rows: [row('shopify:store', 'connecting', NOW - MIN)], nowMs: NOW })
    expect([r.connected, r.beingConnected, Object.keys(r.connection)]).toEqual([['shopify'], ['shopify'], ['shopify']])
  })
  it('no time is invented: since falls back to the row, then the hub connect time, never the clock; a channel needs a time', () => {
    const failed = (rows: ConnectorAccountRow[], over: Partial<AccountSummary['status']> = {}) =>
      buildToolsData({ accounts: [acct('shopify:store', { state: 'failed', ...over })], rows, nowMs: NOW }).connection.shopify?.since
    expect(failed([row('shopify:store', 'failed', NOW - 20 * MIN)], { connectedAt: inst(NOW - 60 * MIN) })).toEqual(inst(NOW - 20 * MIN))
    expect(failed([row('shopify:store', 'failed', NOW - 20 * MIN, { connectedAtMs: NOW - 60 * MIN })])).toEqual(inst(NOW - 20 * MIN))
    expect(failed([], { connectedAt: inst(NOW - 40 * MIN) })).toEqual(inst(NOW - 40 * MIN))
    // With no connect time anywhere it was never connected (a failed first grant): not connected, so no epoch "since".
    expect(failed([])).toBeUndefined()
    // The Slack channel's time is the hub's connection date alone: a row never stands in for it.
    const slack = (rows: ConnectorAccountRow[], over: Partial<AccountSummary['status']> = {}) =>
      buildToolsData({ accounts: [acct(SLACK, over)], rows, nowMs: NOW }).channels.map(c => c.since)
    expect(slack([row(SLACK, 'connected', NOW - 3 * MIN)])).toEqual([])
    expect(slack([], { connectedAt: inst(NOW - 8 * MIN) })).toEqual([inst(NOW - 8 * MIN)])
    expect(slack([])).toEqual([])
  })
  it('a disconnected tool (hub state, row) keeps its details, with the failed revoke, and is a catalog entry to connect again', () => {
    const d = buildToolsData({
      accounts: [acct('shopify:store', { state: 'disconnected', revokeFailedAt: inst(NOW - MIN) })],
      rows: [row('shopify:store', 'disconnected', NOW - MIN)], nowMs: NOW,
    })
    expect(d.connected).toEqual([])
    expect(d.channels).toEqual([])
    expect(d.catalog.map(c => [c.k, c.accountId])).toEqual([['shopify', 'shopify:store']])
    expect(d.details.shopify).toMatchObject({ accountId: 'shopify:store', revokeFailed: true })
    expect(d.details.shopify!.since).toBeUndefined()
  })
  it('the hub alone: a disconnected or failed account with NO row still shows (state from the hub, no time invented)', () => {
    const off = buildToolsData({ accounts: [acct('shopify:store', { state: 'disconnected', revokeFailedAt: inst(NOW - MIN) })], rows: [], nowMs: NOW })
    expect(off.connected).toEqual([])
    expect(off.details.shopify).toMatchObject({ accountId: 'shopify:store', revokeFailed: true })
    expect(off.catalog.map(c => c.k)).toEqual(['shopify'])
    // A failed account with no connect time from the hub or a row was never connected (connected
    // implies since). Its details stay, so its page opens, and it reads as a catalog entry, not as a connected tool.
    const lost = buildToolsData({ accounts: [acct('shopify:store', { state: 'failed' })], rows: [], nowMs: NOW })
    expect(lost.connected).toEqual([])
    expect(lost.connection).toEqual({})
    expect(Object.keys(lost.details)).toEqual(['shopify'])
    expect(lost.catalog.map(c => c.k)).toEqual(['shopify'])
    const was = buildToolsData({ accounts: [acct('shopify:store', { state: 'failed', connectedAt: inst(NOW - 60 * MIN) })], rows: [], nowMs: NOW })
    expect(was.connected).toEqual(['shopify'])
    expect(was.connection).toEqual({ shopify: { status: 'disconnected', since: inst(NOW - 60 * MIN) } })
  })
  it('a first connect that failed or was declined leaves a row but no hub state: the details stay, so its page opens', () => {
    for (const lastState of ['never', 'failed', 'disconnected'] as const) {
      const d = buildToolsData({ accounts: [acct('shopify:store', { state: 'empty' })], rows: [row('shopify:store', lastState, NOW - MIN)], nowMs: NOW })
      expect(Object.keys(d.details), lastState).toEqual(['shopify'])
      expect(d.catalog.map(c => c.k), lastState).toEqual(['shopify'])
      expect(d.connected).toEqual([])
    }
  })
  it('readDone counts only tools the agent can read now: active, not paused, no reconnect needed', () => {
    const at = { connectedAt: inst(NOW - 60 * MIN) }
    // The brand's Slack connection beside it is never counted here (a connection's reads are its own page's).
    const n = (over: Partial<AccountSummary['status']>) => buildToolsData({ accounts: [acct('shopify:store', { ...at, ...over }), acct(SLACK, at)], rows: [], nowMs: NOW }).readDone
    expect(n({})).toBe(1)
    expect(n({ paused: true })).toBe(0)
    expect(n({ needsReconnect: true })).toBe(0)
    expect(n({ state: 'failed' })).toBe(0)
    expect(n({ state: 'empty' })).toBe(0)
  })
  it('two hub rows for one account id give one entry; an account id the catalog does not know is never listed', () => {
    const twice = (id: string) => [acct(id, { connectedAt: inst(NOW - MIN) }), acct(id, { connectedAt: inst(NOW - MIN) })]
    const d = buildToolsData({ accounts: [...twice('shopify:store'), ...twice(SLACK), acct('zendesk:main')], rows: [], nowMs: NOW })
    expect(d.connected).toEqual(['shopify'])
    expect(Object.keys(d.details)).toEqual(['shopify'])
    expect(d.channels).toHaveLength(1)
  })
  it('property: every listed key names an account the hub returned and configured; connection is a subset of connected', () => {
    const state = fc.constantFrom('empty', 'active', 'failed', 'disconnected' as const)
    const summary = (id: string) => fc.record({ state, paused: fc.boolean(), needsReconnect: fc.boolean(), configured: fc.boolean(), present: fc.boolean() })
      .map(r => (r.present ? [acct(id, { state: r.state, paused: r.paused, needsReconnect: r.needsReconnect, lastError: r.state === 'failed' ? { code: 'credentials_rejected' as const, at: inst(NOW - MIN) } : null }, r.configured)] : []))
    const rowFor = (id: string) => fc.option(fc.record({ s: fc.constantFrom('never', 'connecting', 'connected', 'failed', 'disconnected' as const), age: fc.integer({ min: 0, max: 30 * MIN }) }), { nil: undefined })
      .map(r => (r ? [row(id, r.s, NOW - r.age)] : []))
    fc.assert(fc.property(summary('shopify:store'), summary('mcp:teamslack'), rowFor('shopify:store'), rowFor('mcp:teamslack'), (a, b, c, d) => {
      const accounts = [...a, ...b]
      const data = buildToolsData({ accounts, rows: [...c, ...d], nowMs: NOW })
      const returned = new Set(accounts.filter(x => x.configured).map(x => x.connector))
      const keys = [...data.connected, ...data.beingConnected, ...Object.keys(data.connection), ...Object.keys(data.details), ...data.catalog.map(x => x.k), ...data.channels.map(x => x.key)]
      for (const k of keys) expect(returned.has(k)).toBe(true)
      for (const k of Object.keys(data.connection)) expect(data.connected).toContain(k)
      for (const k of data.beingConnected) expect(Object.keys(data.details)).toContain(k)
      expect(ToolsDataSchema.safeParse(data).success).toBe(true)
    }), { numRuns: 300 })
  })
  // Shopify active with no connect time and no row was listed as
  // connected with no `since`, and the client's sinceLine threw for the whole screen. Ways it can fail: a connected tool
  // with no `since`; a `since` that is the clock (moves between reads).
  it('an active client-credentials account with no row: since is the hub connect time, the same on every read', () => {
    const read = (nowMs: number) => buildToolsData({ accounts: [acct('shopify:store', { connectedAt: inst(NOW - 2 * 86_400_000) })], rows: [], nowMs })
    expect(read(NOW).connected).toEqual(['shopify'])
    expect(read(NOW).details.shopify!.since).toEqual(inst(NOW - 2 * 86_400_000))
    expect(read(NOW + 3 * 3_600_000).details.shopify!.since).toEqual(read(NOW).details.shopify!.since)
  })
  it('property: connected implies since (the contract the client reads); a tool with no honest date is not listed as connected', () => {
    const state = fc.constantFrom('empty', 'active', 'failed', 'disconnected' as const)
    const summary = (id: string) => fc.record({ state, needsReconnect: fc.boolean(), at: fc.option(fc.integer({ min: 0, max: 30 * MIN }), { nil: null }) })
      .map(r => [acct(id, { state: r.state, needsReconnect: r.needsReconnect, connectedAt: r.at === null ? null : inst(NOW - r.at) })])
    const rowFor = (id: string) => fc.option(fc.record({ s: fc.constantFrom('never', 'connecting', 'connected', 'failed', 'disconnected' as const), age: fc.integer({ min: 0, max: 30 * MIN }), at: fc.option(fc.integer({ min: 0, max: 30 * MIN }), { nil: null }) }), { nil: undefined })
      .map(r => (r ? [row(id, r.s, NOW - r.age, { connectedAtMs: r.at === null ? null : NOW - r.at })] : []))
    fc.assert(fc.property(summary('shopify:store'), summary('mcp:teamslack'), rowFor('shopify:store'), rowFor('mcp:teamslack'), (a, b, c, d) => {
      const data = buildToolsData({ accounts: [...a, ...b], rows: [...c, ...d], nowMs: NOW })
      for (const k of data.connected) expect(data.details[k]?.since, k).toBeDefined()
    }), { numRuns: 300 })
    const none = buildToolsData({ accounts: [acct('shopify:store')], rows: [], nowMs: NOW })
    expect(none.connected).toEqual([])
    expect(none.catalog.map(c => c.k)).toEqual(['shopify'])
  })
  // A first grant that failed (never held a token) must not read as a plain "Not connected": the details
  // carry when its login failed, so the page says so. Ways it can fail: the failure time is dropped; a connected tool
  // also carries it; a time is invented when the hub gave none.
  it('a failed account never connected: not in connected, its details carry loginFailedAt from the hub error, else nothing', () => {
    const shop = buildToolsData({ accounts: [acct('shopify:store', { state: 'failed', lastError: { code: 'credentials_rejected', at: inst(NOW - 5 * MIN) } })], rows: [], nowMs: NOW })
    expect(shop.connected).toEqual([])
    expect(shop.details.shopify!.loginFailedAt).toEqual(inst(NOW - 5 * MIN))
    expect(buildToolsData({ accounts: [acct('shopify:store', { state: 'failed' })], rows: [], nowMs: NOW }).details.shopify!.loginFailedAt).toBeUndefined()
    const was = buildToolsData({ accounts: [acct('shopify:store', { state: 'failed', connectedAt: inst(NOW - 60 * MIN), lastError: { code: 'credentials_rejected', at: inst(NOW - 5 * MIN) } })], rows: [], nowMs: NOW })
    expect(was.details.shopify!.loginFailedAt).toBeUndefined()
    expect(ToolsDataSchema.safeParse(shop).success).toBe(true)
  })
  // The row-time fallback comes only from a `connected` row, so a failure time never shows as a
  // connected date.
  it('a failed hub account with a failed row and no connect time is not connected; the row failure time is never its since', () => {
    for (const lastState of ['failed', 'never', 'disconnected', 'connecting'] as const) {
      const d = buildToolsData({ accounts: [acct('shopify:store', { state: 'failed', lastError: { code: 'credentials_rejected', at: inst(NOW - 4 * MIN) } })], rows: [row('shopify:store', lastState, NOW - 20 * MIN)], nowMs: NOW })
      expect(d.connected, lastState).toEqual([])
      expect(d.details.shopify!.since, lastState).toBeUndefined()
      expect(d.details.shopify!.loginFailedAt, lastState).toEqual(inst(NOW - 4 * MIN))
    }
    const active = buildToolsData({ accounts: [acct('shopify:store')], rows: [row('shopify:store', 'failed', NOW - 20 * MIN)], nowMs: NOW })
    expect(active.connected).toEqual([])
    expect(active.channels).toEqual([])
  })
  it('an active account with no connect time but a row time is connected since the row time', () => {
    const d = buildToolsData({ accounts: [acct('shopify:store')], rows: [row('shopify:store', 'connected', NOW - 3 * MIN)], nowMs: NOW })
    expect(d.connected).toEqual(['shopify'])
    expect(d.details.shopify!.since).toEqual(inst(NOW - 3 * MIN))
  })
})


// ---- Routes D and E ----

const admin: Principal = { kind: 'person', memberId: 'm_admin1', role: 'admin', subject: 's', requestId: 'req-1', expMs: NOW + MIN }
const member: Principal = { kind: 'person', memberId: 'm_member1', role: 'member', subject: 's', requestId: 'req-1', expMs: NOW + MIN }

interface FakeOpts {
  revoked?: boolean
  /** The hub's error on every call. */
  hubFails?: HubError
  /** Over Shopify's hub state. */
  shopify?: Partial<AccountSummary['status']>
  rows?: ConnectorAccountRow[]
  /** The write operations enabled for the brand (`permission_ceiling`). None by default (N2). */
  enabled?: string[]
  /** The first row write throws (a failed D1 batch). */
  rowWriteFailsOnce?: boolean
  /** What route C's connections sync reads (none by default), its refusal, or what it throws. */
  connections?: RuntimeConnection[] | { code: string } | { throws: Error }
  /** What the hub listed but couldn't read, beside `connections`. */
  unreadable?: UnreadableConnection[]
  /** The order route C's reads start and end in. */
  order?: string[]
  /** The newest pause lines by account id (route C's pausedBy/pausedAt). */
  pauses?: Record<string, ToolPause>
}

function fake(o: FakeOpts = {}) {
  const hubCalls: string[] = []
  const lines: { at: unknown; target: string; line: ToolsAuditArgs }[] = []
  const rowWrites: { accountId: string; connector: string }[] = []
  let failNext = o.rowWriteFailsOnce ?? false
  const fail = () => ({ ok: false as const, error: o.hubFails! })
  const gateway: ToolsGateway = {
    listAccounts: async () => {
      o.order?.push('list:start')
      await Promise.resolve()
      o.order?.push('list:end')
      return o.hubFails ? fail() : { ok: true, value: [acct(SLACK, { connectedAt: inst(NOW - 60 * MIN) }), acct('shopify:store', { connectedAt: inst(NOW - 60 * MIN), ...o.shopify })] }
    },
    setPaused: async (_s, id, paused) => { hubCalls.push(`pause:${id}:${paused}`); return o.hubFails ? fail() : { ok: true, value: { paused } } },
    disconnect: async (_s, id) => { hubCalls.push(`disconnect:${id}`); return o.hubFails ? fail() : { ok: true, value: { revoked: o.revoked ?? true } } },
  }
  const deps: ToolsDeps = {
    gateway,
    connections: {
      sync: async () => {
        o.order?.push('sync:start')
        const c = o.connections ?? []
        if ('throws' in c) throw c.throws
        return Array.isArray(c) ? { ok: true, listed: c, ...(o.unreadable === undefined ? {} : { unreadable: o.unreadable }) } : { ok: false, code: c.code }
      },
    },
    accounts: {
      list: async () => o.rows ?? [],
      enabledOperations: async () => o.enabled ?? [],
      recordPause: async (at, target, line) => { lines.push({ at, target, line }) },
      lastPauses: async () => o.pauses ?? {},
      lastStoreRead: async () => null,
      recordDisconnect: async (at, accountId, connector, line) => {
        if (failNext) { failNext = false; throw new Error('D1 batch failed') }
        rowWrites.push({ accountId, connector })
        lines.push({ at, target: accountId, line })
      },
    },
  }
  return { hubCalls, lines, rowWrites, deps, handlers: toolsHandlers(() => deps) }
}

const ctx = (principal: Principal, method: string, path: string, params: Record<string, string>, body?: unknown, after?: Promise<unknown>[]): HandlerContext =>
  ({
    request: new Request(`https://x.test${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }),
    principal, params, requestId: 'req-1', nowMs: NOW, access: { requireObject: () => undefined },
    ctx: { waitUntil: (w: Promise<unknown>) => { after?.push(w) } } as unknown as ExecutionContext,
  }) as unknown as HandlerContext

const errBody = async (res: Response) => ((await res.json()) as { error: { code: string; reason?: string } }).error

// Route C lists each tool connected by address with the hub's word. Ways it can fail: a connection
// shows a state, trust or pause other than the hub's; it lands in `connected` with no date (the client throws on that),
// in the catalog or as a channel; a sync that can't read the hub is hidden behind a page that looks complete.
describe('route C: tools connected by address (Stage 1 M4-R2)', () => {
  const runtime = (id: string, over: Partial<RuntimeConnection> = {}): RuntimeConnection => ({
    id, name: 'Help desk', about: 'Tickets and replies', state: 'sign_in_again', path: 'signin', trusted: false, paused: true, changed: 2, owner: null, ...over,
  })
  it('carries the copy\'s tools left out to the connection\'s detail, and a detail without it has none', () => {
    const d = buildToolsData({ accounts: [], rows: [], nowMs: NOW, connections: [runtime('mcp:desk', { toolsLeftOut: true, paused: false }), runtime('mcp:notes', { paused: false })] })
    expect(d.details['mcp:desk']!.connection).toMatchObject({ leftOut: true })
    expect(d.details['mcp:notes']!.connection).not.toHaveProperty('leftOut')
    // A paused one lists nothing, so its mark can't clear: "Access paused" stands alone.
    const paused = buildToolsData({ accounts: [], rows: [], nowMs: NOW, connections: [runtime('mcp:desk', { toolsLeftOut: true, paused: true })] })
    expect(paused.details['mcp:desk']!.connection).not.toHaveProperty('leftOut')
    expect(ToolsDataSchema.safeParse(d).success).toBe(true)
  })
  it('says which connection runs on a connector Inhouse builds, and a detail reached by address says nothing', () => {
    const d = buildToolsData({ accounts: [], rows: [], nowMs: NOW, connections: [runtime('mcp:desk', { built: true }), runtime('mcp:notes')] })
    expect(d.details['mcp:desk']!.connection).toMatchObject({ built: true })
    expect(d.details['mcp:notes']!.connection).not.toHaveProperty('built')
    expect(ToolsDataSchema.safeParse(d).success).toBe(true)
  })
  it('a connection at a known address takes its catalog entry\'s category and questions; any other address has neither', () => {
    const d = buildToolsData({ accounts: [], rows: [], nowMs: NOW, connections: [runtime('mcp:klaviyo', { logo: 'klaviyo' }), runtime('mcp:notes')] })
    const known = catalogEntry('klaviyo')!
    expect(d.details['mcp:klaviyo']).toMatchObject({ category: known.category, ex: known.questions })
    expect(d.details['mcp:notes']).toMatchObject({ ex: [] })
    expect(d.details['mcp:notes']).not.toHaveProperty('category')
    expect(ToolsDataSchema.safeParse(d).success).toBe(true)
    // A category only a newer server knows reads as none, never as a list that can't be read.
    const newer = ToolsDataSchema.parse({ ...d, details: { ...d.details, 'mcp:notes': { ...d.details['mcp:notes']!, category: 'gardening' } } })
    expect(newer.details['mcp:notes']!.category).toBeUndefined()
  })
  it('carries the hub\'s failed try, refused scope and last read to the connection\'s detail, and a detail that carries none has none', () => {
    const d = buildToolsData({ accounts: [], rows: [], nowMs: NOW, connections: [
      runtime('mcp:desk', { lastError: 'unreachable', stepUp: true, lastReadAtMs: NOW - MIN }), runtime('mcp:notes'),
    ] })
    expect(d.details['mcp:desk']!.connection).toMatchObject({ lastError: 'unreachable', stepUp: true, lastRead: { ms: NOW - MIN, iso: new Date(NOW - MIN).toISOString() } })
    expect(d.details['mcp:notes']!.connection).not.toHaveProperty('lastError')
    expect(d.details['mcp:notes']!.connection).not.toHaveProperty('stepUp')
    expect(d.details['mcp:notes']!.connection).not.toHaveProperty('lastRead')
    expect(ToolsDataSchema.safeParse(d).success).toBe(true)
  })
  it('the store\'s last read is the agent\'s real one, and none is given for a call its ended login refused or a store that isn\'t connected', () => {
    const at = (lastStoreRead: number | null, status: Partial<AccountSummary['status']> = {}) =>
      buildToolsData({ accounts: [acct('shopify:store', { connectedAt: inst(NOW - 60 * MIN), ...status })], rows: [], nowMs: NOW, lastStoreRead }).lastRead
    expect(at(NOW - MIN)).toEqual({ default: inst(0), shopify: inst(NOW - MIN) })
    expect(at(null)).toEqual({ default: inst(0) })
    const lost = { state: 'failed' as const, lastError: { code: 'credentials_rejected' as const, at: inst(NOW - 2 * MIN) } }
    expect(at(NOW - MIN, lost)).toEqual({ default: inst(0) })
    expect(at(NOW - 3 * MIN, lost).shopify).toEqual(inst(NOW - 3 * MIN))
    expect(at(NOW - MIN, { state: 'empty', connectedAt: null })).toEqual({ default: inst(0) })
    // From before the store was connected (again): another connection's read.
    expect(at(NOW - 61 * MIN)).toEqual({ default: inst(0) })
    expect(at(NOW - 60 * MIN).shopify).toEqual(inst(NOW - 60 * MIN))
  })

  it('the sync carries the hub\'s lastError (as a connect reason), stepUp and lastReadAtMs through, and a shape it can\'t read costs that line only', async () => {
    const hub = (over: Record<string, unknown>) => ({
      accountId: 'mcp:desk', slug: 'desk', generation: 1, policyRev: 1, transport: 'https', path: 'signin', connector: null, trusted: false, paused: false,
      state: 'waiting_signin', list: null, tools: [], owner: null, ...over,
    })
    const run = async (over: Record<string, unknown>, toolsLeftOut = false) => {
      const store = { sync: async () => ({ ok: true as const, listed: [{ hub: HubConnectionSchema.parse(hub(over)), text: { name: 'Desk', about: '' }, toolsLeftOut }] }) }
      const r = await toolsConnectionsOf({}, store as never).sync({ requestId: 'r', now: () => NOW })
      if (!r.ok) throw new Error('sync failed')
      return r.listed[0]!
    }
    expect(await run({ lastError: { code: 'upstream_unavailable', atMs: 5 }, stepUp: ['read:orders'], lastReadAtMs: 9 })).toMatchObject({ lastError: 'unreachable', stepUp: true, lastReadAtMs: 9 })
    const plain = await run({ lastError: null, stepUp: [], lastReadAtMs: null })
    expect(plain).not.toHaveProperty('lastError'); expect(plain).not.toHaveProperty('stepUp'); expect(plain).not.toHaveProperty('lastReadAtMs')
    expect(plain).not.toHaveProperty('toolsLeftOut')
    expect(await run({}, true)).toMatchObject({ toolsLeftOut: true })
    const odd = await run({ lastError: 'x', stepUp: 'y', lastReadAtMs: 'z' })
    expect(odd).toMatchObject({ id: 'mcp:desk', name: 'Desk' })
    expect(odd).not.toHaveProperty('lastError')
  })
  it('the connections port carries the unreadable entries the hub listed through to route C', async () => {
    const unreadable = [{ accountId: 'mcp:left', owner: 'm_owner' }]
    const store = { sync: async () => ({ ok: true as const, listed: [], unreadable }) }
    expect(await toolsConnectionsOf({}, store as never).sync({ requestId: 'r', now: () => NOW })).toEqual({ ok: true, listed: [], unreadable })
  })
  // Ways it can fail: a brand's old unfinished connect at a closed server still asks to be finished; one that has worked is
  // hidden with it; an open server's unfinished connect goes too.
  it('an unfinished connect at a server the catalog has closed isn\'t listed, whichever address or credential; one that ever connected, or an open server\'s, is', async () => {
    const XERO = 'https://mcp.xero.com/mcp'
    const listed = async (over: Record<string, unknown>, mcp: string) => {
      const hub = HubConnectionSchema.parse({
        accountId: 'mcp:desk', slug: 'desk', generation: 1, policyRev: 1, transport: 'https', path: 'signin', connector: null, trusted: false, paused: false,
        state: 'waiting_signin', list: null, tools: [], owner: null, destinations: { mcp }, ...over,
      })
      const connections = toolsConnectionsOf({}, { sync: async () => ({ ok: true as const, listed: [{ hub, text: { name: 'Desk', about: '' }, toolsLeftOut: false }] }) } as never)
      const h = toolsHandlers(() => ({ ...fake({}).deps, connections: { sync: at => connections.sync(at) } }))
      const { details } = ToolsDataSchema.parse(await (await h.listTools(ctx(admin, 'GET', '/api/tools', {}))).json())
      return Object.hasOwn(details, 'mcp:desk')
    }
    expect(await listed({}, XERO)).toBe(false)
    expect(await listed({ signedInAtMs: null, lastReadAtMs: null }, 'https://MCP.xero.com/mcp/')).toBe(false)
    expect(await listed({ state: 'waiting_key', path: 'key' }, 'https://mcp.squareup.com/mcp')).toBe(false)
    for (const state of ['needs_review', 'live', 'sign_in_again', 'unavailable']) expect(await listed({ state }, XERO), state).toBe(true)
    expect(await listed({ signedInAtMs: 5 }, XERO), 'signed out').toBe(true)
    expect(await listed({ state: 'waiting_key', path: 'key', lastReadAtMs: 5 }, XERO), 'its key dropped').toBe(true)
    expect(await listed({}, 'https://mcp.customer.io/mcp')).toBe(true)
  })
  it('a hub failure code with no connect reason of its own maps to "other"', () => {
    expect(failureReason('something_new')).toBe('other')
  })
  it('each is in details by its account id with the hub\'s word, and nowhere else', () => {
    const d = buildToolsData({ accounts: [acct('shopify:store', { connectedAt: inst(NOW - MIN) })], rows: [], nowMs: NOW, connections: [runtime('mcp:desk'), runtime('mcp:notes', { state: 'live', path: 'none', paused: false, trusted: true, changed: 0, name: 'notes', about: '' })] })
    expect(d.details['mcp:desk']).toEqual({
      accountId: 'mcp:desk', name: 'Help desk', desc: 'Tickets and replies', ex: [], read: '', draft: '', run: '', conn: '', site: '', paused: true,
      connection: { id: 'mcp:desk', state: 'sign_in_again', path: 'signin', trusted: false, changed: 2 },
    })
    expect(d.details['mcp:notes']!.connection).toEqual({ id: 'mcp:notes', state: 'live', path: 'none', trusted: true, changed: 0 })
    // A connection whose address earned a vendor logo carries its key (never the address).
    const slack = buildToolsData({ accounts: [], rows: [], nowMs: NOW, connections: [runtime('mcp:slackworkspace', { logo: 'slack' })] })
    expect(slack.details['mcp:slackworkspace']!.connection).toMatchObject({ logo: 'slack' })
    expect(ToolsDataSchema.safeParse(slack).success).toBe(true)
    expect(d.connected).toEqual(['shopify'])
    expect(d.beingConnected).toEqual([])
    expect(d.catalog).toEqual([])
    expect(d.channels).toEqual([])
    expect(d.connection).toEqual({})
    expect(d.readDone).toBe(1)
    expect(ToolsDataSchema.safeParse(d).success).toBe(true)
    // None given: none listed.
    expect(Object.keys(buildToolsData({ accounts: [], rows: [], nowMs: NOW }).details)).toEqual([])
  })
  it('the handler runs the sync beside the hub\'s account read, and lists what it read', async () => {
    const order: string[] = []
    const h = toolsHandlers(() => fake({ connections: [runtime('mcp:desk', { state: 'needs_review' })], order }).deps)
    const r = await h.listTools(ctx(member, 'GET', '/api/tools', {}))
    expect(r.status).toBe(200)
    const data = ToolsDataSchema.parse(await r.json())
    expect(data.details['mcp:desk']!.connection!.state).toBe('needs_review')
    expect(data.connectionsUnreadable).toBeUndefined()
    // The sync starts before the account read has answered: neither waits for the other.
    expect(order.indexOf('sync:start')).toBeLessThan(order.indexOf('list:end'))
  })
  it('the hub\'s account read, both D1 reads and the sync all start before any answers, and the answer is the one they give at once', async () => {
    const connections = [runtime('mcp:desk', { state: 'needs_review' })]
    const rows = [row('shopify:store', 'connected', NOW - 30 * MIN)]
    const enabled = ['shopify.order.tag_add']
    const at_once = await (await toolsHandlers(() => fake({ connections, rows, enabled }).deps).listTools(ctx(admin, 'GET', '/api/tools', {}))).json()
    const started: string[] = []
    let release!: () => void
    const gate = new Promise<void>(r => { release = r })
    const held = <A extends unknown[], T>(name: string, fn: (...a: A) => Promise<T>) => async (...a: A): Promise<T> => {
      started.push(name)
      await gate
      return fn(...a)
    }
    const f = fake({ connections, rows, enabled }).deps
    const deps: ToolsDeps = {
      ...f,
      gateway: { ...f.gateway, listAccounts: held('accounts', f.gateway.listAccounts) },
      accounts: { ...f.accounts, list: held('rows', f.accounts.list), enabledOperations: held('enabled', f.accounts.enabledOperations), lastPauses: held('pauses', f.accounts.lastPauses) },
      connections: { ...f.connections, sync: held('sync', f.connections.sync) },
    }
    const answer = toolsHandlers(() => deps).listTools(ctx(admin, 'GET', '/api/tools', {}))
    // Nothing has answered yet: a read that waited on another would not have started.
    await vi.waitFor(() => expect([...started].sort()).toEqual(['accounts', 'enabled', 'pauses', 'rows', 'sync']))
    release()
    expect(await (await answer).json()).toEqual(at_once)
  })
  it('the handler gives what the sync listed to the retry of removed members\' connections, and a retry that throws is logged, not fatal', async () => {
    const connections = [runtime('mcp:minedesk', { owner: 'm_gone' })]
    const f = fake({ connections })
    const seen: unknown[] = []
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const h = toolsHandlers(() => ({ ...f.deps, connections: { ...f.deps.connections, removeLeft: async (_c, listed) => { seen.push(listed); throw new Error('hub down') } } }))
    const after: Promise<unknown>[] = []
    const r = await h.listTools(ctx(admin, 'GET', '/api/tools', {}, undefined, after))
    expect(r.status).toBe(200)
    expect(seen).toEqual([connections])
    await Promise.all(after)
    expect(err).toHaveBeenCalledWith(expect.objectContaining({ event: 'owned_connections_retry_failed' }))
    err.mockRestore()
  })
  it('passes the unreadable entries to the retry and answers without waiting for it', async () => {
    const connections = [runtime('mcp:minedesk', { owner: 'm_gone' })]
    const unreadable = [{ accountId: 'mcp:left', owner: 'm_gone' }]
    const f = fake({ connections, unreadable })
    let release!: () => void
    const gate = new Promise<void>(r => { release = r })
    const seen: unknown[] = []
    const h = toolsHandlers(() => ({ ...f.deps, connections: { ...f.deps.connections, removeLeft: async (_c, listed, named) => { seen.push([listed, named]); await gate } } }))
    const after: Promise<unknown>[] = []
    const r = await h.listTools(ctx(admin, 'GET', '/api/tools', {}, undefined, after))
    expect(r.status).toBe(200)
    expect(seen).toEqual([[connections, unreadable]])
    release()
    await Promise.all(after)
  })
  it('a personal connection is listed to its owner only, as theirs; another Admin never sees it', async () => {
    const otherAdmin: Principal = { ...admin, memberId: 'm_admin2' }
    const connections = [runtime('mcp:minedesk', { owner: 'm_admin1' }), runtime('mcp:teamdesk')]
    const h = toolsHandlers(() => fake({ connections }).deps)
    const seen = async (p: Principal) => ToolsDataSchema.parse(await (await h.listTools(ctx(p, 'GET', '/api/tools', {}))).json()).details
    const mine = await seen(admin)
    expect(mine['mcp:minedesk']!.connection).toMatchObject({ id: 'mcp:minedesk', personal: true })
    expect(mine['mcp:teamdesk']!.connection!.personal).toBeUndefined()
    for (const p of [otherAdmin, member]) {
      const d = await seen(p)
      expect(d['mcp:minedesk'], p.kind === 'person' ? p.memberId : '').toBeUndefined()
      expect(d['mcp:teamdesk']).toBeDefined()
    }
  })
  // A sync that fails (the hub refuses, the answer can't be read, D1 throws) never takes the Tools page
  // down. Ways it can fail: a non-200; the built-in tools missing; a runtime connection listed from stale D1 rows; the page
  // not told; nothing logged.
  it('a sync that fails answers 200 with the built-in tools, no runtime connection, the flag, and one logged error', async () => {
    const failures: [FakeOpts['connections'], Record<string, unknown>][] = [
      [{ code: 'upstream_unavailable' }, { code: 'upstream_unavailable' }],
      [{ code: 'internal' }, { code: 'internal' }],
      [{ throws: Object.assign(new Error('D1 failed'), { name: 'StoreUnavailableError' }) }, { error: expect.stringContaining('StoreUnavailableError') }],
    ]
    for (const [connections, logged] of failures) {
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        const r = await toolsHandlers(() => fake({ connections }).deps).listTools(ctx(member, 'GET', '/api/tools', {}))
        expect(r.status).toBe(200)
        const data = ToolsDataSchema.parse(await r.json())
        expect(data.connected).toEqual(['shopify'])
        expect(Object.keys(data.details).sort()).toEqual(['shopify'])
        expect(data.connectionsUnreadable).toBe(true)
        expect(spy.mock.calls).toEqual([[{ event: 'tool_connections_unreadable', requestId: 'req-1', ...logged }]])
      } finally {
        spy.mockRestore()
      }
    }
  })
})

// In test and eval builds route C's list reads through the test shop (`listView`), but pause and
// disconnect act on the hub's own accounts, so their "before" read must be the binding's, not the view's, or the audit
// line's no-change check compares against another account's state.
describe('route C reads the list view; D and E read the binding they act on', () => {
  it('a view that differs from the binding: C shows the view, D decides its audit line from the binding', async () => {
    const f = fake()
    const viewCalls: string[] = []
    const deps: ToolsDeps = {
      gateway: { ...f.deps.gateway },
      listView: { listAccounts: async () => { viewCalls.push('view'); return { ok: true, value: [acct('shopify:store', { connectedAt: inst(NOW - 60 * MIN), paused: true })] } } },
      accounts: f.deps.accounts,
      connections: f.deps.connections,
    }
    const h = toolsHandlers(() => deps)
    const listed = (await (await h.listTools(ctx(member, 'GET', '/api/tools', {}))).json()) as { connected: string[] }
    expect(listed.connected).toEqual(['shopify'])
    expect(viewCalls).toEqual(['view'])
    // The binding says Shopify isn't paused (the view says it is): pausing it is a change, so it writes its line.
    const res = await h.setToolPaused(ctx(admin, 'PUT', '/api/tools/shopify:store/paused', { accountId: 'shopify:store' }, { paused: true }))
    expect(res.status).toBe(200)
    expect(f.lines.map(l => l.line)).toEqual([{ action: 'tools.pause', accountId: 'shopify:store', paused: true }])
    await h.disconnectTool(ctx(admin, 'POST', '/api/tools/shopify:store/disconnect', { accountId: 'shopify:store' }, {}))
    expect(viewCalls, 'D and E never read the view').toEqual(['view'])
  })
})

describe('route C handler', () => {
  it('answers the merged list and ignores a query string; a hub failure maps to the API codes', async () => {
    const f = fake()
    for (const path of ['/api/tools', '/api/tools?x=1']) {
      const res = await f.handlers.listTools(ctx(member, 'GET', path, {}))
      expect(res.status).toBe(200)
      expect(((await res.json()) as { connected: string[] }).connected).toEqual(['shopify'])
    }
    const down = fake({ hubFails: { code: 'upstream_unavailable', message: 'm' } })
    expect((await down.handlers.listTools(ctx(member, 'GET', '/api/tools', {}))).status).toBe(503)
    const bad = fake({ hubFails: { code: 'internal', message: 'm' } })
    expect((await bad.handlers.listTools(ctx(member, 'GET', '/api/tools', {}))).status).toBe(500)
  })
  it('route C exposes who paused a paused tool and when from its audit line', async () => {
    const at = NOW - 5 * MIN
    const f = fake({ shopify: { paused: true }, pauses: { 'shopify:store': { by: 'm_admin1', atMs: at } } })
    const body = (await (await f.handlers.listTools(ctx(member, 'GET', '/api/tools', {}))).json()) as { details: Record<string, { pausedBy?: string; pausedAt?: { ms: number } }> }
    expect(body.details.shopify).toMatchObject({ pausedBy: 'm_admin1', pausedAt: { ms: at } })
  })
  // The product's tool page offers drafting only for a tool the agent may act on.
  it('a tool acts only while one of its write operations is enabled; none is the default', async () => {
    const acts = async (enabled?: string[]) => {
      const body = (await (await fake({ enabled }).handlers.listTools(ctx(member, 'GET', '/api/tools', {}))).json()) as { details: Record<string, { acts?: boolean }> }
      return body.details.shopify?.acts
    }
    expect(await acts()).toBeUndefined()
    expect(await acts(['slack.channel.post'])).toBeUndefined()
    expect(await acts(['shopify.order.tag_add'])).toBe(true)
    expect(ToolsDataSchema.safeParse(buildToolsData({ accounts: [acct('shopify:store', { connectedAt: inst(NOW - MIN) })], rows: [], nowMs: NOW, enabled: ['shopify.order.tag_add'] })).success).toBe(true)
  })
  it('the hub rate limit is a 429 rate_limited carrying Retry-After in whole seconds', async () => {
    const f = fake({ hubFails: { code: 'rate_limited', message: 'm', retryAfterMs: 2500 } })
    const res = await f.handlers.listTools(ctx(member, 'GET', '/api/tools', {}))
    expect(res.status).toBe(429)
    expect(res.headers.get('Retry-After')).toBe('3')
    expect((await errBody(res)).code).toBe('rate_limited')
    const none = fake({ hubFails: { code: 'rate_limited', message: 'm' } })
    const r2 = await none.handlers.listTools(ctx(member, 'GET', '/api/tools', {}))
    expect([r2.status, r2.headers.get('Retry-After')]).toEqual([429, null])
  })
})

describe('route D handler', () => {
  const put = (f: ReturnType<typeof fake>, p: Principal, id: string, body: unknown) => f.handlers.setToolPaused(ctx(p, 'PUT', `/api/tools/${id}/paused`, { accountId: id }, body))
  it('an Admin pauses by account id: the hub is called with it, one audit line, the new state answered', async () => {
    const f = fake()
    const res = await put(f, admin, 'shopify:store', { paused: true })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ paused: true })
    expect(f.hubCalls).toEqual(['pause:shopify:store:true'])
    expect(f.lines).toEqual([{ at: { actorId: 'm_admin1', requestId: 'req-1', nowMs: NOW }, target: 'shopify:store', line: { action: 'tools.pause', accountId: 'shopify:store', paused: true } }])
  })
  it('a repeat that changes nothing writes no line (pause when paused, resume when running), but still answers the state', async () => {
    const paused = fake({ shopify: { paused: true } })
    const again = await put(paused, admin, 'shopify:store', { paused: true })
    expect([again.status, await again.json()]).toEqual([200, { paused: true }])
    expect(paused.lines).toEqual([])
    const running = fake()
    expect((await put(running, admin, 'shopify:store', { paused: false })).status).toBe(200)
    expect(running.lines).toEqual([])
    const resume = fake({ shopify: { paused: true } })
    await put(resume, admin, 'shopify:store', { paused: false })
    expect(resume.lines.map(l => l.line)).toEqual([{ action: 'tools.pause', accountId: 'shopify:store', paused: false }])
  })
  it('a Member that reached the handler is refused with no hub call and no line; an Admin pauses', async () => {
    const f = fake()
    expect((await put(f, member, 'shopify:store', { paused: true })).status).toBe(403)
    expect(f.hubCalls).toEqual([])
    expect(f.lines).toEqual([])
    const byAdmin = fake()
    expect((await put(byAdmin, admin, 'shopify:store', { paused: true })).status).toBe(200)
    expect(byAdmin.lines.map(l => l.line)).toEqual([{ action: 'tools.pause', accountId: 'shopify:store', paused: true }])
  })
  it('a connector key or unknown id is 404, a bad body is 400, a hub failure writes no line', async () => {
    const f = fake()
    expect((await put(f, admin, 'shopify', { paused: true })).status).toBe(404)
    expect((await put(f, admin, 'zendesk:main', { paused: true })).status).toBe(404)
    expect((await put(f, admin, 'shopify:store', { paused: 'yes' })).status).toBe(400)
    expect((await put(f, admin, 'shopify:store', { paused: true, ifRev: 1 })).status).toBe(400)
    expect(f.hubCalls).toEqual([])
    const bad = fake({ hubFails: { code: 'not_configured', message: 'm' } })
    const res = await put(bad, admin, 'shopify:store', { paused: true })
    expect([res.status, (await errBody(res)).reason]).toEqual([409, 'not_configured'])
    expect(bad.lines).toEqual([])
  })
})

describe('route E handler', () => {
  const post = (f: ReturnType<typeof fake>, p: Principal, id: string, body: unknown = {}) => f.handlers.disconnectTool(ctx(p, 'POST', `/api/tools/${id}/disconnect`, { accountId: id }, body))
  it('Shopify is 409 not_disconnectable before any hub call or line', async () => {
    const f = fake()
    const res = await post(f, admin, 'shopify:store')
    expect([res.status, (await errBody(res)).reason]).toEqual([409, 'not_disconnectable'])
    expect(f.hubCalls).toEqual([])
    expect(f.lines).toEqual([])
    expect(f.rowWrites).toEqual([])
  })
  // Since open-tools T3b no built-in tool holds a sign-in: a built-in tool is never disconnected, and a connection's
  // disconnect is the connection's own (the describe below).
  it('a Member is refused; a key or unknown id is 404 and a bad body 400, before the hub; a built-in tool is never disconnected', async () => {
    const f = fake()
    expect((await post(f, member, 'shopify:store')).status).toBe(403)
    expect((await post(f, admin, 'zendesk:main')).status).toBe(404)
    expect((await post(f, admin, 'shopify')).status).toBe(404)
    expect((await post(f, admin, 'shopify:store', { x: 1 })).status).toBe(400)
    expect([f.hubCalls, f.lines, f.rowWrites]).toEqual([[], [], []])
  })
})

// Routes D and E take a connection's id (`mcp:<slug>`), an Admin's alone. Ways it can fail:
// the "before" state read from anywhere but the hub's record (a line for a change that didn't happen, or none for one
// that did); a connection with no credential "disconnected"; the hub not told which Admin acts; an unknown connection reaching
// the hub's write; a hub that can't read connections treated as one that can.
describe('routes D and E on a connection (Stage 1 M4-T)', () => {
  const view = (over: Partial<ConnectionView> = {}): ConnectionView => ({
    accountId: 'mcp:notes', slug: 'notes', generation: 1, policyRev: 2, transport: 'https', path: 'key', connector: null, destinations: null,
    era: 'modern', settings: {}, trusted: false, paused: false, state: 'live', list: null, owner: null, ...over,
  })
  function connFake(v: ConnectionView | null, opts: { noGet?: boolean } = {}) {
    const f = fake()
    const reads: unknown[] = []
    if (!opts.noGet) {
      f.deps.gateway.getConnection = async (_s, req) => {
        reads.push(req)
        return v === null ? { ok: false, error: { code: 'unknown_tool', message: 'unknown tool' } } : { ok: true, value: v }
      }
    }
    return { ...f, reads }
  }
  const put = (f: ReturnType<typeof fake>, p: Principal, body: unknown) => f.handlers.setToolPaused(ctx(p, 'PUT', '/api/tools/mcp:notes/paused', { accountId: 'mcp:notes' }, body))
  const post = (f: ReturnType<typeof fake>, p: Principal) => f.handlers.disconnectTool(ctx(p, 'POST', '/api/tools/mcp:notes/disconnect', { accountId: 'mcp:notes' }, {}))

  it('pause: the hub\'s record is the before state, read as the Admin; a change writes one line, a repeat none', async () => {
    const f = connFake(view())
    const res = await put(f, admin, { paused: true })
    expect([res.status, await res.json()]).toEqual([200, { paused: true }])
    expect(f.reads).toEqual([{ actor: { memberId: 'm_admin1' }, accountId: 'mcp:notes' }])
    expect(f.hubCalls).toEqual(['pause:mcp:notes:true'])
    expect(f.lines.map(l => [l.target, l.line])).toEqual([['mcp:notes', { action: 'tools.pause', accountId: 'mcp:notes', paused: true }]])
    const again = connFake(view({ paused: true }))
    expect((await put(again, admin, { paused: true })).status).toBe(200)
    expect(again.lines).toEqual([])
  })

  it('disconnect: a connection holding a credential is disconnected, with its row and line; one with none is refused before the hub', async () => {
    const f = connFake(view())
    const res = await post(f, admin)
    expect([res.status, await res.json()]).toEqual([200, { revoked: true }])
    expect(f.hubCalls).toEqual(['disconnect:mcp:notes'])
    expect(f.rowWrites).toEqual([{ accountId: 'mcp:notes', connector: 'mcp' }])
    expect(f.lines.map(l => l.line)).toEqual([{ action: 'tools.disconnect', accountId: 'mcp:notes', revoked: true }])
    for (const [over, reason] of [[{ path: 'none' }, 'not_disconnectable'], [{ state: 'waiting_key' }, 'not_connected'], [{ state: 'waiting_signin', path: 'signin' }, 'not_connected']] as const) {
      const g = connFake(view(over))
      const r = await post(g, admin)
      expect([r.status, (await errBody(r)).reason], JSON.stringify(over)).toEqual([409, reason])
      expect(g.hubCalls).toEqual([])
      expect(g.lines).toEqual([])
    }
  })

  it('disconnect copies the connection from the hub after the hub dropped it, so the prompt stops naming it at once; a failing copy changes nothing', async () => {
    const order: string[] = []
    const f = connFake(view())
    f.deps.gateway.disconnect = async () => { order.push('hub:disconnect'); return { ok: true, value: { revoked: true } } }
    f.deps.connections.sync = async () => { order.push('sync'); return { ok: true, listed: [] } }
    expect((await post(f, admin)).status).toBe(200)
    expect(order).toEqual(['hub:disconnect', 'sync'])
    const broken = connFake(view())
    broken.deps.connections.sync = async () => { throw new Error('D1 down') }
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect([(await post(broken, admin)).status, quiet.mock.calls.length]).toEqual([200, 1])
    quiet.mockRestore()
  })

  it('an unknown connection is 404 and nothing is written; an Admin pauses and disconnects, read as an Admin', async () => {
    const none = connFake(null)
    expect((await put(none, admin, { paused: true })).status).toBe(404)
    expect((await post(none, admin)).status).toBe(404)
    expect(none.hubCalls).toEqual([])
    const f = connFake(view())
    expect((await put(f, admin, { paused: true })).status).toBe(200)
    expect((await post(f, admin)).status).toBe(200)
    expect(f.reads).toEqual([{ actor: { memberId: 'm_admin1' }, accountId: 'mcp:notes' }, { actor: { memberId: 'm_admin1' }, accountId: 'mcp:notes' }])
    expect(f.hubCalls).toEqual(['pause:mcp:notes:true', 'disconnect:mcp:notes'])
  })

  it('a gateway that can\'t read connections refuses a connection id (404), never acts on it blind', async () => {
    const f = connFake(view(), { noGet: true })
    expect((await put(f, admin, { paused: true })).status).toBe(404)
    expect((await post(f, admin)).status).toBe(404)
    expect(f.hubCalls).toEqual([])
  })
})

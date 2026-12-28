// The brand's Slack sign-in, routes 165 and 69 on its connection (open-tools T3b: Slack connected by its MCP address, the
// static account gone), against the test build's fake Slack (P5 W5, acceptance 1, 3, 5 and 7). Oracles are literal: the
// scopes, the redirect locations and the closed outcome codes are written here, never read from the code under test. The
// fake's logs come from the test-fakes hook. Ways it can fail, written first:
//  1. a token, code or verifier shows up in any answer, header or log line;
//  2. a state that is wrong, reused or another member's is accepted, or stores a token;
//  3. a Member reaches the hub from route 165 or 69, or an Admin's sign-in comes back anywhere but the brand's host;
//  4. a refused sign-in (another workspace than the one the connection is pinned to, a wider grant) leaves the received
//     token live at Slack;
//  5. the hub's answers grow a field beyond the contract.
// The expired state is W1's unit test (the hub's clock isn't injectable in the test build). A refresh racing a disconnect
// is the sign-in core's barrier tests (hub/signin/core.test.ts): the connection's sign-in runs on the same core.
import { expect, test } from '@playwright/test'
import { TOOL_TEXT_MAX } from '../../shared/contract/connections.ts'
import { ToolDetailSchema, ToolsDataSchema } from '../../shared/contract/tools.ts'
import { mintTestCode } from '../../test/upstreams/mcp/server.ts'
import { prepareBrandSlack } from '../../test/upstreams/slack/connect.ts'
import { actor, call, expectError, withNewAdmin } from './kit.ts'
import {
  anyContains, callbackOf, CONNECTED_LOCATION, connectSlack, ensureDisconnected, fakeReset, fakeSet, fakeState, freshConnect, ladderAs, logMark, readTools,
  SLACK_ACCOUNT, SLACK_SCOPES, slackConnectionState, slackShown, TEAM, workerLogs,
} from './fakes-kit.ts'

const admin = actor('admin')
const dana = actor('memberA')
test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ request }) => { await fakeReset(request); await ensureDisconnected(request) })
test.afterAll(async ({ request }) => { await fakeReset(request); await ensureDisconnected(request) })

const START = `/api/tools/connections/${encodeURIComponent(SLACK_ACCOUNT)}/signin/start`

/** The test hub's brand return address (wrangler.hub.test.jsonc), written out by hand. */
const BRAND_RETURN = 'https://brand.example.com/api/connect/callback'

test('a full connect with the fake Slack ends active, and no token is in any answer, header or log line', async ({ request }) => {
  await ensureDisconnected(request)
  const before = await fakeState(request)
  const mark = await logMark(request)
  const c = await freshConnect(request)
  // Route 165 answers exactly the address, its host and its expiry; route 69 is a redirect with no body.
  expect(Object.keys(c.start.json).sort()).toEqual(['authorizeUrl', 'expiresAt', 'host'])
  expect(c.callback.text).toBe('')
  expect(new URL(c.authorizeUrl).searchParams.get('redirect_uri')).toBe(BRAND_RETURN)

  const tools = await readTools(request)
  expect(slackShown(tools), 'the brand\'s Slack is a usable channel').toBe(true)
  expect(await slackConnectionState(request)).toBe('live')

  const after = await fakeState(request)
  // Acceptance 7: the sign-in asked the reviewed manifest's scopes, exactly (the hub refuses a grant past them, scope_mismatch below).
  expect(new URL(c.authorizeUrl).searchParams.get('scope')!.split(' ').sort(), 'the scopes asked').toEqual([...SLACK_SCOPES])
  const issued = after.mcp.issuedTokens.filter(t => !before.mcp.issuedTokens.includes(t))
  expect(issued.length, 'the fake issued a token for this connect').toBeGreaterThan(0)
  const surfaces = [c.start.text, c.callback.text, JSON.stringify(c.start.headers), JSON.stringify(c.callback.headers), JSON.stringify(tools), ...(await workerLogs(request, mark))]
  for (const token of issued) expect(anyContains(surfaces, token), 'the token is in no answer, header or log line').toBe(false)
})

test('a wrong state is refused: state_invalid, no token issued, the account unchanged', async ({ request }) => {
  await ensureDisconnected(request)
  // A disconnect drops the brand's app with the login, so the connection is given it again before a sign-in can start.
  await prepareBrandSlack(ladderAs(request, admin))
  const before = await fakeState(request)
  const start = await call(request, admin, 'POST', START, { json: {} })
  expect(start.status, start.text).toBe(200)
  const minted = await mintTestCode(start.json.authorizeUrl)
  const forged = new URL(minted.callbackUrl)
  forged.searchParams.set('state', `${crypto.randomUUID()}.${crypto.randomUUID()}`)
  const r = await callbackOf(request, forged.toString())
  expect(r.status, r.text).toBe(303)
  expect(r.headers.location).toBe('/tools?connect_error=state_invalid')
  expect(slackShown(await readTools(request))).toBe(false)
  expect((await fakeState(request)).mcp.issuedTokens, 'no code was exchanged').toEqual(before.mcp.issuedTokens)
})

test('a reused state is refused the second time, and the first connect stays', async ({ request }) => {
  await ensureDisconnected(request)
  const first = await connectSlack(request)
  expect(first.location).toBe(CONNECTED_LOCATION)
  const issued = (await fakeState(request)).mcp.issuedTokens
  // The same callback again (the browser's back button, or a replay).
  const second = await replayOf(request, first)
  expect(second.status, second.text).toBe(303)
  expect(second.headers.location).toMatch(/connect_error=state_invalid$/)
  expect(slackShown(await readTools(request)), 'the first connect still stands').toBe(true)
  expect((await fakeState(request)).mcp.issuedTokens, 'the replay exchanged nothing').toEqual(issued)
})

test("another member's state is refused: Admin X starts, Admin Y calls back", async ({ request }) => {
  await ensureDisconnected(request)
  await withNewAdmin(request, 'connect-y', async y => {
    const before = await fakeState(request)
    const c = await connectSlack(request, { starter: admin, finisher: y })
    expect(c.callback.status, c.callback.text).toBe(303)
    expect(c.location).toMatch(/connect_error=/)
    expect(c.location).not.toContain('connected=1')
    expect(slackShown(await readTools(request))).toBe(false)
    expect((await fakeState(request)).mcp.issuedTokens, 'no code was exchanged for the wrong member').toEqual(before.mcp.issuedTokens)
  })
})

test('a Member gets 403 on routes 165 and 69, and reaches no hub', async ({ request }) => {
  const before = await fakeState(request)
  const tools = await readTools(request)
  expectError(await call(request, dana, 'POST', START, { json: {} }), 403, 'forbidden')
  expectError(await call(request, dana, 'GET', '/api/connect/callback?code=x&state=y'), 403, 'forbidden')
  const after = await fakeState(request)
  expect(after.mcp.requests, 'no request reached the fake Slack').toEqual(before.mcp.requests)
  expect(await readTools(request)).toEqual(tools)
})


test('workspace_mismatch: a sign-in to another team than the one the connection is pinned to is refused, and the received token is revoked', async ({ request }) => {
  await fakeSet(request, { mcp: { sameToken: false } })
  // The connection's first sign-in pinned it to the home team (earlier tests); a later one may only name that team.
  expect(await slackConnectionState(request), 'the connection signed in before, so its team is pinned').not.toBeNull()
  await ensureDisconnected(request)
  const before = await fakeState(request)
  const c = await connectSlack(request, { team: TEAM.other })
  expect(c.location).toBe('/tools/mcp?connect_error=workspace_mismatch')
  const after = await fakeState(request)
  const received = after.mcp.issuedTokens.filter(t => !before.mcp.issuedTokens.includes(t))
  expect(received.length).toBe(1)
  expect(after.mcp.revoked, 'the received token was revoked at Slack').toContain(received[0])
  expect(after.mcp.liveTokens).not.toContain(received[0])
  expect(slackShown(await readTools(request))).toBe(false)
  // The home team still signs in.
  expect((await connectSlack(request, { team: TEAM.home })).location).toBe(CONNECTED_LOCATION)
})

test('scope_mismatch: an extra scope is granted, the connect is refused and the received token is revoked', async ({ request }) => {
  await fakeSet(request, { mcp: { sameToken: false } })
  await ensureDisconnected(request)
  const before = await fakeState(request)
  const c = await connectSlack(request, { grant: [...SLACK_SCOPES, 'files:read'] })
  expect(c.location).toBe('/tools/mcp?connect_error=scope_mismatch')
  const after = await fakeState(request)
  const received = after.mcp.issuedTokens.filter(t => !before.mcp.issuedTokens.includes(t))
  expect(received.length).toBe(1)
  expect(after.mcp.revoked).toContain(received[0])
  expect(slackShown(await readTools(request))).toBe(false)
})

test('with the same-token switch on, a refused reconnect does not revoke the live token', async ({ request }) => {
  await fakeSet(request, { mcp: { sameToken: true } })
  try {
    await freshConnect(request)
    const connected = await fakeState(request)
    const live = connected.mcp.liveTokens
    expect(live.length).toBeGreaterThan(0)
    const revokedBefore = connected.mcp.revoked
    // Reconnecting an active account with a wider grant: in same-token mode the fake hands back the very token the account uses
    // (with its stored team, as real Slack does, so a team can't be changed this way), and the exact scope rule refuses it. The
    // received token is the live one, so it is not revoked (hub/signin/core.ts, the live-token rule).
    const c = await connectSlack(request, { grant: [...SLACK_SCOPES, 'files:read'] })
    expect(c.location).toMatch(/connect_error=scope_mismatch$/)
    const after = await fakeState(request)
    expect(after.mcp.issuedTokens, 'the fake issued nothing new: the received token is the live one').toEqual(connected.mcp.issuedTokens)
    expect([...after.mcp.liveTokens].sort()).toEqual([...live].sort())
    for (const t of live) {
      expect(after.mcp.revoked.filter(r => r === t).length, 'the live token is not revoked by the refused reconnect').toBe(revokedBefore.filter(r => r === t).length)
    }
  } finally {
    await fakeSet(request, { mcp: { sameToken: false } })
    // The record is left needing a reconnect (it now carries the wider scopes): disconnect so the next test starts clean.
    await ensureDisconnected(request)
  }
})

test('every route answer has no field beyond the contract and carries no token', async ({ request }) => {
  const c = await freshConnect(request)
  const issued = (await fakeState(request)).mcp.issuedTokens
  const read = await call(request, admin, 'GET', '/api/tools')
  expect(read.status, read.text).toBe(200)
  // Route C: the top level and each detail hold only the contract's keys (the schemas aren't strict, so the keys are compared).
  const top = Object.keys(ToolsDataSchema.shape)
  for (const k of Object.keys(read.json)) expect(top, `ToolsData has no "${k}" in the contract`).toContain(k)
  const detailKeys = Object.keys(ToolDetailSchema.shape)
  for (const [key, d] of Object.entries<Record<string, unknown>>(read.json.details)) {
    for (const k of Object.keys(d)) expect(detailKeys, `details.${key} has no "${k}" in the contract`).toContain(k)
  }
  const paused = await call(request, admin, 'PUT', `/api/tools/${encodeURIComponent(SLACK_ACCOUNT)}/paused`, { json: { paused: false } })
  expect(paused.json).toEqual({ paused: false })
  const answers = [c.start.text, read.text, paused.text]
  for (const token of issued) expect(anyContains(answers, token)).toBe(false)
  expect(Object.keys(c.start.json).sort()).toEqual(['authorizeUrl', 'expiresAt', 'host'])
  const gone = await call(request, admin, 'POST', `/api/tools/${encodeURIComponent(SLACK_ACCOUNT)}/disconnect`, { json: {} })
  expect(Object.keys(gone.json)).toEqual(['revoked'])
  for (const token of issued) expect(gone.text).not.toContain(token)

  // The raw ConnectGateway answers the product Worker received (the hook records them): each is a HubResult with no field beyond
  // the contract, and none holds a canary.
  const bodies = (await fakeState(request)).connect.bodies
  expect(bodies.length, 'the hook recorded the hub answers').toBeGreaterThan(0)
  for (const [n, text] of bodies.entries()) {
    expect(strictHubResult(JSON.parse(text)), `ConnectGateway body #${n}`).toBeNull()
    for (const [i, token] of issued.entries()) expect(text.includes(token), `ConnectGateway body #${n} holds canary slack#${i}`).toBe(false)
  }
})

/** The keys of the hub's answers (app/hub/index/contract.ts), written out: a new field fails here until a person adds it. */
const STATUS_KEYS = ['accountId', 'state', 'kid', 'expiresAt', 'scopes', 'lastError', 'paused', 'kind', 'connectedBy', 'connectedAt', 'revokeFailedAt', 'needsReconnect']
const SUMMARY_KEYS = ['accountId', 'connector', 'configured', 'status']
/** `ConnectionView` (`owner`: T4's personal connection, a member id or null), and the `ConnectionDestinations` and `ConnectionListFreshness` it carries. */
const VIEW_KEYS = ['accountId', 'slug', 'generation', 'policyRev', 'transport', 'path', 'connector', 'destinations', 'era', 'settings', 'trusted', 'paused', 'state', 'list', 'owner']
/** The view's keys the hub sends only when it has something to say: its last failure, the scopes a sign-in must ask, its last read, when it signed in, the registered app's Client ID (never its secret), and which kind of client the sign-in used. */
const OPTIONAL_VIEW_KEYS = ['lastError', 'stepUp', 'lastReadAtMs', 'signedInAtMs', 'clientId', 'clientSource']
/** Optional keys on a `ConnectionSummary` row beyond `ConnectionView` + `tools`. */
const OPTIONAL_SUMMARY_KEYS = ['icon', 'iconDue']
const DESTINATION_KEYS = ['mcp', 'metadata', 'issuer', 'authorize', 'token', 'registration', 'revoke']
const LIST_KEYS = ['fetchedAtMs', 'ttlMs', 'complete']
/** `ConnectionSummary`'s tools, `ConnectionTools`' tools (route 168) and a `WriteToolInfo`. */
const SUMMARY_TOOL_KEYS = ['name', 'hubName', 'title', 'defHash', 'mode', 'hidden']
const TOOL_KEYS = ['name', 'hubName', 'title', 'description', 'inputSchema', 'defHash', 'mode', 'confirmedHash', 'hidden', 'readOnlyHint', 'class', 'start', 'rejectedWhy', 'added']
const WRITE_TOOL_KEYS = ['accountId', 'name', 'hubName', 'description', 'inputSchema', 'defHash', 'generation', 'policyRev', 'trusted', 'mode']
/** Every other value's exact keys: sign-in start (route 165), complete and fail, disconnect, pause, detect, defaults, confirm, trust, check, remove, credential, icon refresh and read. */
const VALUE_SHAPES: string[][] = [
  ['authorizeUrl', 'host', 'expiresAt'], ['accountId'], ['revoked'], ['paused'], ['outcome', 'reason', 'era', 'destinations', 'connector'],
  ['policyRev', 'read', 'ask', 'off'], ['policyRev'], ['trusted', 'policyRev'], ['listed'],
  ['revoked', 'generation'], ['state'], ['refreshed', 'icon'], ['type', 'data'],
]
const sameKeys = (o: unknown, keys: readonly string[]): boolean => typeof o === 'object' && o !== null && JSON.stringify(Object.keys(o).sort()) === JSON.stringify([...keys].sort())
const onlyKeys = (o: unknown, keys: readonly string[]): boolean => typeof o === 'object' && o !== null && Object.keys(o).every(k => keys.includes(k))
const nullOr = (o: unknown, keys: readonly string[]): boolean => o === null || sameKeys(o, keys)

/** A tool's title as the hub sends it: null when its server gave none, else no longer than the cap. */
const titleOf = (t: unknown): boolean => t === null || (typeof t === 'string' && t.length <= TOOL_TEXT_MAX.title)

/** Every one of a view's keys (and `extra`), and nothing beyond them and its optional keys (`extraOptional`). */
const viewKeys = (o: unknown, extra: readonly string[] = [], extraOptional: readonly string[] = []): boolean => {
  if (typeof o !== 'object' || o === null) return false
  const keys = Object.keys(o), all = [...VIEW_KEYS, ...extra]
  return all.every(k => keys.includes(k)) && keys.every(k => all.includes(k) || OPTIONAL_VIEW_KEYS.includes(k) || extraOptional.includes(k))
}

/** A `ConnectionView` with exactly its keys (its optional ones only as the contract shapes them), its destinations and list freshness included. */
const strictView = (v: unknown): boolean => {
  if (!viewKeys(v)) return false
  const view = v as { destinations: unknown; list: unknown; lastError?: unknown; stepUp?: unknown; lastReadAtMs?: unknown; signedInAtMs?: unknown; clientId?: unknown; clientSource?: unknown }
  return nullOr(view.destinations, DESTINATION_KEYS) && nullOr(view.list, LIST_KEYS) && (view.lastError === undefined || nullOr(view.lastError, ['code', 'atMs']))
    && (view.stepUp === undefined || (Array.isArray(view.stepUp) && view.stepUp.every(s => typeof s === 'string')))
    && (view.lastReadAtMs === undefined || view.lastReadAtMs === null || typeof view.lastReadAtMs === 'number')
    && (view.signedInAtMs === undefined || view.signedInAtMs === null || typeof view.signedInAtMs === 'number')
    && (view.clientId === undefined || view.clientId === null || typeof view.clientId === 'string')
    && (view.clientSource === undefined || view.clientSource === null || ['saved', 'cimd', 'registered', 'app'].includes(view.clientSource as string))
}

/** One row of a list answer: an account summary, a connection's summary or an unreadable one, or a write tool. */
function strictRow(row: unknown): string | null {
  const withShop = [...SUMMARY_KEYS, 'shop']
  if (onlyKeys(row, SUMMARY_KEYS) || [[], ['currency'], ['writeScopes'], ['currency', 'writeScopes']].some(extra => sameKeys(row, [...withShop, ...extra]))) {
    // The Shopify row may also carry its write store's handle (`shop`), and only beside it the store's currency
    // (`currency`) and the permissions it gave (`writeScopes`, a list of their names). No other row may carry any.
    const r = row as { connector?: unknown; status?: unknown; writeScopes?: unknown }
    if (!sameKeys(row, SUMMARY_KEYS) && r.connector !== 'shopify') return 'an account summary with fields beyond the contract'
    if (r.writeScopes !== undefined && !(Array.isArray(r.writeScopes) && r.writeScopes.every(s => typeof s === 'string' && /^(read|write)_[a-z_]+$/.test(s)))) return 'an account summary whose permissions are not a list of their names'
    return onlyKeys(r.status, STATUS_KEYS) ? null : 'an account status with fields beyond the contract'
  }
  if (sameKeys(row, ['accountId', 'unreadable'])) return null
  if (viewKeys(row, ['tools'], OPTIONAL_SUMMARY_KEYS)) {
    const { tools, icon, iconDue, ...view } = row as { tools: unknown[]; icon?: unknown; iconDue?: unknown }
    if (!strictView(view)) return 'a connection summary with fields beyond the contract'
    if (icon !== undefined && typeof icon !== 'string') return 'a connection summary with fields beyond the contract'
    if (iconDue !== undefined && iconDue !== true) return 'a connection summary with fields beyond the contract'
    // `added` is there only on a tool the server added after connect (`added: true`).
    const strictTool = (t: unknown) => (sameKeys(t, SUMMARY_TOOL_KEYS) || sameKeys(t, [...SUMMARY_TOOL_KEYS, 'added'])) && titleOf((t as { title: unknown }).title)
    return tools.every(strictTool) ? null : 'a connection summary tool with fields beyond the contract'
  }
  // `reviewed` is there only on a tool a reviewed manifest names (Slack's), and then only as `true`.
  const reviewed = sameKeys(row, [...WRITE_TOOL_KEYS, 'reviewed']) && (row as { reviewed: unknown }).reviewed === true
  return reviewed || sameKeys(row, WRITE_TOOL_KEYS) ? null : 'a list row with fields beyond the contract'
}

/** Null when `body` is a HubResult with exactly the contract's fields; else what is wrong, with no value in it. */
function strictHubResult(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) return 'not an object'
  const b = body as { ok?: unknown; value?: unknown; error?: unknown }
  if (b.ok === true) {
    if (!sameKeys(body, ['ok', 'value'])) return 'an ok answer with fields beyond ok and value'
    const v = b.value
    if (Array.isArray(v)) {
      for (const row of v) {
        const wrong = strictRow(row)
        if (wrong !== null) return wrong
      }
      return null
    }
    if (viewKeys(v)) return strictView(v) ? null : 'a connection with fields beyond the contract'
    if (sameKeys(v, ['generation', 'policyRev', 'list', 'manifest', 'tools', 'notStored']) || sameKeys(v, ['generation', 'policyRev', 'list', 'manifest', 'tools', 'notStored', 'stale'])) {
      const t = v as { list: unknown; tools: unknown[]; stale?: unknown }
      if (t.stale !== undefined && typeof t.stale !== 'boolean') return 'a tool list with fields beyond the contract'
      return nullOr(t.list, LIST_KEYS) && t.tools.every(x => sameKeys(x, TOOL_KEYS)) ? null : 'a tool list with fields beyond the contract'
    }
    if (typeof v === 'object' && v !== null && VALUE_SHAPES[4]!.every(k => k in v) && onlyKeys(v, [...VALUE_SHAPES[4]!, 'redirectUri', 'scopes'])) {
      const d = v as { destinations: unknown; redirectUri?: unknown; scopes?: unknown }
      const extraOk = (d.redirectUri === undefined || typeof d.redirectUri === 'string')
        && (d.scopes === undefined || (Array.isArray(d.scopes) && d.scopes.every(s => typeof s === 'string')))
      return extraOk && sameKeys(d.destinations, DESTINATION_KEYS) ? null : 'a detect answer with fields beyond the contract'
    }
    return VALUE_SHAPES.some(keys => sameKeys(v, keys)) ? null : 'a value with fields beyond the contract'
  }
  if (b.ok === false) {
    if (!sameKeys(body, ['ok', 'error'])) return 'an error answer with fields beyond ok and error'
    const e = b.error as object
    return onlyKeys(e, ['code', 'message', 'retryAfterMs']) && typeof (e as { code?: unknown }).code === 'string' ? null : 'an error with fields beyond code, message and retryAfterMs'
  }
  return 'neither ok nor an error'
}

/** The first connect's callback, again: its minted code and state are the ones the hub has already used. */
async function replayOf(request: Parameters<typeof callbackOf>[0], first: Awaited<ReturnType<typeof connectSlack>>) {
  const minted = await mintTestCode(first.authorizeUrl)
  // Same authorize URL, so the same state: the hub consumed it on the first callback.
  expect(minted.state).toBe(first.state)
  return callbackOf(request, minted.callbackUrl)
}

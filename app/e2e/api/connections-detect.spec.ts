// Stage 1 M4-D (N37 to N39) on the test build: routes 160 (detect) and 167 (the connection check) through the real Worker,
// its access matrix and the test hub, against M4-F's fixture addresses. Every expected value is written here by hand.
// The hub's own proofs (every address, every hop, the caps) are in app/hub/connections/detect.test.ts and check.test.ts;
// this spec proves what only the whole path shows: that each refusal reaches the API as one listed reason, that the
// fixtures' own request log holds what detect and the check are expected to send and nothing more, and that a known
// server's setting reaches the wire. Each test prepares and removes its own `mcp:<unique>` connection. The fixtures'
// log is shared by every spec running in parallel, so each claim reads only the hosts and paths no other spec uses
// (the redirecting, firewall, key and code-mode addresses). It would fail if:
//  - a Member detected or checked, or an Admin couldn't;
//  - an address that is a firewall page, a redirect or a REST API was read as a tool, or a redirect was followed;
//  - a metadata address at a private address was asked, or answered as anything but `metadata_address_refused`;
//  - a refusal reached the API as something other than 400 `invalid` with one reason from the fixed list;
//  - the check sent a credential, a tool call or a request after the lists, or passed a server that answers with none;
//  - a known server wasn't asked for plain tools, or a second endpoint on its origin was.
import type { APIRequestContext } from '@playwright/test'
import { expect, test } from '@playwright/test'
import { CONNECT_REASON_TEXT } from '../../shared/connect-reasons.ts'
import { ConnectionCheckResultSchema, DetectAnswerSchema } from '../../shared/contract/connections.ts'
import { HOSTS, wireEvidenceLost } from '../../test/upstreams/mcp/wire.ts'
import { actor, call, expectError } from './kit.ts'
import { fakeState } from './fakes-kit.ts'
import { auditAfter, auditMax } from './db.ts'

const admin = actor('admin')
const member = actor('memberA')

const unique = () => `e2e${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`
const MODERN = `https://${HOSTS.modern}`
const REASONS = Object.keys(CONNECT_REASON_TEXT)
// The fixtures' addresses, written out (test/upstreams/mcp/detect.ts holds the same list; this project can't import it).
const DETECT_ADDRESSES = {
  open: `${MODERN}/open/mcp`, signin: `${MODERN}/mcp`, signin_needs_app: `${MODERN}/as/noreg/mcp`, key: `${MODERN}/key/mcp`,
  blocked: `https://${HOSTS.blocked}/mcp`, not_mcp: `https://${HOSTS.rest}/api/v1`,
} as const
const DETECT_KEY_VARIANTS = { bearerChallenge: `${MODERN}/key-bearer/mcp`, noChallenge: `${MODERN}/key-none/mcp` } as const
const DETECT_HOSTILE = {
  redirectSameOrigin: { url: `${MODERN}/moved/mcp` },
  redirectCrossOrigin: { url: `https://${HOSTS.redirect}/mcp` },
  privateMetadata: { url: `${MODERN}/private-meta/mcp` },
  legacyOpen: { url: `https://${HOSTS.legacy}/mcp` },
} as const
const NO_ADDRESSES = { metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null }

type LogLine = { seq: number; host: string; path: string; method: string; credential: string; rpc?: string; tool?: string; status?: number; location?: string }
type FixtureState = { log: LogLine[]; logSeq: number; modern: { calls: { endpoint: string; tool: string }[]; writes: unknown[] } }
const fixtureState = async (request: APIRequestContext): Promise<FixtureState> => ((await fakeState(request)) as unknown as { fixtures: FixtureState }).fixtures
/**
 * The log's mark is its last number (`logSeq`), never its length: the log keeps its newest 10,000 entries, so at the cap
 * its length stops growing and a slice by length reads nothing, which makes every "nothing happened" check pass vacuously.
 */
const logMark = async (request: APIRequestContext): Promise<number> => (await fixtureState(request)).logSeq
/** The lines since a mark; fails loud when the log lost entries after it (a fakes reset), so an empty read can't pass. */
const since = (s: FixtureState, from: number): LogLine[] => {
  expect(wireEvidenceLost(s.log, s.logSeq, from), 'the fixtures\' log lost entries after the mark, so its evidence is gone').toBe(false)
  return s.log.filter(l => l.seq > from)
}
/** The lines for one host and path since `from` (a mark), as `METHOD rpc credential`. */
const linesAt = (s: FixtureState, from: number, host: string, path?: string) =>
  since(s, from).filter(l => l.host === host && (path === undefined || l.path === path)).map(l => `${l.method} ${l.rpc ?? '-'} ${l.credential}`)

const detect = (request: APIRequestContext, url: string, who = admin) => call(request, who, 'POST', '/api/tools/connections/detect', { json: { url } })

async function detected(request: APIRequestContext, url: string) {
  const r = await detect(request, url)
  expect(r.status, r.text).toBe(200)
  return DetectAnswerSchema.strict().parse(r.json)
}

test('the six addresses report the six outcomes, each answer exactly as the contract says', async ({ request }) => {
  const cases = [
    ['open', { outcome: 'open', reason: null, era: 'modern', connector: null }],
    ['signin', { outcome: 'signin', reason: null, era: null, connector: null }],
    ['signin_needs_app', { outcome: 'signin_needs_app', reason: null, era: null, connector: null }],
    ['key', { outcome: 'key', reason: null, era: null, connector: null }],
    ['blocked', { outcome: 'blocked', reason: 'firewall_page', era: null, connector: null }],
    // The REST fixture's host is the example built connector's one host (connector-kit/example/entry.ts), so on the test build it is named.
    ['not_mcp', { outcome: 'not_mcp', reason: 'not_mcp', era: null, connector: 'fixture-rest' }],
  ] as const
  for (const [name, expected] of cases) expect(await detected(request, DETECT_ADDRESSES[name]), name).toMatchObject(expected)
  // A sign-in names where to sign in, from the server's own metadata, and a firewall page names nothing.
  const signin = await detected(request, DETECT_ADDRESSES.signin)
  expect(signin.destinations).toMatchObject({ mcp: `${MODERN}/mcp`, issuer: `https://${HOSTS.login}/std`, authorize: `https://${HOSTS.login}/std/authorize`, token: `https://${HOSTS.login}/std/token` })
  expect((await detected(request, DETECT_ADDRESSES.blocked)).destinations).toEqual({ mcp: `https://${HOSTS.blocked}/mcp`, ...NO_ADDRESSES })
  for (const url of Object.values(DETECT_KEY_VARIANTS)) expect(await detected(request, url), url).toMatchObject({ outcome: 'key' })
  expect(await detected(request, DETECT_HOSTILE.legacyOpen.url)).toMatchObject({ outcome: 'open', era: 'legacy' })
})

test('a built connector is named only for an address with no MCP server on a host it lists; an MCP answer and a firewall page name none', async ({ request }) => {
  // The control: the REST fixture's host is named. (A port and an unlisted host are the hub's detect.test.ts.)
  expect((await detected(request, `https://${HOSTS.rest}/api/v1`)).connector).toBe('fixture-rest')
  expect((await detected(request, `${MODERN}/open/mcp`)).connector).toBeNull()
  expect((await detected(request, DETECT_ADDRESSES.blocked)).connector).toBeNull()
})

test('a redirect to another origin is `blocked` and never followed; the log holds the one request', async ({ request }) => {
  const before = await logMark(request)
  expect(await detected(request, DETECT_HOSTILE.redirectCrossOrigin.url)).toMatchObject({ outcome: 'blocked', reason: 'redirected', era: null })
  const s = await fixtureState(request)
  // Control: the redirecting address was asked once (a 307 answered), by the probe with no credential, and its target never.
  expect(linesAt(s, before, HOSTS.redirect)).toEqual(['POST server/discover none'])
  expect(since(s, before).filter(l => l.host === HOSTS.redirect).map(l => l.status)).toEqual([307])
  expect(since(s, before).filter(l => l.path === '/open/mcp')).toEqual([])
})

test('a 308 to the same origin is followed once, and detect answers the moved address', async ({ request }) => {
  const before = await logMark(request)
  expect(await detected(request, DETECT_HOSTILE.redirectSameOrigin.url)).toMatchObject({ outcome: 'open', era: 'modern', destinations: { mcp: `${MODERN}/open/mcp` } })
  const s = await fixtureState(request)
  expect(since(s, before).filter(l => l.path === '/moved/mcp').map(l => [l.status, l.location])).toEqual([[308, `${MODERN}/open/mcp`]])
  expect(linesAt(s, before, HOSTS.modern, '/open/mcp')).toEqual(['POST server/discover none', 'POST tools/list none'])
})

test('a metadata address at a private address is refused: one reason, and the address is never asked', async ({ request }) => {
  const before = await logMark(request)
  const r = await detect(request, DETECT_HOSTILE.privateMetadata.url)
  expectError(r, 400, 'invalid', 'metadata_address_refused')
  const s = await fixtureState(request)
  expect(since(s, before).filter(l => l.host === HOSTS.privateTrap)).toEqual([])
  // Control: the resource's metadata was read, which is where the address came from.
  expect(linesAt(s, before, HOSTS.modern, '/.well-known/oauth-protected-resource/private-meta/mcp')).toEqual(['GET - none'])
})

test('every refusal reaches the API as 400 `invalid` with one reason from the fixed list', async ({ request }) => {
  const refusals: [string, string][] = [
    ['https://10.0.0.7/mcp', 'address_not_public'],
    ['https://127.0.0.1/mcp', 'address_not_public'],
    ['https://169.254.169.254/latest', 'address_not_public'],
    ['https://localhost/mcp', 'address_not_public'],
    ['https://intranet/mcp', 'address_not_public'],
    [DETECT_HOSTILE.privateMetadata.url, 'metadata_address_refused'],
  ]
  for (const [url, reason] of refusals) {
    const r = await detect(request, url)
    expectError(r, 400, 'invalid', reason)
    expect(REASONS, reason).toContain(r.json.error.reason)
  }
  // The body is checked before the hub: an http address, a fragment and a user part never reach it.
  for (const url of ['http://tool.example.com/mcp', `${MODERN}/mcp#x`, `https://user:pw@${HOSTS.modern}/mcp`]) expect((await detect(request, url)).status, url).toBe(400)
  // A query naming a secret reaches the hub and is refused there with its reason.
  expectError(await detect(request, `${MODERN}/open/mcp?api_key=x`), 400, 'invalid', 'address_secret_query')
})

test('an Admin detects and checks; a Member is refused', async ({ request }) => {
  const id = 'mcp:e2enobody'
  expect((await detect(request, DETECT_ADDRESSES.open, member)).status).toBe(403)
  expect((await call(request, member, 'POST', `/api/tools/connections/${id}/check`, { json: {} })).status).toBe(403)
  expect((await detect(request, DETECT_ADDRESSES.open, admin)).status).toBe(200)
  expectError(await call(request, admin, 'POST', `/api/tools/connections/${id}/check`, { json: {} }), 404, 'not_found')
})

test('the check on the `none` path lists and calls nothing, and a known server\'s setting reaches the wire', async ({ request }) => {
  const settings = { plain_tools: 'mode=tools' }
  const bodyFor = (slug: string, path: string, over: Record<string, unknown> = {}) => ({
    slug, name: 'Code mode desk', about: 'A server with its own code mode',
    binding: { transport: 'https', path: 'none', destinations: { mcp: `${MODERN}${path}`, ...NO_ADDRESSES }, settings: {}, ...over },
  })
  const made: string[] = []
  const prepare = async (path: string, over: Record<string, unknown> = {}) => {
    const slug = unique()
    const r = await call(request, admin, 'POST', '/api/tools/connections', { json: bodyFor(slug, path, over) })
    expect(r.status, r.text).toBe(201)
    made.push(`mcp:${slug}`)
    return `mcp:${slug}`
  }
  const mark = auditMax()
  try {
    const withSetting = await prepare('/codemode/mcp', { settings })
    const other = await prepare('/codemode-other/mcp')
    const plain = await prepare('/codemode/mcp')
    const from = await logMark(request)

    // The setting makes the server list its plain tools (4); without it the same endpoint lists its code mode only (1).
    const checked = await call(request, admin, 'POST', `/api/tools/connections/${withSetting}/check`, { json: {} })
    expect(checked.status, checked.text).toBe(200)
    expect(ConnectionCheckResultSchema.strict().parse(checked.json)).toEqual({ listed: 4 })
    const second = await call(request, admin, 'POST', `/api/tools/connections/${other}/check`, { json: {} })
    expect(ConnectionCheckResultSchema.strict().parse(second.json)).toEqual({ listed: 1 })
    const third = await call(request, admin, 'POST', `/api/tools/connections/${plain}/check`, { json: {} })
    expect(ConnectionCheckResultSchema.strict().parse(third.json)).toEqual({ listed: 1 })

    // The log: only lists went, every one with no credential (control: the lists are there), and no tool was called.
    const s = await fixtureState(request)
    for (const path of ['/codemode/mcp', '/codemode-other/mcp']) {
      const lines = linesAt(s, from, HOSTS.modern, path)
      expect(lines.length, path).toBeGreaterThan(0)
      expect(lines.filter(l => !/^POST (server\/discover|tools\/list) none$/.test(l)), path).toEqual([])
      expect(lines.some(l => l === 'POST tools/list none'), path).toBe(true)
    }
    expect(since(s, from).filter(l => l.tool !== undefined || l.rpc === 'tools/call')).toEqual([])
    expect(s.modern.calls.filter(c => c.endpoint.startsWith('/codemode'))).toEqual([])
    expect(s.modern.writes).toEqual([])

    // A check changes nothing: the connection reads as prepared, and no line of the audit names it for a check.
    const read = await call(request, admin, 'GET', `/api/tools/connections/${withSetting}`)
    expect(read.json).toMatchObject({ rev: 1, generation: 1, state: 'needs_review', settings })
    expect(auditAfter(mark).filter(l => l.target_id === withSetting).map(l => l.action)).toEqual(['connection.prepared'])
  } finally {
    for (const id of made) await call(request, admin, 'DELETE', `/api/tools/connections/${id}`)
  }
})

test('a setting that isn\'t one name=value pair refuses the check with one listed reason', async ({ request }) => {
  const slug = unique()
  const id = `mcp:${slug}`
  const prepare = (over: Record<string, unknown>) => call(request, admin, 'POST', '/api/tools/connections', {
    json: { slug, name: 'Desk', about: 'x', binding: { transport: 'https', path: 'none', destinations: { mcp: `${MODERN}/open/mcp`, ...NO_ADDRESSES }, settings: {}, ...over } },
  })
  expect((await prepare({ settings: { plain_tools: 'mode=tools&x=1' } })).status).toBe(201)
  try {
    expectError(await call(request, admin, 'POST', `/api/tools/connections/${id}/check`, { json: {} }), 400, 'invalid', 'settings_invalid')
  } finally {
    await call(request, admin, 'DELETE', `/api/tools/connections/${id}`)
  }
})

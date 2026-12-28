// Stage 1 M4-B (N42; route 166) on the test build (CI's `test-build`, no container): a tool connected with an API key, from
// a pasted address to a confirmed list, through the real Worker, its access matrix, the test hub's real SignIn objects and
// the fixtures: the helpdesk key server, and the modern server's bearer-key address for the revoked key. The
// fixtures' request log is what reached the servers. Each test prepares and removes its own `mcp:<unique>` connection.
// It would fail if:
//  - a key was saved before it was checked, or a wrong key was saved, or a replacement changed the key in use before its own
//    check passed (a refused one must change nothing);
//  - the key came back from anywhere: an answer, a header, an audit line, a copy row, a Worker log line, the fixtures' state;
//  - an Admin, a Member or a bad body reached the hub, or the answer to a key was anything but an empty 204;
//  - a key the server revoked left the tool callable (it must be `needs_key`, and nothing may leave after it);
//  - a key went anywhere but its endpoint: the fixture log shows each address that was asked.
// The revoke test turns `modernBearer` off for the rest of this test hub's life: no other spec calls that address with a
// credential (a hook can revoke a fixture key and only a global reset brings it back, which no spec may do).
import type { APIRequestContext } from '@playwright/test'
import { expect, test } from '@playwright/test'
import { HOSTS, wireEvidenceLost } from '../../test/upstreams/mcp/wire.ts'
import { actor, call, expectError } from './kit.ts'
import type { Reply } from './kit.ts'
import { auditAfter, auditMax, readSql } from './db.ts'
import { fakeState, hook, logMark, workerLogs, removeConnection } from './fakes-kit.ts'

const admin = actor('admin')
const member = actor('memberA')

test.describe.configure({ mode: 'serial' })

const unique = () => `k${crypto.randomUUID().replaceAll('-', '').slice(0, 18)}`
const HELPDESK = `https://${HOSTS.helpdesk}/mcp`
const BEARER = `https://${HOSTS.modern}/key-bearer/mcp`
/** The fixtures' invented keys, written out here (test/upstreams/mcp/helpdesk.ts, modern.ts): the spec doesn't import the code it checks. */
const HELPDESK_KEY = 'test-only-helpdesk-key-8a2c'
const MODERN_BEARER_KEY = 'test-only-modern-bearer-key-7e40'
/** A fixture-only canary: no server holds it, and every place a key could land is searched for it. */
const WRONG = `CANARY-wrong-key-${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`
const NO_ADDRESSES = { metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null }

/** Every answer this spec read, for the canary scan at the end, and the connections it made (other specs write lines too). */
const answers: string[] = []
const made: string[] = []
let auditMark = 0
let logsMark: { product: number; hub: number } = { product: 0, hub: 0 }

const body = (slug: string, mcp: string, key: { header: string; prefix: string }) => ({
  slug, name: 'Help desk', about: 'Tickets',
  binding: { transport: 'https', path: 'key', destinations: { mcp, ...NO_ADDRESSES }, key, settings: {} },
})
const KEY_HEADER = { header: 'X-Api-Key', prefix: '' }
const BEARER_HEADER = { header: 'Authorization', prefix: 'Bearer ' }

const noted = (r: Reply): Reply => {
  answers.push(`${r.status}\n${JSON.stringify(r.headers)}\n${r.text}`)
  return r
}
async function prepare(request: APIRequestContext, slug: string, mcp: string, key: { header: string; prefix: string }) {
  const r = noted(await call(request, admin, 'POST', '/api/tools/connections', { json: body(slug, mcp, key) }))
  expect(r.status, r.text).toBe(201)
  made.push(`mcp:${slug}`)
  return r.json as Record<string, any>
}
const put = async (request: APIRequestContext, id: string, json: unknown, who = admin) => noted(await call(request, who, 'PUT', `/api/tools/connections/${id}/credential`, { json }))
const giveKey = (request: APIRequestContext, id: string, key: string, who = admin) => put(request, id, { kind: 'key', key }, who)
const detail = async (request: APIRequestContext, id: string) => {
  const r = noted(await call(request, admin, 'GET', `/api/tools/connections/${id}`))
  expect(r.status, r.text).toBe(200)
  return r.json as { generation: number; rev: number; state: string; path: string }
}
type Tool = { name: string; defHash: string; mode: string }
const snapshot = async (request: APIRequestContext, id: string) => {
  const r = noted(await call(request, admin, 'GET', `/api/tools/connections/${id}/tools`))
  expect(r.status, r.text).toBe(200)
  return r.json as { generation: number; rev: number; tools: Tool[] }
}
const confirm = async (request: APIRequestContext, id: string, reads: string[]) => {
  const s = await snapshot(request, id)
  const r = noted(await call(request, admin, 'PUT', `/api/tools/connections/${id}/tools`, { json: {
    generation: s.generation, ifRev: s.rev, tools: s.tools.filter(t => reads.includes(t.name)).map(t => ({ name: t.name, defHash: t.defHash, mode: 'read' })),
  } }))
  expect(r.status, r.text).toBe(200)
}
const check = async (request: APIRequestContext, id: string) => noted(await call(request, admin, 'POST', `/api/tools/connections/${id}/check`))

type LogLine = { seq: number; host: string; path: string; method: string; credential: string; rpc?: string; tool?: string }
/**
 * The log's mark is its last number (`logSeq`), never its length: the log keeps its newest 10,000 entries, so at the cap
 * its length stops growing and a slice by length reads nothing, which makes every "nothing happened" check pass vacuously.
 */
const fixtureMark = async (request: APIRequestContext): Promise<number> => ((await fakeState(request)) as unknown as { fixtures: { logSeq: number } }).fixtures.logSeq
/**
 * The lines since a mark. Fails loud when the log lost evidence after the mark (a fakes reset or restart: a gap, or a lower
 * number), so a "nothing happened" check can't pass on a log that was emptied under it.
 */
const logSince = async (request: APIRequestContext, from: number): Promise<LogLine[]> => {
  const f = ((await fakeState(request)) as unknown as { fixtures: { log: LogLine[]; logSeq: number } }).fixtures
  expect(wireEvidenceLost(f.log, f.logSeq, from), 'the fixtures\' log lost entries after the mark, so its evidence is gone').toBe(false)
  return f.log.filter(l => l.seq > from)
}
const at = (lines: LogLine[], host: string, path: string) => lines.filter(l => l.host === host && l.path === path).map(l => `${l.method} ${l.rpc ?? '-'} ${l.credential}`)

test.beforeAll(async ({ request }) => {
  auditMark = auditMax()
  logsMark = await logMark(request)
})

test('a pasted address becomes a confirmed list: detect, prepare, the key, its check, the tools, a confirm, and a credentialed list with the saved key', async ({ request }) => {
  const slug = unique()
  const id = `mcp:${slug}`
  const detected = noted(await call(request, admin, 'POST', '/api/tools/connections/detect', { json: { url: HELPDESK } }))
  expect(detected.status, detected.text).toBe(200)
  expect(detected.json).toMatchObject({ outcome: 'key', reason: null, destinations: { mcp: HELPDESK } })
  await prepare(request, slug, detected.json.destinations.mcp, KEY_HEADER)
  try {
    expect(await detail(request, id)).toMatchObject({ state: 'waiting_key', generation: 1, path: 'key' })

    // Who may give it: an Admin (connections.spec.ts runs the Admin's ladder); a Member is refused
    // before the hub, a malformed body never reaches it.
    expectError(await giveKey(request, id, HELPDESK_KEY, member), 403, 'forbidden')
    for (const bad of [{}, { kind: 'key' }, { kind: 'key', key: 'two words' }, { kind: 'key', key: HELPDESK_KEY, extra: 1 }, { kind: 'token', key: HELPDESK_KEY }]) {
      expectError(await put(request, id, bad), 400, 'invalid')
    }
    expectError(await giveKey(request, 'mcp:nobodyhere', HELPDESK_KEY), 404, 'not_found')
    expect(await detail(request, id)).toMatchObject({ state: 'waiting_key', generation: 1 })

    // The key: checked, saved, 204 with no body; the connection waits for its tools to be confirmed (a new generation).
    const before = await fixtureMark(request)
    const given = await giveKey(request, id, HELPDESK_KEY)
    expect(given.status, given.text).toBe(204)
    expect(given.text).toBe('')
    expect(await detail(request, id)).toMatchObject({ state: 'needs_review', generation: 2 })
    // The check asked the server at its one address, with the key. (No other address was asked, no list went without the
    // key and no tool was called: the hub's own tests read that from a fixture of their own; here other specs share this host.)
    const sent = at(await logSince(request, before), HOSTS.helpdesk, '/mcp')
    expect(sent.some(l => l.endsWith(' key'))).toBe(true)

    // The list, then a confirm: the connection is live, and the saved key still lists (a credentialed list through the hub).
    const s = await snapshot(request, id)
    expect(s.tools.map(t => [t.name, t.mode])).toEqual([['tickets_search', 'new'], ['ticket_get', 'new'], ['ticket_reply', 'new'], ['macro_apply', 'new']])
    await confirm(request, id, ['tickets_search', 'ticket_get'])
    expect(await detail(request, id)).toMatchObject({ state: 'live' })
    const checked = await check(request, id)
    expect(checked.status, checked.text).toBe(200)
    // Live with two of the four confirmed: the other two were held as `new`, which the agent can't use, and the check's list
    // puts them on Needs approval, so they are its two new ones. Counts only: no tool's name or words.
    expect(checked.json).toEqual({ listed: 4, changes: { added: 2, addedAsk: 2, updated: 0, updatedAsk: 0, removed: 0 } })
    expect((await snapshot(request, id)).tools.map(t => [t.name, t.mode])).toEqual([['tickets_search', 'read'], ['ticket_get', 'read'], ['ticket_reply', 'ask'], ['macro_apply', 'ask']])
    const page = await call(request, member, 'GET', '/api/tools')
    expect(page.json.details[id]).toMatchObject({ connection: { id, state: 'live' } })
  } finally {
    await removeConnection(request, id)
  }
})

test('a wrong key is refused before it is saved: 400 with its one listed reason, the connection unchanged, the key echoed nowhere; the right key then goes in', async ({ request }) => {
  const slug = unique()
  const id = `mcp:${slug}`
  await prepare(request, slug, HELPDESK, KEY_HEADER)
  try {
    const before = await fixtureMark(request)
    const refused = await giveKey(request, id, WRONG)
    expectError(refused, 400, 'invalid', 'credential_rejected')
    expect(refused.text).not.toContain(WRONG)
    expect(await detail(request, id)).toMatchObject({ state: 'waiting_key', generation: 1 })
    // The control: the server was asked with it (it is what refused it), at its endpoint.
    expect(at(await logSince(request, before), HOSTS.helpdesk, '/mcp').some(l => l.endsWith(' key'))).toBe(true)
    const good = await giveKey(request, id, HELPDESK_KEY)
    expect(good.status, good.text).toBe(204)
    expect(await detail(request, id)).toMatchObject({ state: 'needs_review', generation: 2 })
  } finally {
    await removeConnection(request, id)
  }
})

test('a replacement is saved only after its own check: a wrong one changes nothing and the tool still lists; the right one is a new generation that keeps every tool\'s confirm', async ({ request }) => {
  const slug = unique()
  const id = `mcp:${slug}`
  await prepare(request, slug, HELPDESK, KEY_HEADER)
  try {
    expect((await giveKey(request, id, HELPDESK_KEY)).status).toBe(204)
    await confirm(request, id, ['tickets_search'])
    const live = await detail(request, id)
    expect(live.state).toBe('live')
    expectError(await giveKey(request, id, WRONG), 400, 'invalid', 'credential_rejected')
    expect(await detail(request, id)).toEqual(live)
    const stillLists = await check(request, id)
    expect(stillLists.status, stillLists.text).toBe(200)
    // The right one: a new generation under the same binding, so the tool keeps its confirm and mode and the connection
    // is live again at once, with no review and before any Tools-page read.
    expect((await giveKey(request, id, HELPDESK_KEY)).status).toBe(204)
    expect(await detail(request, id)).toMatchObject({ state: 'live', generation: live.generation + 1 })
    const kept = await snapshot(request, id)
    expect(kept.tools.find(t => t.name === 'tickets_search')).toMatchObject({ mode: 'read', hidden: null })
  } finally {
    await removeConnection(request, id)
  }
})

test('a key the server revokes turns the tool `needs_key`; nothing leaves after it, and a key the server still refuses is no replacement', async ({ request }) => {
  const slug = unique()
  const id = `mcp:${slug}`
  await prepare(request, slug, BEARER, BEARER_HEADER)
  try {
    expect((await giveKey(request, id, MODERN_BEARER_KEY)).status).toBe(204)
    await confirm(request, id, ['notes_search'])
    const live = await detail(request, id)
    expect(live.state).toBe('live')
    // The control: it lists with the key, and the Authorization header carried it (the server took it).
    const fine = await check(request, id)
    expect(fine.status, fine.text).toBe(200)

    const revoked = await hook(request, { op: 'set', fixtures: { revokeKey: 'modernBearer' } })
    expect(revoked.status, revoked.text).toBe(200)
    expectError(await check(request, id), 400, 'invalid', 'credential_rejected')
    expect(await detail(request, id)).toMatchObject({ state: 'needs_key', generation: live.generation })
    // The Tools page says it after the next sync.
    const page = await call(request, member, 'GET', '/api/tools')
    expect(page.json.details[id]).toMatchObject({ connection: { id, state: 'needs_key' } })

    // Nothing leaves any more: the key is gone, so another check is refused without a request to the server.
    const before = await fixtureMark(request)
    expectError(await check(request, id), 400, 'invalid', 'credential_rejected')
    // (The detect spec asks this address with no credential; only a credentialed request would be this connection's.)
    expect(at(await logSince(request, before), HOSTS.modern, '/key-bearer/mcp').filter(l => !l.endsWith(' none'))).toEqual([])
    // The revoked key is no replacement.
    expectError(await giveKey(request, id, MODERN_BEARER_KEY), 400, 'invalid', 'credential_rejected')
    expect(await detail(request, id)).toMatchObject({ state: 'needs_key' })
  } finally {
    await removeConnection(request, id)
  }
})

test('a key goes in only for a connection that waits for one: a connection with no credential, and one that is gone, refuse it', async ({ request }) => {
  const slug = unique()
  const id = `mcp:${slug}`
  const opened = noted(await call(request, admin, 'POST', '/api/tools/connections', { json: {
    slug, name: 'Open desk', about: 'No key',
    binding: { transport: 'https', path: 'none', destinations: { mcp: `https://${HOSTS.modern}/open/mcp`, ...NO_ADDRESSES }, settings: {} },
  } }))
  expect(opened.status, opened.text).toBe(201)
  made.push(id)
  try {
    expectError(await giveKey(request, id, HELPDESK_KEY), 400, 'invalid')
    expect(await detail(request, id)).toMatchObject({ path: 'none', generation: 1 })
  } finally {
    await removeConnection(request, id)
  }
})

test('the whole run: one audit line for each attempt (who, which kind, how it ended), and the key is in no answer, line, row, log or fixture state', async ({ request }) => {
  const lines = auditAfter(auditMark).filter(l => l.action === 'connection.credential' && made.includes(l.target_id ?? ''))
  const outcomes = lines.map(l => JSON.parse(l.args_json) as { kind: string; outcome: string })
  // Every attempt the hub answered, in order of the tests: refused ones carry their code, taken ones `ok`. The refusals before
  // the hub (a caller, a malformed body, an unknown connection) write none.
  expect(outcomes.map(o => o.outcome)).toEqual(['ok', 'connect_refused', 'ok', 'ok', 'connect_refused', 'ok', 'ok', 'connect_refused', 'invalid_args'])
  expect(new Set(outcomes.map(o => o.kind))).toEqual(new Set(['key']))
  expect(new Set(lines.map(l => l.actor_id))).toEqual(new Set([lines[0]!.actor_id]))

  const dump = [
    ...answers,
    JSON.stringify(auditAfter(auditMark)),
    JSON.stringify(readSql('SELECT * FROM tool_connections')),
    JSON.stringify(readSql('SELECT * FROM tool_connection_tools')),
    (await workerLogs(request, logsMark)).join('\n'),
    JSON.stringify((await fakeState(request) as unknown as { fixtures: unknown }).fixtures),
  ].join('\n')
  // The control: the scan reads real output (it holds the connections' own ids and the credential lines).
  expect(dump).toContain('connection.credential')
  for (const secret of [HELPDESK_KEY, MODERN_BEARER_KEY, WRONG]) expect(dump.includes(secret), secret).toBe(false)
})
// The write on the helpdesk (key) fixture (M4-W2's flow repeated with a key) is the third test of mcp-writes.spec.ts: the ceiling
// row it turns on is global, so it runs in that file, where the tests are serial.

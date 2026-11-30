// Stage 1 M4-W2 (N46) on the test build (CI's `test-build`, no container): a connected tool's write through the real
// Worker, the egress's `actions` handler (the test-fakes hook's `action` op: a made-up run grant, everything after it
// the real path), the outbox's routes, BrandAgent's own alarm, `HUB_WRITE` into the hub's WriteGateway and the
// connection's own object, against the modern MCP fixture's open address (`/open/mcp`, its `notes_write` tool). The
// fixture's write log (the hook's `state`) is what reached the server. Each test prepares and removes its own
// `mcp:<unique>` connection; the ceiling row is turned on only through the hook and off again after.
// It would fail if:
//  - a member's write wasn't an admins card naming `unreviewed`, or the member could answer it;
//  - the approved write didn't go out exactly once, with the arguments the card showed, and show as sent;
//  - the first turn after the confirm (no GET /api/tools in between) didn't offer the confirmed write: the prompt the
//    Worker builds then (the hook's `prompt` op, the turn's own builder) must name the connection in its acting line,
//    since that line's presence is the turn's `actions` flag, which decides whether the tool is offered at all (the strict
//    guard is server/api/tool-connections/copy-sync.test.ts; this is its end to end check on the test build);
//  - a trust flip during the hold didn't stop the send (the fixture received it), or the card didn't say it failed.
// The first two tests use the open address; the third (M4-B) runs the same write on the helpdesk fixture, whose connection
// holds an API key; the fourth (M4-P2) on a built connector (the kit's example over the REST fixture). It lives here because the ceiling row is global: a spec in another file turning it on and off at the
// same time would break this one (Playwright runs files in parallel, the tests of one file one at a time).
import type { APIRequestContext } from '@playwright/test'
import { expect, test } from '@playwright/test'
import { HOSTS } from '../../test/upstreams/mcp/wire.ts'
import { createChat } from './chat-kit.ts'
import { hook, turnPrompt } from './fakes-kit.ts'
import { actor, call, expectError, me } from './kit.ts'

const inhouse = actor('inhouse')
const admin = actor('admin')
const dana = actor('memberA')
const OPEN = `https://${HOSTS.modern}/open/mcp`

test.describe.configure({ mode: 'serial' })

const unique = () => `w2${crypto.randomUUID().replaceAll('-', '').slice(0, 18)}`
let danaId = ''
let danaChat = ''

const ceiling = async (request: APIRequestContext, enabled: boolean) => {
  const r = await hook(request, { op: 'ceiling', operation: 'mcp.tool.call', enabled, perDayMax: 50, unitsMax: 1 })
  expect(r.status, r.text).toBe(200)
}

/** A connection on the open address with `notes_write` confirmed as a write; its id. */
async function connect(request: APIRequestContext, slug: string): Promise<string> {
  const id = `mcp:${slug}`
  const made = await call(request, inhouse, 'POST', '/api/tools/connections', { json: {
    slug, name: 'Notes desk', about: 'Team notes', adminMaySignIn: false,
    binding: { transport: 'https', path: 'none', destinations: { mcp: OPEN, metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null }, settings: {} },
  } })
  expect(made.status, made.text).toBe(201)
  const snap = await call(request, inhouse, 'GET', `/api/tools/connections/${id}/tools`)
  expect(snap.status, snap.text).toBe(200)
  const write = (snap.json.tools as { name: string; defHash: string }[]).find(t => t.name === 'notes_write')!
  const confirmed = await call(request, inhouse, 'PUT', `/api/tools/connections/${id}/tools`, { json: {
    generation: snap.json.generation, ifRev: snap.json.rev, tools: [{ name: 'notes_write', defHash: write.defHash, mode: 'write' }],
  } })
  expect(confirmed.status, confirmed.text).toBe(200)
  return id
}
const remove = async (request: APIRequestContext, id: string) => {
  const r = await call(request, inhouse, 'DELETE', `/api/tools/connections/${id}`)
  expect([200, 404], r.text).toContain(r.status)
}
/** The fixture's write log for this test's own text. */
const writesOf = async (request: APIRequestContext, text: string) => {
  const r = await hook(request, { op: 'state' })
  expect(r.status, r.text).toBe(200)
  return ((r.json.fixtures as { modern: { writes: { endpoint: string; tool: string; args: Record<string, unknown> }[] } }).modern.writes)
    .filter(x => x.args.text === text)
}
const ask = async (request: APIRequestContext, slug: string, text: string) => {
  const r = await hook(request, { op: 'action', as: { memberId: danaId, chatId: danaChat }, operation: 'mcp.tool.call', tool: `${slug}_notes_write`, args: { folder: 'ops', text } })
  expect(r.status, r.text).toBe(200)
  return r.json.result as { outcome: string; action: Record<string, any> }
}
const card = async (request: APIRequestContext, id: string) => {
  const r = await call(request, admin, 'GET', `/api/actions/${id}`)
  expect(r.status, r.text).toBe(200)
  return r.json as { id: string; rev: number; state: string; approverKind: string; result?: string }
}
const answer = (request: APIRequestContext, who = admin, id: string, ifRev: number) =>
  call(request, who, 'POST', `/api/actions/${id}/answer`, { json: { choice: 'approve', ifRev } })
const until = (request: APIRequestContext, id: string, state: string) =>
  expect.poll(async () => (await card(request, id)).state, { timeout: 45_000, intervals: [500] }).toBe(state)

test.beforeAll(async ({ request }) => {
  danaId = (await me(request, dana)).memberId
  danaChat = await createChat(request, dana)
  await ceiling(request, false)
})
test.afterAll(async ({ request }) => {
  await ceiling(request, false)
})

test('a write on a connected tool asks an admin, goes out once and shows as sent', async ({ request }) => {
  const slug = unique()
  const id = await connect(request, slug)
  const text = `restock ${slug}`
  try {
    await ceiling(request, true)
    // The first turn after the confirm, with no Tools page load in between: the write is offered (named in the acting line).
    const acting = /make a change through a write tool of a tool connected by address \(([^;]*); each write tool is on the `actions` server/.exec(await turnPrompt(request))
    expect(acting, 'the prompt has no acting line for a connected write').not.toBeNull()
    expect(acting![1]).toContain(`Notes desk (\`${slug}_*\`)`)
    const asked = await ask(request, slug, text)
    expect(asked).toMatchObject({
      outcome: 'waiting',
      action: { operation: 'mcp.tool.call', verdict: 'exact', guardrail: 'unreviewed', approver_kind: 'admins', asked_by: danaId, account_id: id },
    })
    expect(JSON.parse(asked.action.card_json)).toMatchObject({ title: `Use ${slug}_notes_write in Notes desk`, lines: ['folder: "ops"', `text: "${text}"`] })
    const actionId = asked.action.id as string
    const c = await card(request, actionId)
    expect(c).toMatchObject({ state: 'waiting', approverKind: 'admins' })
    // Its member asker can't answer it; an admin does.
    expectError(await answer(request, dana, actionId, c.rev), 403, 'forbidden', 'not_owner')
    expect(await writesOf(request, text)).toEqual([])
    const ok = await answer(request, admin, actionId, c.rev)
    expect(ok.status, ok.text).toBe(200)
    await until(request, actionId, 'sent')
    expect((await card(request, actionId)).result).toContain(`${slug}_notes_write ran`)
    expect(await writesOf(request, text)).toEqual([{ endpoint: '/open/mcp', tool: 'notes_write', args: { folder: 'ops', text } }])
  } finally {
    await ceiling(request, false)
    await remove(request, id)
  }
})

test('a trust flip during the hold stops the send: nothing reaches the tool, and the card says it didn\'t go out', async ({ request }) => {
  const slug = unique()
  const id = await connect(request, slug)
  const text = `flip ${slug}`
  try {
    await ceiling(request, true)
    const actionId = (await ask(request, slug, text)).action.id as string
    const ok = await answer(request, admin, actionId, (await card(request, actionId)).rev)
    expect(ok.status, ok.text).toBe(200)
    const view = await call(request, inhouse, 'GET', `/api/tools/connections/${id}`)
    expect(view.status, view.text).toBe(200)
    const flipped = await call(request, inhouse, 'PUT', `/api/tools/connections/${id}/trusted`, { json: { trusted: true, ifRev: view.json.rev } })
    expect(flipped.status, flipped.text).toBe(200)
    await until(request, actionId, 'failed')
    expect(await writesOf(request, text)).toEqual([])
  } finally {
    await ceiling(request, false)
    await remove(request, id)
  }
})

const HELPDESK = `https://${HOSTS.helpdesk}/mcp`
/** The helpdesk fixture's invented key, written out here (test/upstreams/mcp/helpdesk.ts): the spec doesn't import the code it checks. */
const HELPDESK_KEY = 'test-only-helpdesk-key-8a2c'

test('the same on a tool connected with an API key (M4-B): the key is given, `ticket_reply` is confirmed as a write, the admin\'s answer sends it once, with the key', async ({ request }) => {
  const slug = unique()
  const id = `mcp:${slug}`
  const text = `reply ${slug}`
  const made = await call(request, inhouse, 'POST', '/api/tools/connections', { json: {
    slug, name: 'Help desk', about: 'Tickets', adminMaySignIn: false,
    binding: { transport: 'https', path: 'key', destinations: { mcp: HELPDESK, metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null }, key: { header: 'X-Api-Key', prefix: '' }, settings: {} },
  } })
  expect(made.status, made.text).toBe(201)
  try {
    const given = await call(request, inhouse, 'PUT', `/api/tools/connections/${id}/credential`, { json: { kind: 'key', key: HELPDESK_KEY } })
    expect(given.status, given.text).toBe(204)
    const snap = await call(request, inhouse, 'GET', `/api/tools/connections/${id}/tools`)
    expect(snap.status, snap.text).toBe(200)
    const reply = (snap.json.tools as { name: string; defHash: string }[]).find(t => t.name === 'ticket_reply')!
    const confirmed = await call(request, inhouse, 'PUT', `/api/tools/connections/${id}/tools`, { json: {
      generation: snap.json.generation, ifRev: snap.json.rev, tools: [{ name: 'ticket_reply', defHash: reply.defHash, mode: 'write' }],
    } })
    expect(confirmed.status, confirmed.text).toBe(200)

    await ceiling(request, true)
    const args = { ticket_id: 1001, body: text, channel: 'email' }
    const r = await hook(request, { op: 'action', as: { memberId: danaId, chatId: danaChat }, operation: 'mcp.tool.call', tool: `${slug}_ticket_reply`, args })
    expect(r.status, r.text).toBe(200)
    const asked = r.json.result as { outcome: string; action: Record<string, any> }
    expect(asked).toMatchObject({ outcome: 'waiting', action: { operation: 'mcp.tool.call', guardrail: 'unreviewed', approver_kind: 'admins', asked_by: danaId, account_id: id } })
    const actionId = asked.action.id as string
    const c = await card(request, actionId)
    expect(c).toMatchObject({ state: 'waiting', approverKind: 'admins' })
    expectError(await answer(request, dana, actionId, c.rev), 403, 'forbidden', 'not_owner')
    const helpdeskWrites = async () => {
      const s = await hook(request, { op: 'state' })
      expect(s.status, s.text).toBe(200)
      return (s.json.fixtures as { helpdesk: { writes: { endpoint: string; tool: string; args: Record<string, unknown> }[] } }).helpdesk.writes.filter(w => w.args.body === text)
    }
    expect(await helpdeskWrites()).toEqual([])
    const ok = await answer(request, admin, actionId, c.rev)
    expect(ok.status, ok.text).toBe(200)
    await until(request, actionId, 'sent')
    // Once, with the arguments the card showed: the server took it, so the key it was sent with was the one given.
    expect(await helpdeskWrites()).toEqual([{ endpoint: '/mcp', tool: 'ticket_reply', args }])
  } finally {
    await ceiling(request, false)
    await remove(request, id)
  }
})

const CONNECTOR_KEY = 'test-only-rest-key-5c9d'

test('the same on a built connector (M4-P2): `order_note_add` is marked write in code and confirmed as a write; the member\'s write asks an admin with no request to the service, and the admin\'s answer sends it once', async ({ request }) => {
  const slug = unique()
  const id = `mcp:${slug}`
  const text = `note ${slug}`
  const made = await call(request, inhouse, 'POST', '/api/tools/connections', { json: {
    slug, name: 'Back office', about: 'Orders', adminMaySignIn: false,
    binding: { transport: 'connector', connector: 'fixture-rest', settings: {} },
  } })
  expect(made.status, made.text).toBe(201)
  try {
    const given = await call(request, inhouse, 'PUT', `/api/tools/connections/${id}/credential`, { json: { kind: 'key', key: CONNECTOR_KEY } })
    expect(given.status, given.text).toBe(204)
    const snap = await call(request, inhouse, 'GET', `/api/tools/connections/${id}/tools`)
    expect(snap.status, snap.text).toBe(200)
    const note = (snap.json.tools as { name: string; defHash: string; readOnlyHint: boolean }[]).find(t => t.name === 'order_note_add')!
    expect(note.readOnlyHint).toBe(false)
    const confirmed = await call(request, inhouse, 'PUT', `/api/tools/connections/${id}/tools`, { json: {
      generation: snap.json.generation, ifRev: snap.json.rev, tools: [{ name: 'order_note_add', defHash: note.defHash, mode: 'write' }],
    } })
    expect(confirmed.status, confirmed.text).toBe(200)

    // This test's own note, and the POSTs to notes (no other spec writes through the REST fixture).
    const rest = async () => {
      const s = await hook(request, { op: 'state' })
      expect(s.status, s.text).toBe(200)
      return (s.json.fixtures as { rest: { requests: { method: string; path: string }[]; notes: { order: string; text: string }[] } }).rest
    }
    const posts = async () => (await rest()).requests.filter(r => r.method === 'POST').length
    await ceiling(request, true)
    // Read before the member asks, so a request the ask itself sent would show as one more.
    const postsBefore = await posts()
    const args = { id: 'o-1042', text }
    const r = await hook(request, { op: 'action', as: { memberId: danaId, chatId: danaChat }, operation: 'mcp.tool.call', tool: `${slug}_order_note_add`, args })
    expect(r.status, r.text).toBe(200)
    const asked = r.json.result as { outcome: string; action: Record<string, any> }
    expect(asked).toMatchObject({ outcome: 'waiting', action: { operation: 'mcp.tool.call', verdict: 'exact', guardrail: 'unreviewed', approver_kind: 'admins', asked_by: danaId, account_id: id } })
    expect(JSON.parse(asked.action.card_json)).toMatchObject({ title: `Use ${slug}_order_note_add in Back office`, lines: ['id: "o-1042"', `text: "${text}"`] })
    const actionId = asked.action.id as string
    const c = await card(request, actionId)
    expect(c).toMatchObject({ state: 'waiting', approverKind: 'admins' })
    expectError(await answer(request, dana, actionId, c.rev), 403, 'forbidden', 'not_owner')
    // Asked, not sent: nothing reached the service while the card waits.
    expect(await posts()).toBe(postsBefore)
    expect((await rest()).notes.filter(n => n.text === text)).toEqual([])
    const ok = await answer(request, admin, actionId, c.rev)
    expect(ok.status, ok.text).toBe(200)
    await until(request, actionId, 'sent')
    // The control, once: one note and one more POST, with the key the connection holds (the service took it).
    expect((await rest()).notes.filter(n => n.text === text)).toEqual([{ order: 'o-1042', text }])
    expect(await posts()).toBe(postsBefore + 1)
  } finally {
    await ceiling(request, false)
    await remove(request, id)
  }
})

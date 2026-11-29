// Stage 1 M4-W2 (N46) on the test build (CI's `test-build`, no container): a connected tool's write through the real
// Worker, the egress's `actions` handler (the test-fakes hook's `action` op: a made-up run grant, everything after it
// the real path), the outbox's routes, BrandAgent's own alarm, `HUB_WRITE` into the hub's WriteGateway and the
// connection's own object, against the modern MCP fixture's open address (`/open/mcp`, its `notes_write` tool). The
// fixture's write log (the hook's `state`) is what reached the server. Each test prepares and removes its own
// `mcp:<unique>` connection; the ceiling row is turned on only through the hook and off again after.
// It would fail if:
//  - a member's write wasn't an admins card naming `unreviewed`, or the member could answer it;
//  - the approved write didn't go out exactly once, with the arguments the card showed, and show as sent;
//  - a trust flip during the hold didn't stop the send (the fixture received it), or the card didn't say it failed.
// The helpdesk fixture needs a key, and keys are M4-B's (credentialFor answers `not_built` until it lands): this spec
// uses the open address, and M4-B's spec runs the same write on the helpdesk fixture.
import type { APIRequestContext } from '@playwright/test'
import { expect, test } from '@playwright/test'
import { HOSTS } from '../../test/upstreams/mcp/wire.ts'
import { createChat } from './chat-kit.ts'
import { hook } from './fakes-kit.ts'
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

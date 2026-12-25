// The brand's Slack connection's tools through the hub, pause, disconnect, reconnect, the private-search policy and the
// system prompt (P5 W5, acceptance 2, 4 and 6; open-tools T3b: Slack is a connection by Slack's MCP address), against
// the test build's fakes. The hub's ReadGateway is reached through the test-fakes hook's `hub` op (the egress route needs
// a run token a spec can't mint); the prompt through its `prompt` op (the trace's steps carry no system prompt).
// Expected values are literals. Ways it can fail, written first:
//  1. a tool the reviewed manifest hides reaches the model or the upstream, or a write is callable as a read;
//  2. a paused or disconnected connection still lists or answers a tool, or a tool the policy showed outlives it;
//  3. the prompt names a connection that isn't usable, or leaves one out;
//  4. a same-token reconnect revokes the live token or breaks the connection;
//  5. a paused Slack still takes a post;
//  6. a hub tool is always loaded, or a runner route reaches the delivery binding.
import { expect, test } from '@playwright/test'
import { actor, call, expectError } from './kit.ts'
import { ToolsDataSchema } from '../../shared/contract/tools.ts'
import {
  CHANNEL, CONNECTED_LOCATION, connectSlack, ensureDisconnected, fakeReset, fakeSet, fakeState, freshConnect, hook, hubCall, hubToolNames, admin,
  newRun, notifySend, readTools, setListedChannels, setStage, SHOPIFY_ACCOUNT, SLACK_ACCOUNT, slackShown, slackTool, slackToolsIn, sourceOf,
  sourcesUnder, turnPrompt,
} from './fakes-kit.ts'

const dana = actor('memberA')
test.describe.configure({ mode: 'serial' })

const acct = (id: string) => encodeURIComponent(id)
const SEARCH = { keywords: ['supplier'] }
const SEARCH_PUBLIC = slackTool('slack_search_public')
const SEARCH_PRIVATE = slackTool('slack_search_public_and_private')
const slackNames = async (request: Parameters<typeof hubToolNames>[0]) => slackToolsIn(await hubToolNames(request))

test.beforeAll(async ({ request }) => { await fakeReset(request); await ensureDisconnected(request) })
test.afterAll(async ({ request }) => {
  await fakeReset(request)
  await hook(request, { op: 'var', name: 'SLACK_PRIVATE_SEARCH', value: 'off' })
  await ensureDisconnected(request)
})

/** Whether a prompt's connections line names the brand's Slack connection (its name and its tools' start). */
const slackNamed = (prompt: string): boolean => /Tools connected by address: [^\n]*Slack \(tools named `teamslack_\*`/.test(prompt)

test('the system prompt names exactly the usable apps: before a connect, after it and after a disconnect', async ({ request }) => {
  await ensureDisconnected(request)
  expect(slackNamed(await turnPrompt(request)), 'Slack is not named before it is connected').toBe(false)
  await freshConnect(request)
  expect(slackNamed(await turnPrompt(request))).toBe(true)
  const gone = await call(request, admin, 'POST', `/api/tools/${acct(SLACK_ACCOUNT)}/disconnect`, { json: {} })
  expect(gone.status, gone.text).toBe(200)
  expect(slackNamed(await turnPrompt(request)), 'a disconnected connection is not named').toBe(false)
})

test('a tool outside the allowlist and a write are absent from the read list and refused by the hub route, and the fake sees no call for either', async ({ request }) => {
  // The fake lists every Slack tool whatever the grant (`missingScope: 'fail'`), so the reviewed manifest's hidden ones
  // (the file read, and private search with the policy off) reach the hub's list and must stop there.
  await fakeSet(request, { mcp: { missingScope: 'fail' } })
  try {
    await freshConnect(request)
    let names: string[] = []
    for (let i = 0; i < 3; i++) names = await slackNames(request)
    expect(names).toEqual(expect.arrayContaining([SEARCH_PUBLIC, slackTool('slack_read_channel')]))
    for (const hidden of ['slack_read_file', 'slack_search_public_and_private']) expect(names, `${hidden} is hidden by the manifest`).not.toContain(slackTool(hidden))
    expect(names, 'a write is never on the read list').not.toContain(slackTool('slack_send_message'))

    const callsBefore = (await fakeState(request)).mcp.toolCalls.length
    // The runner's hub route runs only what the hub's read list names, so the hidden tool and the write are refused there.
    expect(await hubCall(request, 'callTool', slackTool('slack_read_file'), { file_id: 'F0TEST0001' })).toMatchObject({ ok: false, error: { code: 'not_listed' }, refusedBy: 'egress' })
    expect(await hubCall(request, 'callTool', slackTool('slack_send_message'), { channel_id: CHANNEL.general, message: 'hello' })).toMatchObject({ ok: false, error: { code: 'not_listed' }, refusedBy: 'egress' })
    const after = await fakeState(request)
    expect(after.mcp.toolCalls.length, 'no tools/call reached the fake for the hidden tool or the write').toBe(callsBefore)
    expect(after.mcp.toolCalls.map(t => t.name)).not.toContain('slack_read_file')
    expect(after.mcp.toolCalls.map(t => t.name)).not.toContain('slack_send_message')
  } finally {
    await fakeSet(request, { mcp: { missingScope: 'hide' } })
  }
})

test('pause hides: a paused tool leaves the list and answers paused; unpaused it is back', async ({ request }) => {
  await freshConnect(request)
  expect(await slackNames(request)).toContain(SEARCH_PUBLIC)
  const paused = await call(request, admin, 'PUT', `/api/tools/${acct(SLACK_ACCOUNT)}/paused`, { json: { paused: true } })
  expect(paused.json).toEqual({ paused: true })
  expect((await readTools(request)).details[SLACK_ACCOUNT]?.paused).toBe(true)
  expect(await slackNames(request), 'no Slack tool while paused').toEqual([])
  // A paused tool isn't on the read list, so the runner's hub route refuses it before the hub.
  expect(await hubCall(request, 'callTool', SEARCH_PUBLIC, SEARCH)).toMatchObject({ ok: false, error: { code: 'not_listed' }, refusedBy: 'egress' })
  const back = await call(request, admin, 'PUT', `/api/tools/${acct(SLACK_ACCOUNT)}/paused`, { json: { paused: false } })
  expect(back.json).toEqual({ paused: false })
  expect(await slackNames(request)).toContain(SEARCH_PUBLIC)
  expect((await hubCall(request, 'callTool', SEARCH_PUBLIC, SEARCH)).ok).toBe(true)
})

test('disconnect: revoked true, then no Slack tool is listed; a Shopify disconnect is a 409', async ({ request }) => {
  await freshConnect(request)
  const gone = await call(request, admin, 'POST', `/api/tools/${acct(SLACK_ACCOUNT)}/disconnect`, { json: {} })
  expect(gone.status, gone.text).toBe(200)
  expect(gone.json).toEqual({ revoked: true })
  expect(await slackNames(request)).toEqual([])
  expect(slackShown(await readTools(request))).toBe(false)
  expectError(await call(request, admin, 'POST', `/api/tools/${acct(SHOPIFY_ACCOUNT)}/disconnect`, { json: {} }), 409, 'conflict', 'not_disconnectable')
})

test('reconnect after a disconnect: a full connect ends active and the Slack tools are listed again', async ({ request }) => {
  await freshConnect(request)
  await call(request, admin, 'POST', `/api/tools/${acct(SLACK_ACCOUNT)}/disconnect`, { json: {} })
  expect(await slackNames(request)).toEqual([])
  const again = await connectSlack(request)
  expect(again.location).toBe(CONNECTED_LOCATION)
  expect(slackShown(await readTools(request))).toBe(true)
  expect(await slackNames(request)).toContain(SEARCH_PUBLIC)
})

test('the private-search policy: a tool it showed leaves the read list and the hub route at once when it goes off, and the public tools stay', async ({ request }) => {
  const on = await hook(request, { op: 'var', name: 'SLACK_PRIVATE_SEARCH', value: 'on' })
  expect(on.status, on.text).toBe(200)
  try {
    // Signed in under the policy: the sign-in asks the private scopes, so private search is listed and takes its default.
    await freshConnect(request)
    expect(await slackNames(request)).toEqual(expect.arrayContaining([SEARCH_PUBLIC, SEARCH_PRIVATE]))
    const off = await hook(request, { op: 'var', name: 'SLACK_PRIVATE_SEARCH', value: 'off' })
    expect(off.status, off.text).toBe(200)
    const callsBefore = (await fakeState(request)).mcp.toolCalls.length
    expect(await slackNames(request), 'private search is gone with the policy').not.toContain(SEARCH_PRIVATE)
    // A hidden tool isn't on the read list, so the runner's hub route refuses it before the hub.
    expect(await hubCall(request, 'callTool', SEARCH_PRIVATE, SEARCH)).toMatchObject({ ok: false, error: { code: 'not_listed' }, refusedBy: 'egress' })
    expect((await fakeState(request)).mcp.toolCalls.length, 'nothing reached Slack').toBe(callsBefore)
    expect(await slackNames(request), 'the public tools stay').toContain(SEARCH_PUBLIC)
    expect((await hubCall(request, 'callTool', SEARCH_PUBLIC, SEARCH)).ok).toBe(true)
    expect(slackNamed(await turnPrompt(request)), 'the prompt still names Slack').toBe(true)
  } finally {
    const back = await hook(request, { op: 'var', name: 'SLACK_PRIVATE_SEARCH', value: 'off' })
    expect(back.status, back.text).toBe(200)
  }
})

test('a same-token reconnect keeps an active account working and revokes nothing', async ({ request }) => {
  await ensureDisconnected(request)
  await fakeReset(request)
  await fakeSet(request, { mcp: { sameToken: true } })
  const first = await connectSlack(request)
  expect(first.location).toBe(CONNECTED_LOCATION)
  const revokedBefore = (await fakeState(request)).mcp.revoked.length
  const second = await connectSlack(request)
  expect(second.location, 'reconnecting an active account').toBe(CONNECTED_LOCATION)
  expect((await hubCall(request, 'callTool', SEARCH_PUBLIC, SEARCH)).ok, 'the next Slack read succeeds').toBe(true)
  expect((await fakeState(request)).mcp.revoked.length, 'the fake saw no revoke').toBe(revokedBefore)
  await fakeSet(request, { mcp: { sameToken: false } })
})

// Since M2-N (Q3 = A) the post goes through the outbox, whose `resolve` refuses a paused account before anything is asked;
// the notice then reaches the bell instead and says Slack isn't connected or is paused (review round 2).
test('with Slack paused, notification_send to a listed channel reaches the bell, says Slack is paused, and the fake records no post', async ({ request }) => {
  await freshConnect(request)
  await setStage(request, 'Act')
  await setListedChannels(request, [CHANNEL.opsAlerts], true)
  const memberId = (await call(request, dana, 'GET', '/api/me')).json.memberId as string
  const paused = await call(request, admin, 'PUT', `/api/tools/${acct(SLACK_ACCOUNT)}/paused`, { json: { paused: true } })
  expect(paused.json).toEqual({ paused: true })
  const postsBefore = (await fakeState(request)).web.posts.length
  const out = await notifySend(request, newRun(memberId), { to: { channels: ['#ops-alerts'] }, title: 'Stock low', text: `Fern mug ${crypto.randomUUID()}`, format: 'message' })
  expect(JSON.stringify(out)).toContain('sent to the bell (not Slack): Slack isn’t connected or is paused right now')
  expect((await fakeState(request)).web.posts.length, 'the fake recorded no post').toBe(postsBefore)
  await call(request, admin, 'PUT', `/api/tools/${acct(SLACK_ACCOUNT)}/paused`, { json: { paused: false } })
  await setStage(request, 'Watch')
})

test('code mode: a script selecting email or note, aliased through a fragment, is refused and the recorded Shopify sees no request', async ({ request }) => {
  const names = await hubToolNames(request)
  test.skip(!names.includes('code_run'), 'code mode is not listed in this build (branch B)')
  const shopifyBefore = (await fakeState(request)).shopify?.requests.length
  expect(shopifyBefore, 'the hook reports the recorded Shopify upstream\'s requests').toBeDefined()
  for (const field of ['email', 'note']) {
    const code = `const r = await shop.graphql(\`query { orders(first: 1) { nodes { ...F } } } fragment F on Order { alias: ${field} }\`); return r.data`
    const out = await hubCall(request, 'callTool', 'code_run', { code })
    // A script failure is a successful tool result carrying the script's error text, which names the refusal.
    expect(JSON.stringify(out), `${field} is refused`).toContain('field not allowed')
  }
  expect((await fakeState(request)).shopify?.requests.length, 'the recorded upstream saw no request').toBe(shopifyBefore)
})

// The Tools screen crash (P5, ship recording 45046093071): Shopify (client credentials, no OAuth connect) read once is
// `active` and listed as connected, but had no `since`, and the client's sinceLine threw for the whole screen.
test('Shopify read once through the hub: GET /api/tools lists it connected with a stable since, and the client derive accepts it', async ({ request }) => {
  const read = await hubCall(request, 'callTool', 'orders_search', { first: 1 })
  expect(read.ok, 'the recorded Shopify answers a read').toBe(true)
  const first = await call(request, admin, 'GET', '/api/tools')
  expect(first.status, first.text).toBe(200)
  const data = ToolsDataSchema.parse(first.json)
  expect(data.connected).toContain('shopify')
  const since = data.details.shopify?.since
  expect(since, 'connected implies since').toBeDefined()
  // The client's sinceLine (src/state/derive.ts) throws when a listed tool has neither `since` nor `liveBy`: that exact
  // precondition, for every connected tool (this tsconfig's nodenext resolution can't import the client module itself).
  for (const k of data.connected) expect(data.details[k]?.since ?? data.details[k]?.liveBy, `${k} is connected with a date`).toBeDefined()
  // Stable: another read (and another hub call) gives the same date, never the clock.
  expect((await hubCall(request, 'callTool', 'orders_search', { first: 1 })).ok).toBe(true)
  const again = ToolsDataSchema.parse((await call(request, admin, 'GET', '/api/tools')).json)
  expect(again.details.shopify?.since).toEqual(since)
})

test('[static] a hub tool is listed read only, and only the preload mark can load one upfront', async () => {
  // The egress's `tools/list` entry for a hub tool: read only, and its one possible `_meta` is our own preload mark,
  // given only to a tool hub-preload.ts picks (never a `_meta` from the hub or a connection).
  const listed = /export function listedTool\(t: ToolInfo, preload = false\) \{([\s\S]*?)\n\}/.exec(sourceOf('server/egress/hub.ts'))
  expect(listed, 'listedTool is in server/egress/hub.ts').not.toBeNull()
  expect(listed![1]).toContain('readOnlyHint: true')
  expect(listed![1].match(/_meta/g)).toEqual(['_meta'])
  expect(listed![1]).toContain('...(preload ? { _meta: PRELOAD_META } : {})')
  expect(listed![1]).not.toMatch(/alwaysLoad|t\._meta/)
  // Nothing in the runner's source marks a tool always-loaded (its `apps` MCP entry included).
  for (const [file, text] of sourcesUnder('runner/src')) expect(text, `${file} marks nothing always-loaded`).not.toMatch(/alwaysLoad/)
})

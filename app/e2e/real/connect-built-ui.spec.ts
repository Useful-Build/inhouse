// A built connector from the Tools screen to a read, on the test build (CI's `test-build`, no container). The
// Admin pastes the REST fixture's address (it has no MCP server, and the example connector lists its host), starts the
// built connector, gives its key, reviews its tools, confirms, and the confirmed read tool then reads through the egress `/hub/`
// handler (the test-fakes hook's `hub` op runs it with a run's grant, as chat's tool call does), reaching M4-F's REST fixture with
// the key. The API half is e2e/api/connector-kit.spec.ts; this is the screen half, which sent the tool's name as the connector's id.
// Shared state: the REST fixture's log and notes are also written by connector-kit.spec.ts and mcp-writes.spec.ts, so each claim
// below is about this test's own request (a query only it sends), never a count of everything the fixture saw; the connection's
// name (and so its slug) is unique to the run, and removed after it.
// It would fail if:
//  - detect didn't name the connector, or "Start a built connector" sent anything but the id detect named (`fixture-rest`, not the slug);
//  - the prepared connector's dialog had no key view, or showed the old "job is filed" text, or named the pasted address as where the key goes;
//  - the key left the page anywhere but the one credential call, or was on the page, in storage or in the review after;
//  - the review didn't list the connector's tools, or a connector with a wrong key reached Connected;
//  - the confirmed read tool wasn't listed to a run and didn't read (framed as outside data) with the key reaching the service, or the
//    write tool was listed or ran;
//  - the connection opened from its own link didn't open where it stands.
import type { Page } from '@playwright/test'
import { HOSTS } from '../../test/upstreams/mcp/wire.ts'
import { actor, call } from '../api/kit.ts'
import { fakeState, hook } from '../api/fakes-kit.ts'
import { open, signInAs } from '../support/clients/real.js'
import { expect, test } from '../support/test-build/index.js'

const admin = actor('admin')
const stepOf = (page: Page, id: 'address' | 'signin' | 'review' | 'connected') => page.locator(`[data-step="${id}"]`)
/** The fixture's invented key and the connector's id, written out here (test/upstreams/rest/server.ts, connector-kit/example/entry.ts): the spec doesn't import the code it checks. */
const REST_KEY = 'test-only-rest-key-5c9d'
const WRONG = `CANARY-wrong-key-${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`
const CONNECTOR = 'fixture-rest'
const unique = () => `E2e ${crypto.randomUUID().replaceAll('-', '').slice(0, 10)}`

const made: string[] = []
test.afterEach(async ({ request }) => {
  for (const id of made.splice(0)) {
    const r = await call(request, admin, 'DELETE', `/api/tools/connections/${id}`)
    expect([200, 404], r.text).toContain(r.status)
  }
})

test('from the pasted address to a read: the connector detect named, its key, its review, Connected, then the read reaches the service with the key', async ({ page, context, request }) => {
  const sent: { url: string; method: string; body: string | null }[] = []
  page.on('request', r => sent.push({ url: r.url(), method: r.method(), body: r.postData() }))
  const prepares: unknown[] = []
  page.on('request', r => { if (r.method() === 'POST' && new URL(r.url()).pathname.endsWith('/api/tools/connections')) prepares.push(JSON.parse(r.postData() ?? 'null')) })

  await signInAs(context, 'admin')
  await open(page, 'admin', '#/tools/connect')
  await page.getByLabel('Address', { exact: true }).fill(`https://${HOSTS.rest}/api/v1`)
  await page.getByRole('dialog').getByRole('button', { name: 'Continue', exact: true }).click()

  // The choice: detect named the connector, so it is offered. Name it before it is saved (each run its own slug).
  await expect(page.getByRole('button', { name: 'Start a built connector' })).toBeVisible()
  const name = unique()
  const slug = name.toLowerCase().replaceAll(/[^a-z0-9]/g, '')
  await stepOf(page, 'signin').getByRole('button', { name: 'Edit name' }).click()
  await page.getByLabel('Name', { exact: true }).fill(name)
  await page.getByRole('button', { name: 'Start a built connector' }).click()
  made.push(`mcp:${slug}`)

  // The binding carries the id detect named: never the slug made from the name (which can't hold the hyphen).
  await expect(stepOf(page, 'signin')).toContainText('connects with an API key.')
  await expect(page.getByLabel('API key', { exact: true })).toBeVisible()
  expect(prepares).toEqual([expect.objectContaining({ slug, binding: { transport: 'connector', connector: CONNECTOR, settings: {} } })])
  const prepared = (await call(request, admin, 'GET', `/api/tools/connections/mcp:${slug}`)).json as { transport: string; connector: string | null; state: string }
  expect(prepared).toMatchObject({ transport: 'connector', connector: CONNECTOR, state: 'waiting_key' })
  expect(new URL(page.url()).hash).toBe(`#/tools/connect/${slug}`)

  // The dialog is a key server's: one view, the key now, a write-only field, no "job is filed", no claim about where the key goes.
  await expect(page.locator('[data-step]')).toHaveCount(1)
  await expect(stepOf(page, 'signin')).toHaveAttribute('data-state', 'now')
  const key = page.getByLabel('API key', { exact: true })
  await expect(key).toHaveAttribute('type', 'password')
  await expect(page.getByText('The job is filed.')).toHaveCount(0)
  await expect(stepOf(page, 'signin')).not.toContainText('Only sent to')

  // A wrong key is refused by the connector's own check, and nothing moves on (the control is the right key below).
  await key.fill(WRONG)
  await page.getByRole('dialog').getByRole('button', { name: 'Connect', exact: true }).click()
  await expect(page.locator('[data-connect-notice]')).toBeVisible()
  await expect(stepOf(page, 'signin')).toHaveAttribute('data-state', 'now')
  await expect(stepOf(page, 'review')).toHaveCount(0)
  expect(((await call(request, admin, 'GET', `/api/tools/connections/mcp:${slug}`)).json as { state: string }).state).toBe('waiting_key')

  // The key: to the credential route once, nowhere else. On to the review.
  await key.fill(REST_KEY)
  await page.getByRole('dialog').getByRole('button', { name: 'Connect', exact: true }).click()
  await expect(stepOf(page, 'review')).toHaveAttribute('data-state', 'now')
  const carrying = sent.filter(s => s.url.includes(REST_KEY) || (s.body ?? '').includes(REST_KEY))
  expect(carrying.map(s => `${s.method} ${new URL(s.url).pathname}`), 'the key left in the credential call alone').toEqual([`PUT /api/tools/connections/mcp%3A${slug}/credential`])
  expect(await page.content()).not.toContain(REST_KEY)
  expect(await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]))).not.toContain('test-only-rest-key')

  // The review: the connector's two read-marked tools start Always allow, its write-marked tool Needs approval.
  await expect(stepOf(page, 'review').getByRole('heading', { level: 3, name: /^Read-only tools\s·\s2$/ })).toBeVisible()
  await expect(stepOf(page, 'review').getByRole('heading', { level: 3, name: /^Write\/delete tools\s·\s1$/ })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Permission for every write/delete tool: Needs approval' })).toBeVisible()
  // Each tool is named as people read it (orders_find reads "Orders find"), in its group, at its starting level.
  await expect(stepOf(page, 'review').locator('[data-permission-group="read"]').getByRole('button', { name: 'Permission for Orders find: Always allow' })).toBeVisible()
  await expect(stepOf(page, 'review').locator('[data-permission-group="write"]').getByRole('button', { name: 'Permission for Order note add: Needs approval' })).toBeVisible()
  await page.getByRole('button', { name: 'Confirm and connect' }).click()
  await expect(stepOf(page, 'connected')).toHaveAttribute('data-state', 'now')
  await expect(stepOf(page, 'connected')).toContainText(`${name} is connected`)
  await expect(stepOf(page, 'connected').locator('[data-row="ask"]')).toContainText('1 tool makes changes')
  await expect(stepOf(page, 'connected').locator('[data-row="ask"]')).toContainText('Ask each time')
  expect(await call(request, admin, 'GET', `/api/tools/connections/mcp:${slug}`).then(r => r.json)).toMatchObject({ state: 'live', transport: 'connector', connector: CONNECTOR, name })

  // A reload on the connection's own link opens it where it stands.
  await page.reload()
  await expect(stepOf(page, 'connected')).toHaveAttribute('data-state', 'now')

  // The read: the confirmed read tools are listed to a run, the write isn't, and a read reaches the service with the key, framed as outside data.
  const listed = await hook(request, { op: 'hub', method: 'listTools' })
  expect(listed.status, listed.text).toBe(200)
  const mine = ((listed.json as { value: { name: string; source?: string; trust?: string }[] }).value).filter(t => t.name.startsWith(`${slug}_`))
  expect(mine.map(t => [t.name, t.source, t.trust]).sort()).toEqual([[`${slug}_order_fetch`, `mcp:${slug}`, 'untrusted'], [`${slug}_orders_find`, `mcp:${slug}`, 'untrusted']])
  const query = 'ada@fixture.invalid'
  const read = await hook(request, { op: 'hub', method: 'callTool', name: `${slug}_orders_find`, args: { query } })
  expect(read.status, read.text).toBe(200)
  const answer = read.json as { ok: boolean; text?: string }
  expect(answer.ok, JSON.stringify(answer)).toBe(true)
  const framed = JSON.parse(answer.text!) as { outside: boolean; source: string; content: string[] }
  expect(framed).toMatchObject({ outside: true, source: `mcp:${slug}` })
  expect(JSON.parse(framed.content[0]!)).toEqual({ orders: [expect.objectContaining({ id: 'o-1042', customer: query })] })
  const requests = ((await fakeState(request)) as unknown as { fixtures: { rest: { requests: { method: string; path: string; query: string; credential: boolean; status: number }[] } } }).fixtures.rest.requests
  expect(requests).toContainEqual({ method: 'GET', path: '/api/v1/orders', query: `?query=${encodeURIComponent(query)}`, credential: true, status: 200 })
  // The write tool isn't a run's to call (it would ask an admin first), and neither key was ever in the answers.
  const write = await hook(request, { op: 'hub', method: 'callTool', name: `${slug}_order_note_add`, args: { id: 'o-1042', text: `marker-${slug}` } })
  expect(JSON.parse(write.text)).toMatchObject({ ok: false, error: { code: 'not_listed' } })
  for (const secret of [REST_KEY, WRONG]) expect(`${listed.text}${read.text}${write.text}`, secret).not.toContain(secret)
})

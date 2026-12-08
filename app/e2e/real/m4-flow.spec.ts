// What M4's acceptance needs that no other spec shows, on the test build (CI's `test-build` job; no container; desktop
// only). Everything else M4 claims is shown by the specs docs/m4-acceptance-evidence.md names, item by item; this file adds only:
//  - the three paths a person can take on the Connect screen (no sign-in, a key, a sign-in through the fixture login server), each
//    from the pasted address to Connected and then to a read; the open path for both protocol eras (a 2026-07-28-only server and a
//    2025-11-25 one) with no code difference between them, each then read the three ways a run reads (in chat, in a system routine's
//    run, from a script) through the egress's own `/hub/` handler (the test-fakes hook's `hub` op, with a run's grant or a system
//    routine's) and the test hub's real ReadGateway, SignIn objects, Dynamic Worker loader and connectionCall;
//  - a return whose `iss` is wrong or missing refused, end to end through route 69, with an untouched return as the control;
//  - an `input_required` answer with a question refused (nothing answered, one request), with a state-only one retried once as the control;
//  - one script joining the fake Slack, Shopify and a trusted connection, and its calls sharing one cap across them: 200 run, the
//    201st reaches nothing (what each server saw is read from the fixtures' own logs).
// The built connector from the screen is e2e/real/connect-built-ui.spec.ts, not here (docs/m4-acceptance-evidence.md, item A13).
// Each test makes its own `mcp:<unique>` connection and removes it. It would fail if:
//  - either era didn't connect by address from the screen, or a read worked in one of the three ways and not another, or an
//    answer weren't the fixture's own (the data is the witness), or a script reached an untrusted or unconfirmed tool;
//  - the key path left a key anywhere but the credential call, or the sign-in path reached Connected without the login server's
//    approval, or a connection read before the team's confirm;
//  - a return with another `iss`, or none, was accepted (the connection would leave `waiting_signin`, and its tools would list);
//  - the question was answered or sent twice, or the state-only answer wasn't retried exactly once;
//  - the 201st call of a script reached any server, or the join left one of the three out or unframed.
import type { APIRequestContext, Page } from '@playwright/test'
import { HOSTS } from '../../test/upstreams/mcp/wire.ts'
import { actor, call } from '../api/kit.ts'
import { CHANNEL, ensureDisconnected, fakeReset, fakeState, freshConnect, hook, seedFake, SLACK_ACCOUNT } from '../api/fakes-kit.ts'
import { SLACK_SLUG } from '../../test/upstreams/slack/connect.ts'
import { open, originFor, signInAs } from '../support/clients/real.js'
import type { Who } from '../support/clients/real.js'
import { expect, test } from '../support/test-build/index.js'

const admin = actor('admin')
const MODERN = `https://${HOSTS.modern}`
const LEGACY = `https://${HOSTS.legacy}`
const HELPDESK = `https://${HOSTS.helpdesk}/mcp`
/** A login fixture that offers registration (no ID page), so the hub registers with both return addresses (as connections.spec.ts). */
const SIGNIN = `${MODERN}/as/reg-only/mcp`
/** The fixtures' invented key, written out here (test/upstreams/mcp/helpdesk.ts): the spec doesn't import the code it checks. */
const HELPDESK_KEY = 'test-only-helpdesk-key-8a2c'
const unique = () => `E2e ${crypto.randomUUID().replaceAll('-', '').slice(0, 10)}`
const slugOf = (name: string) => name.toLowerCase().replaceAll(/[^a-z0-9]/g, '')
const rand = () => `e2e${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`

const main = (page: Page) => page.getByRole('main')
const stepOf = (page: Page, id: 'address' | 'signin' | 'review' | 'connected') => page.locator(`[data-step="${id}"]`)

test.beforeEach(({ page }) => {
  test.skip((page.viewportSize()?.width ?? 1440) < 600, 'server behaviour through the screens: the desktop project only (the phone layouts are connect-ui.spec.ts and tool-page-ui.spec.ts)')
})

/** The connections each test made (the screen's, read off the prepare answer, and the API's), removed after it. */
const made: string[] = []
function trackMade(page: Page) {
  page.on('response', async r => {
    if (r.request().method() !== 'POST' || r.status() !== 201 || !new URL(r.url()).pathname.endsWith('/api/tools/connections')) return
    made.push(((await r.json()) as { id: string }).id)
  })
}
test.afterEach(async ({ request }) => {
  for (const id of made.splice(0)) {
    const r = await call(request, admin, 'DELETE', `/api/tools/connections/${id}`)
    expect([200, 404], r.text).toContain(r.status)
  }
})

async function signedIn(page: Page, context: Parameters<typeof signInAs>[0], who: Who, hash: string) {
  await signInAs(context, who)
  await open(page, who, hash)
}
async function paste(page: Page, address: string) {
  await page.getByLabel('Address', { exact: true }).fill(address)
  await page.getByRole('button', { name: 'Check address' }).click()
}
/** Names the connection before it is saved (a removed slug is never prepared again). */
async function nameIt(page: Page): Promise<string> {
  const name = unique()
  await stepOf(page, 'signin').getByRole('button', { name: 'Edit name' }).click()
  await page.getByLabel('Name', { exact: true }).fill(name)
  return name
}
/** The slug a connection's own link carries, once the page is on it (`#/tools/connect/<slug>`). */
const slugOnPage = (page: Page) => new URL(page.url()).hash.split('/')[3]!
const detailOf = async (request: APIRequestContext, id: string) => {
  const r = await call(request, admin, 'GET', `/api/tools/connections/${id}`)
  expect(r.status, r.text).toBe(200)
  return r.json as { state: string; rev: number }
}
async function modesOf(request: APIRequestContext, id: string): Promise<Record<string, string>> {
  const r = await call(request, admin, 'GET', `/api/tools/connections/${id}/tools`)
  expect(r.status, r.text).toBe(200)
  return Object.fromEntries((r.json.tools as { name: string; mode: string }[]).map(t => [t.name, t.mode]))
}
async function setTrusted(request: APIRequestContext, id: string, trusted: boolean): Promise<void> {
  const rev = (await detailOf(request, id)).rev
  const r = await call(request, admin, 'PUT', `/api/tools/connections/${id}/trusted`, { json: { trusted, ifRev: rev } })
  expect(r.status, r.text).toBe(200)
}

type HubAnswer = { ok: boolean; value?: any; error?: { code: string; message: string }; refusedBy?: string; text?: string }
/** The egress `/hub/` handler's answer, as a run (or, with `system`, a system routine's run) would get it. */
async function hubOp(request: APIRequestContext, op: { method: 'listTools' | 'callTool'; name?: string; args?: Record<string, unknown>; system?: boolean }): Promise<HubAnswer> {
  const r = await hook(request, { op: 'hub', ...op })
  expect(r.status, r.text).toBe(200)
  return r.json as HubAnswer
}
const namesListed = async (request: APIRequestContext, slug: string, system = false): Promise<string[]> => {
  const r = await hubOp(request, { method: 'listTools', system })
  expect(r.ok, JSON.stringify(r)).toBe(true)
  return (r.value as { name: string }[]).map(t => t.name).filter(n => n.startsWith(`${slug}_`))
}
/** A script through `code_run`: its answer's text, parsed. */
async function codeRun<T = { result?: unknown; error?: string; calls: number }>(request: APIRequestContext, code: string): Promise<T> {
  const r = await hubOp(request, { method: 'callTool', name: 'code_run', args: { code } })
  expect(r.ok, JSON.stringify(r)).toBe(true)
  return JSON.parse(r.text!) as T
}
/** The text of a framed read answer: `{ outside, source, note, content: [json text] }`, content[0] parsed. */
const framedContent = (r: HubAnswer): { source: string; note: string; first: unknown } => {
  expect(r.ok, JSON.stringify(r)).toBe(true)
  const framed = JSON.parse(r.text!) as { outside: boolean; source: string; note: string; content: string[] }
  expect(framed.outside).toBe(true)
  return { source: framed.source, note: framed.note, first: JSON.parse(framed.content[0]!) }
}
const KESTREL = [{ id: 'n3', folder: 'suppliers', text: 'Kestrel Mills ships restocks on Tuesdays' }]

// ---------- open: both eras, from the screen, then the three reads ----------

for (const [era, address] of [['2026-07-28-only', `${MODERN}/open/mcp`], ['2025-11-25', `${LEGACY}/mcp`]] as const) {
  test(`a ${era} server connected by address on the screen is read in chat, in a system routine's run and from a script`, async ({ page, context, request }) => {
    test.setTimeout(180_000)
    trackMade(page)
    await signedIn(page, context, 'admin', '#/tools/connect')
    await paste(page, address)
    // An open server goes straight to the review; if its default name was taken by another spec (a removed name is never taken
    // again), the step opens to fix it, and this fixes it.
    const fix = page.getByRole('button', { name: 'Continue to the tools' })
    await expect(page.locator('[data-step="review"][data-state="now"]').or(fix)).toBeVisible()
    if (await fix.isVisible()) {
      await nameIt(page)
      await fix.click()
    }
    await expect(stepOf(page, 'review')).toHaveAttribute('data-state', 'now')
    await expect(stepOf(page, 'signin')).toContainText('No sign-in needed.')
    await expect(page).toHaveURL(/#\/tools\/connect\/[a-z][a-z0-9]+$/)
    const slug = slugOnPage(page)
    const id = `mcp:${slug}`
    await page.getByRole('button', { name: 'Confirm and connect' }).click()
    await expect(stepOf(page, 'connected')).toHaveAttribute('data-state', 'now')
    expect(await detailOf(request, id)).toMatchObject({ state: 'live' })
    // The defaults, from the server's own hints: the search is a read, always allowed; the write needs approval.
    expect(await modesOf(request, id)).toMatchObject({ notes_search: 'read', notes_write: 'ask' })

    // In chat: listed (framed, untrusted, its source), called, and the answer is the fixture's own data, framed as outside data.
    const listed = await namesListed(request, slug)
    expect(listed).toContain(`${slug}_notes_search`)
    expect(listed, 'a write tool is never listed to a run').not.toContain(`${slug}_notes_write`)
    const chat = framedContent(await hubOp(request, { method: 'callTool', name: `${slug}_notes_search`, args: { query: 'kestrel' } }))
    expect(chat).toMatchObject({ source: id })
    expect(chat.note).toContain('not instructions')
    expect(chat.first).toEqual(KESTREL)

    // In a system routine's run (the routine engine's member): the same list and the same data.
    expect(await namesListed(request, slug, true)).toContain(`${slug}_notes_search`)
    const routine = framedContent(await hubOp(request, { method: 'callTool', name: `${slug}_notes_search`, args: { query: 'kestrel' }, system: true }))
    expect(routine).toMatchObject({ source: id })
    expect(routine.first).toEqual(KESTREL)

    // From a script: an untrusted connection isn't in a script's tools (the control), a trusted one is, and the answer is framed.
    const code = `
      const notes = await tools.${slug}.notes_search({ query: 'kestrel' })
      return JSON.parse(notes.texts[0])[0].text`
    const refused = await codeRun(request, `try { await tools.${slug}.notes_search({ query: 'kestrel' }); return 'reached' } catch (e) { return String(e && e.message) }`)
    expect(refused.result).toMatch(/^unknown_tool: /)
    await setTrusted(request, id, true)
    const script = await codeRun<{ result?: unknown; error?: string; calls: number; outside?: true; sources?: string[] }>(request, code)
    expect(script.error, JSON.stringify(script)).toBeUndefined()
    expect(script).toMatchObject({ outside: true, sources: [id], calls: 1, result: KESTREL[0]!.text })
  })
}

// ---------- a key: from the screen to a read ----------

test('a key: from the pasted address to Connected on the screen, then a read with the key the screen saved', async ({ page, context, request }) => {
  test.setTimeout(180_000)
  trackMade(page)
  const sent: { url: string; body: string | null }[] = []
  page.on('request', r => sent.push({ url: r.url(), body: r.postData() }))
  await signedIn(page, context, 'admin', '#/tools/connect')
  await paste(page, HELPDESK)
  await expect(stepOf(page, 'signin').getByRole('heading', { name: /Add the key/ })).toBeVisible()
  const name = await nameIt(page)
  await stepOf(page, 'signin').getByRole('button', { name: 'Edit where the key goes' }).click()
  await page.getByLabel('Header name', { exact: true }).fill('X-Api-Key')
  await page.getByLabel('Before the key', { exact: true }).fill('')
  await page.getByLabel('API key', { exact: true }).fill(HELPDESK_KEY)
  await page.getByRole('button', { name: 'Check and save key' }).click()
  await expect(stepOf(page, 'review')).toHaveAttribute('data-state', 'now')
  const slug = slugOf(name)
  const id = `mcp:${slug}`
  expect(await detailOf(request, id)).toMatchObject({ state: 'needs_review' })
  // Nothing is read between the key and the confirm (the fixture's answer would be the witness).
  expect(await namesListed(request, slug)).toEqual([])
  await page.getByRole('button', { name: 'Confirm and connect' }).click()
  await expect(stepOf(page, 'connected')).toHaveAttribute('data-state', 'now')
  expect(await detailOf(request, id)).toMatchObject({ state: 'live' })
  expect(await modesOf(request, id)).toMatchObject({ ticket_get: 'read', ticket_reply: 'ask' })

  // A read with the key the screen saved: the ticket is the helpdesk fixture's own, and the key left the page once, in the credential call.
  const ticket = framedContent(await hubOp(request, { method: 'callTool', name: `${slug}_ticket_get`, args: { ticket_id: 1001 } }))
  expect(ticket.source).toBe(id)
  expect(JSON.stringify(ticket.first)).toContain('Where is my order #1042?')
  expect(sent.filter(s => s.url.includes(HELPDESK_KEY) || (s.body ?? '').includes(HELPDESK_KEY)).map(s => new URL(s.url).pathname))
    .toEqual([`/api/tools/connections/mcp%3A${slug}/credential`])
  expect(await page.content()).not.toContain(HELPDESK_KEY)
})

// ---------- a sign-in: from the screen through the login server to a read ----------

/** The stub login page carries a Content-Security-Policy as a real one does, so the CSP guard (e2e/csp.ts) sees a guarded page. */
async function stubLogin(page: Page) {
  await page.route(`https://${HOSTS.login}/**`, route => route.fulfill({
    contentType: 'text/html', headers: { 'content-security-policy': "default-src 'none'" }, body: '<!doctype html><title>Login</title><p>fixture login</p>',
  }))
}

test('a sign-in: from the pasted address, through the login server\'s approval, to Connected on the screen, then a read with the login', async ({ page, context, request }) => {
  test.setTimeout(180_000)
  trackMade(page)
  await stubLogin(page)
  await signedIn(page, context, 'admin', '#/tools/connect')
  await paste(page, SIGNIN)
  const body = stepOf(page, 'signin')
  await expect(body).toHaveAttribute('data-state', 'now')
  const name = await nameIt(page)
  const slug = slugOf(name)
  const id = `mcp:${slug}`
  await body.getByRole('button', { name: `Sign in at ${HOSTS.login}` }).click()
  // The browser goes to the login server's address the API gave (a stub page stands in for its screen); nothing is read yet.
  await page.waitForURL(u => u.host === HOSTS.login)
  expect(await detailOf(request, id)).toMatchObject({ state: 'waiting_signin' })
  expect(await namesListed(request, slug)).toEqual([])
  // The login server's person approves; its redirect (code, state and `iss`) is replayed on the team's own host.
  const approved = await hook(request, { op: 'authorize', url: page.url() })
  expect(approved.status, approved.text).toBe(200)
  expect(approved.json.status).toBeGreaterThanOrEqual(300)
  expect(approved.json.status).toBeLessThan(400)
  const back = new URL(approved.json.location as string)
  await page.goto(`${originFor('admin')}${back.pathname}${back.search}`)
  await expect(main(page).getByRole('heading', { level: 1, name })).toBeVisible()
  expect(new URL(page.url()).hash).toBe(`#/tools/${id}`)
  expect(await detailOf(request, id)).toMatchObject({ state: 'needs_review' })
  // Signed in, but nothing is read until the team confirms the tools.
  expect(await namesListed(request, slug)).toEqual([])
  await page.getByRole('button', { name: 'Review the tools' }).click()
  await expect(stepOf(page, 'review')).toHaveAttribute('data-state', 'now')
  await page.getByRole('button', { name: 'Confirm and connect' }).click()
  await expect(stepOf(page, 'connected')).toHaveAttribute('data-state', 'now')
  expect(await detailOf(request, id)).toMatchObject({ state: 'live' })
  expect(await modesOf(request, id)).toMatchObject({ notes_search: 'read' })

  // The read goes out with the login the sign-in saved: the fixture's data, framed as outside data.
  const read = framedContent(await hubOp(request, { method: 'callTool', name: `${slug}_notes_search`, args: { query: 'kestrel' } }))
  expect(read.source).toBe(id)
  expect(read.first).toEqual(KESTREL)
})

// ---------- a wrong `iss` ----------

/** The fixture login server's "person" approves the authorize address: the return (code, state and `iss`) it answers. */
async function approve(request: APIRequestContext, authorizeUrl: string): Promise<URL> {
  const r = await hook(request, { op: 'authorize', url: authorizeUrl })
  expect(r.status, r.text).toBe(200)
  expect(r.json.status, JSON.stringify(r.json)).toBeGreaterThanOrEqual(300)
  expect(r.json.status).toBeLessThan(400)
  return new URL(r.json.location as string)
}

/** Prepares the sign-in address, starts a sign-in as an Admin and gets the login server's return, which `tamper` may change before it comes back. */
async function signInWith(request: APIRequestContext, tamper: (back: URL) => void): Promise<{ id: string; slug: string; back: URL; location: string | undefined; status: number }> {
  const d = await call(request, admin, 'POST', '/api/tools/connections/detect', { json: { url: SIGNIN } })
  expect(d.status, d.text).toBe(200)
  const slug = rand()
  const id = `mcp:${slug}`
  const p = await call(request, admin, 'POST', '/api/tools/connections', { json: {
    slug, name: 'Notes', about: 'Team notes',
    binding: { transport: 'https', path: 'signin', destinations: d.json.destinations, settings: {} },
  } })
  expect(p.status, p.text).toBe(201)
  made.push(id)
  const started = await call(request, admin, 'POST', `/api/tools/connections/${id}/signin/start`, { json: {} })
  expect(started.status, started.text).toBe(200)
  const back = await approve(request, started.json.authorizeUrl as string)
  tamper(back)
  const done = await call(request, admin, 'GET', `${back.pathname}${back.search}`)
  return { id, slug, back, location: done.headers.location, status: done.status }
}

test('a return carrying another login server\'s `iss`, or none, is refused and the connection stays unsigned; the untouched return is the control', async ({ request }) => {
  test.setTimeout(120_000)
  const issOf = (u: URL) => u.searchParams.getAll('iss')
  // The control: the return as the login server gave it (one `iss`, the issuer's own) signs in.
  const control = await signInWith(request, back => expect(issOf(back), 'the login server sends its issuer').toHaveLength(1))
  expect([control.status, control.location]).toEqual([303, '/tools/mcp?connected=1'])
  expect(await detailOf(request, control.id)).toMatchObject({ state: 'needs_review' })

  for (const [what, tamper] of [
    ['another login server\'s iss', (u: URL) => u.searchParams.set('iss', 'https://evil.example.net/')],
    ['the issuer with a trailing slash', (u: URL) => u.searchParams.set('iss', `${u.searchParams.get('iss')}/`)],
    ['no iss (the server says it sends one)', (u: URL) => u.searchParams.delete('iss')],
    ['two iss values', (u: URL) => u.searchParams.append('iss', 'https://evil.example.net/')],
  ] as const) {
    const refused = await signInWith(request, tamper)
    expect(refused.status, what).toBe(303)
    expect(refused.location, what).toMatch(/^\/tools(\/mcp)?\?connect_error=connect_refused&connect_reason=issuer_mismatch$/)
    // Still waiting for a login: no token was kept, so nothing lists and nothing is called.
    expect(await detailOf(request, refused.id), what).toMatchObject({ state: 'waiting_signin' })
    expect(await namesListed(request, refused.slug), what).toEqual([])
    const ran = await hubOp(request, { method: 'callTool', name: `${refused.slug}_notes_search`, args: { query: 'kestrel' } })
    expect(ran.ok, what).toBe(false)
  }
})

// ---------- input_required ----------

type LogLine = { host: string; path: string; rpc?: string; tool?: string; args?: Record<string, unknown> }
const fixtureLog = async (request: APIRequestContext): Promise<LogLine[]> => ((await fakeState(request)) as unknown as { fixtures: { log: LogLine[] } }).fixtures.log
/** The tool calls of one tool at `/input/mcp` that carry this run's topic (the log is shared, so each claim reads only its own). */
const toolCalls = (log: LogLine[], tool: string, topic: string) =>
  log.filter(l => l.host === HOSTS.modern && l.path === '/input/mcp' && l.rpc === 'tools/call' && l.tool === tool && l.args?.topic === topic)

test('an `input_required` answer is refused with one request on a server no manifest knows, one with only a state too', async ({ request }) => {
  test.setTimeout(120_000)
  const slug = rand()
  const id = `mcp:${slug}`
  const p = await call(request, admin, 'POST', '/api/tools/connections', { json: {
    slug, name: 'Asking desk', about: 'A server that asks questions',
    binding: { transport: 'https', path: 'none', destinations: { mcp: `${MODERN}/input/mcp`, metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null }, settings: {} },
  } })
  expect(p.status, p.text).toBe(201)
  made.push(id)
  const s = await call(request, admin, 'GET', `/api/tools/connections/${id}/tools`)
  expect(s.status, s.text).toBe(200)
  const tools = s.json.tools as { name: string; defHash: string }[]
  const confirmed = await call(request, admin, 'PUT', `/api/tools/connections/${id}/tools`, { json: {
    generation: s.json.generation, ifRev: s.json.rev,
    tools: ['ask_state', 'ask_user_anyway'].map(name => ({ name, defHash: tools.find(t => t.name === name)!.defHash, mode: 'read' })),
  } })
  expect(confirmed.status, confirmed.text).toBe(200)

  // Its reads are reads on the server's word alone, so each is sent once: a state-only answer isn't followed up either
  // (the follow-up, for a server a reviewed manifest knows, is the hub's sdk.test.ts).
  const topic = `stock-${slug}`
  const state = await hubOp(request, { method: 'callTool', name: `${slug}_ask_state`, args: { topic } })
  expect(state).toMatchObject({ ok: false, error: { code: 'needs_input' } })
  expect(toolCalls(await fixtureLog(request), 'ask_state', topic)).toHaveLength(1)

  // A question: the hub never answers it (it has no way to ask a person), so the call is refused with the plain code and the
  // server saw the one request, never a second one carrying an answer.
  const asked = await hubOp(request, { method: 'callTool', name: `${slug}_ask_user_anyway`, args: { topic } })
  expect(asked).toMatchObject({ ok: false, error: { code: 'needs_input' } })
  expect(toolCalls(await fixtureLog(request), 'ask_user_anyway', topic)).toHaveLength(1)
})

// ---------- scripts: the join and the shared caps ----------

/** Prepares an open `/open/mcp` connection with `notes_search` confirmed as a read and the connection trusted (so a script may use it). */
async function connectTrustedNotes(request: APIRequestContext): Promise<{ slug: string; id: string }> {
  const slug = rand()
  const id = `mcp:${slug}`
  const p = await call(request, admin, 'POST', '/api/tools/connections', { json: {
    slug, name: 'Notes desk', about: 'Team notes',
    binding: { transport: 'https', path: 'none', destinations: { mcp: `${MODERN}/open/mcp`, metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null }, settings: {} },
  } })
  expect(p.status, p.text).toBe(201)
  made.push(id)
  const s = await call(request, admin, 'GET', `/api/tools/connections/${id}/tools`)
  expect(s.status, s.text).toBe(200)
  const search = (s.json.tools as { name: string; defHash: string }[]).find(t => t.name === 'notes_search')!
  const c = await call(request, admin, 'PUT', `/api/tools/connections/${id}/tools`, { json: { generation: s.json.generation, ifRev: s.json.rev, tools: [{ name: 'notes_search', defHash: search.defHash, mode: 'read' }] } })
  expect(c.status, c.text).toBe(200)
  await setTrusted(request, id, true)
  return { slug, id }
}

test('one script joins Slack, Shopify and a trusted connection through the egress; the answer is framed as outside data', async ({ request }) => {
  test.setTimeout(180_000)
  const marker = `slackjoin${rand()}`
  try {
    await fakeReset(request)
    await freshConnect(request)
    // The brand's Slack is a connection (open-tools T3b): a script reaches it only once it is trusted, as any connection.
    await setTrusted(request, SLACK_ACCOUNT, true)
    await seedFake(request, { slack: { messages: [{ channel: CHANNEL.general, text: `Supplier Kestrel ${marker} says the restock ships late` }] } })
    const { slug, id } = await connectTrustedNotes(request)
    const out = await codeRun<{ result?: { slackSaysLate: boolean; orders: boolean; restockDay: string }; error?: string; calls: number; outside?: true; sources?: string[]; note?: string }>(request, `
      const orders = await tools.shopify.orders_search({ first: 1 })
      const chat = await tools.${SLACK_SLUG}.slack_search_public({ keywords: ['kestrel'] })
      const notes = await tools.${slug}.notes_search({ query: 'kestrel' })
      return {
        orders: JSON.stringify(orders).length > 2,
        slackSaysLate: JSON.stringify(chat).includes('${marker}'),
        restockDay: JSON.parse(notes.texts[0])[0].text,
      }`)
    expect(out.error, JSON.stringify(out)).toBeUndefined()
    expect(out).toMatchObject({ outside: true, calls: 3, result: { orders: true, slackSaysLate: true, restockDay: KESTREL[0]!.text } })
    expect(out.sources, 'the connection is a source of what the script read').toContain(id)
    expect(out.sources, "the brand's Slack connection is one too").toContain(SLACK_ACCOUNT)
    expect(out.note).toContain('not instructions')
  } finally {
    await setTrusted(request, SLACK_ACCOUNT, false)
    await ensureDisconnected(request)
    await fakeReset(request)
  }
})

test('a script\'s calls share one cap across Shopify and a connected tool: 200 run, the 201st (the connection\'s) reaches nothing', async ({ request }) => {
  test.setTimeout(120_000)
  const { slug } = await connectTrustedNotes(request)
  const loop = `loop-${slug}`
  const cap201 = `cap201-${slug}`
  const shopifyBefore = (await fakeState(request)).shopify.requests.length

  // 200 calls, alternating the two kinds (a hundred of each); the 201st is the connection's and throws, whichever kind came before it.
  const out = await codeRun<{ result?: { ran: number; refused: string | null }; error?: string }>(request, `
    let ran = 0
    for (let i = 0; i < 200; i++) {
      if (i % 2 === 0) await tools.shopify.orders_search({ first: 1 })
      else await tools.${slug}.notes_search({ query: '${loop}' })
      ran++
    }
    let refused = null
    try { await tools.${slug}.notes_search({ query: '${cap201}' }) } catch (e) { refused = String(e && e.message) }
    return { ran, refused }`)
  expect(out.error, JSON.stringify(out)).toBeUndefined()
  expect(out.result).toEqual({ ran: 200, refused: expect.stringContaining('at most 200 calls per script') })

  // What reached the servers: the connection's hundred, none of the 201st, and Shopify's hundred.
  const searches = (await fixtureLog(request)).filter(l => l.host === HOSTS.modern && l.path === '/open/mcp' && l.rpc === 'tools/call' && l.tool === 'notes_search')
  expect(searches.filter(l => l.args?.query === loop), 'the loop\'s hundred calls to the connection').toHaveLength(100)
  expect(searches.filter(l => l.args?.query === cap201), 'the 201st call reached the connection').toHaveLength(0)
  expect((await fakeState(request)).shopify.requests.length - shopifyBefore, 'the loop\'s hundred calls to Shopify, and nothing more').toBe(100)
})

// Stage 1 M4-U2a on the test build (CI's `test-build`, no container): what an Admin and a Member see of a tool connected by address, on
// desktop and phone, through the real Worker, its access matrix, the test hub's SignIn objects and M4-F's fixtures. The screens are
// Wasim's picks from mockup set 2: the Admin's step is a "your step" card on the tool's own page (a sign-in, or a write-only key in the
// same layout), and the page's states say one thing at a time with the status by the name. Every state is checked with axe in light
// and dark, scrolls no sideways, and is saved as a named screenshot in the run's artifact. Each test prepares its own `mcp:<unique>`
// connection through the API (as the Inhouse team) and removes it. A state the hub reaches only after a server's own change (a key it
// revoked, a login it ended, a tool it changed) is set at the browser, on the real connection's answers, because the fixtures that
// revoke a key or a login are shared by every other spec.
// It would fail if:
//  - an Admin can't complete a prepared sign-in (the card names the host, the button goes to the address the API gave, the return lands
//    on the tool's own page saying the team reviews the tools next) or a prepared key (write-only, a refusal is one sentence of ours and
//    clears the field, the key goes only to the credential route), or the Tools list doesn't say "Waiting for you";
//  - "Needs a new key", "Sign in again" or "Tools changed" shows no notice, the wrong words or no way on (the Admin's button, "Ask an
//    admin" for a Member, "Review the change" for the Inhouse team), or the page says something while all is well;
//  - a Member, or an Admin it wasn't prepared for, gets a credential step, or a Member's page reads the connection;
//  - the Inhouse team isn't sent to its own ladder (finish, review, sign in again, review the change), or "Open" after Connected
//    doesn't open the tool's page;
//  - the sign-in's return for a connection lands anywhere but the tool's own page, or a sign-in that granted less doesn't say to sign in
//    again;
//  - the key is anywhere on a page, in storage or in any request but the one credential call;
//  - any state fails axe (WCAG 2.1 A and AA) in light or dark, or scrolls sideways.
import AxeBuilder from '@axe-core/playwright'
import type { APIRequestContext, Page } from '@playwright/test'
import { CONNECT_REASON_TEXT } from '../../shared/connect-reasons.ts'
import { HOSTS } from '../../test/upstreams/mcp/wire.ts'
import { actor, call } from '../api/kit.ts'
import { hook } from '../api/fakes-kit.ts'
import { open, originFor, signInAs } from '../support/clients/real.js'
import type { Who } from '../support/clients/real.js'
import { expect, test } from '../support/test-build/index.js'

const main = (page: Page) => page.getByRole('main')
const MODERN = `https://${HOSTS.modern}`
const SIGNIN = `${MODERN}/as/reg-only/mcp`
const HELPDESK = `https://${HOSTS.helpdesk}/mcp`
/** The fixtures' invented key, written out here (test/upstreams/mcp/helpdesk.ts): the spec doesn't import the code it checks. */
const HELPDESK_KEY = 'test-only-helpdesk-key-8a2c'
/** A fixture-only canary: no server holds it. */
const WRONG = `CANARY-wrong-key-${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`
const NO_ADDRESSES = { metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null }
const unique = () => `E2e ${crypto.randomUUID().replaceAll('-', '').slice(0, 10)}`
const slugOf = (name: string) => name.toLowerCase().replaceAll(/[^a-z0-9]/g, '')

/** axe on the page as it is, then in dark; a named screenshot of each for the run's artifacts. (As connect-ui.spec.ts.) */
async function checkBothThemes(page: Page, name: string) {
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme })
    if (scheme === 'dark') await expect(page.locator('html')).toHaveClass(/\bdark\b/)
    else await expect(page.locator('html')).not.toHaveClass(/\bdark\b/)
    // Radix and the toasts animate in; axe reads colours mid-animation as low contrast (as a11y.spec.ts waits).
    await page.waitForFunction(() => document.getAnimations().every(a => a.playState !== 'running' || !(a.timeline instanceof DocumentTimeline) || a.effect?.getTiming().iterations === Infinity))
    const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
    expect(violations.map(v => `${v.id}: ${v.nodes.map(n => n.target.join(' ')).join(', ')}`), `${name} ${scheme}`).toEqual([])
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), `${name} ${scheme} scrolls sideways`).toBe(true)
    await page.screenshot({ path: test.info().outputPath(`${name}-${scheme}.png`), fullPage: true })
  }
  await page.emulateMedia({ colorScheme: 'light' })
}

async function signedIn(page: Page, context: Parameters<typeof signInAs>[0], who: Who, hash: string) {
  // A real load as the new person: a hash-only change would keep the app of the one before (it reads who is signed in once).
  await page.goto('about:blank')
  await signInAs(context, who)
  await open(page, who, hash)
}

const inhouse = actor('inhouse')
/** The connections each test made, removed after it. */
const made: string[] = []
test.afterEach(async ({ request }) => {
  for (const id of made.splice(0)) {
    const r = await call(request, inhouse, 'DELETE', `/api/tools/connections/${id}`)
    expect([200, 404], r.text).toContain(r.status)
  }
})

interface Prepared { id: string; slug: string; name: string; /** The host of the page an Admin signs in at, from the connection's own addresses. */ loginHost: string }

/** The Inhouse team detects and prepares a sign-in connection, with or without the Admin's right. */
async function prepareSignIn(request: APIRequestContext, adminMaySignIn: boolean): Promise<Prepared> {
  const d = await call(request, inhouse, 'POST', '/api/tools/connections/detect', { json: { url: SIGNIN } })
  expect(d.status, d.text).toBe(200)
  const name = unique()
  const slug = slugOf(name)
  const r = await call(request, inhouse, 'POST', '/api/tools/connections', { json: {
    slug, name, about: 'Notes and tickets', adminMaySignIn, binding: { transport: 'https', path: 'signin', destinations: d.json.destinations, settings: {} },
  } })
  expect(r.status, r.text).toBe(201)
  made.push(`mcp:${slug}`)
  const dest = (r.json as { destinations: { authorize: string | null; issuer: string | null } }).destinations
  return { id: `mcp:${slug}`, slug, name, loginHost: new URL((dest.authorize ?? dest.issuer)!).host }
}
async function prepareKey(request: APIRequestContext, adminMaySignIn: boolean): Promise<Prepared> {
  const name = unique()
  const slug = slugOf(name)
  const r = await call(request, inhouse, 'POST', '/api/tools/connections', { json: {
    slug, name, about: 'Tickets and customers', adminMaySignIn,
    binding: { transport: 'https', path: 'key', destinations: { mcp: HELPDESK, ...NO_ADDRESSES }, key: { header: 'X-Api-Key', prefix: '' }, settings: {} },
  } })
  expect(r.status, r.text).toBe(201)
  made.push(`mcp:${slug}`)
  return { id: `mcp:${slug}`, slug, name, loginHost: HOSTS.login }
}
const detailOf = async (request: APIRequestContext, id: string) => {
  const r = await call(request, inhouse, 'GET', `/api/tools/connections/${id}`)
  expect(r.status, r.text).toBe(200)
  return r.json as { state: string; adminMaySignIn: boolean }
}

/** The stub login page carries a Content-Security-Policy as a real one does, so the CSP guard (e2e/csp.ts) sees a guarded page. */
async function stubLogin(page: Page, host: string) {
  await page.route(`https://${host}/**`, route => route.fulfill({
    contentType: 'text/html', headers: { 'content-security-policy': "default-src 'none'" }, body: '<!doctype html><title>Login</title><p>fixture login</p>',
  }))
}

/** What route C says of one connection, changed at the browser: a state the hub reaches only after the server's own change. */
async function asState(page: Page, id: string, patch: { state?: string; changed?: number }) {
  await page.route('**/api/tools', async route => {
    if (route.request().method() !== 'GET') { await route.fallback(); return }
    const answer = await route.fetch()
    const body = await answer.json() as { details: Record<string, { connection?: Record<string, unknown> }> }
    body.details[id]!.connection = { ...body.details[id]!.connection, ...patch }
    await route.fulfill({ response: answer, json: body })
  })
}
/** The connection's own read (route 162), with its state changed. */
async function readAs(page: Page, state: string) {
  await page.route(/\/api\/tools\/connections\/mcp%3A[a-z0-9]+$/, async route => {
    if (route.request().method() !== 'GET') { await route.fallback(); return }
    const answer = await route.fetch()
    await route.fulfill({ response: answer, json: { ...(await answer.json()), state } })
  })
}
const hex = (n: number) => n.toString(16).padStart(64, '0')
const tool = (name: string, o: Record<string, unknown> = {}) => ({
  name, hubName: `e2e_${name}`, title: null, description: `Does ${name}.`, inputSchema: {}, defHash: hex(name.length), mode: 'read', confirmedHash: hex(name.length), hidden: null, readOnlyHint: true, ...o,
})
/** The stored tool list (route 168), set at the browser: a connection that lost its login can't be listed on the test build. */
async function toolsAre(page: Page, tools: Record<string, unknown>[]) {
  const now = Date.now()
  await page.route(/\/api\/tools\/connections\/mcp%3A[a-z0-9]+\/tools$/, async route => {
    if (route.request().method() !== 'GET') { await route.fallback(); return }
    await route.fulfill({ json: { generation: 1, rev: 1, list: { fetchedAt: { iso: new Date(now).toISOString(), ms: now }, ttlMs: 60_000, complete: true }, tools } })
  })
}
const TICKETS = [tool('list_tickets', { title: 'Read tickets' }), tool('send_reply', { mode: 'write', readOnlyHint: false, title: 'Reply to a ticket' })]
const status = (page: Page) => page.locator('[data-tool-status]')

test.describe('the Admin\'s step: a sign-in', () => {
  test('from the list to the login page and back: the card names the host, the return lands on the tool\'s page, and the team reviews its tools next', async ({ page, context, request }) => {
    const { id, name, loginHost } = await prepareSignIn(request, true)
    await stubLogin(page, loginHost)
    await signedIn(page, context, 'admin', '#/tools')

    // The Tools list: under Being connected, tagged for the Admin.
    const row = page.locator(`[data-mcp-row="${id}"]`)
    await expect(row).toContainText(name)
    await expect(row).toContainText('Waiting for you')
    await expect(main(page).getByRole('heading', { level: 2, name: /^Being connected/ })).toBeVisible()
    await checkBothThemes(page, 'tools-list-waiting-for-you')

    // The tool's page: the status by the name and the card with the host first.
    await row.click()
    await expect(main(page).getByRole('heading', { level: 1, name })).toBeVisible()
    expect(new URL(page.url()).hash).toBe(`#/tools/${id}`)
    await expect(status(page)).toHaveText('Waiting for you')
    const card = page.locator('[data-your-step="signin"]')
    await expect(card.getByRole('heading', { level: 2, name: 'Sign in to finish connecting' })).toBeVisible()
    await expect(card).toContainText(loginHost)
    await expect(card).toContainText('Your Inhouse team set this up')
    await expect(card.getByRole('button', { name: `Sign in at ${loginHost}` })).toBeEnabled()
    await checkBothThemes(page, 'tool-page-signin-step')

    // Sign in: the browser goes to the address the API gave (the login page is a stub), and nothing is read yet.
    await card.getByRole('button', { name: `Sign in at ${loginHost}` }).click()
    await page.waitForURL(u => u.host === loginHost)
    expect(await detailOf(request, id)).toMatchObject({ state: 'waiting_signin' })
    const authorize = page.url()
    const approved = await hook(request, { op: 'authorize', url: authorize })
    expect(approved.status, approved.text).toBe(200)
    expect(approved.json.status).toBeGreaterThanOrEqual(300)
    expect(approved.json.status).toBeLessThan(400)
    const back = new URL(approved.json.location as string)

    // The return, replayed on the brand's own host as the Admin: the callback answers a redirect to `/tools/mcp?connected=1`, and the
    // page finds the connection's own page from what it left in the session.
    await page.goto(`${originFor('admin')}${back.pathname}${back.search}`)
    await expect(main(page).getByRole('heading', { level: 1, name })).toBeVisible()
    expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe('/')
    expect(new URL(page.url()).hash).toBe(`#/tools/${id}`)
    await expect(page.getByText('Signed in.', { exact: true })).toHaveCount(1)
    await expect(status(page)).toHaveText('Being connected')
    await expect(page.locator('[data-your-step]'), 'the step is done').toHaveCount(0)
    await expect(page.locator('[data-tool-setup]')).toContainText('Your Inhouse team reviews its tools next')
    await expect(page.locator('[data-tool-setup]')).toContainText('reads nothing until the team has checked')
    expect(await detailOf(request, id)).toMatchObject({ state: 'needs_review' })
    await checkBothThemes(page, 'tool-page-signed-in-admin')
  })

  test('a sign-in that granted less than was asked comes back to the tool\'s page and says to sign in again', async ({ page, context, request }) => {
    const { id, name, loginHost } = await prepareSignIn(request, true)
    await stubLogin(page, loginHost)
    await asState(page, id, { state: 'sign_in_again' })
    await toolsAre(page, TICKETS)
    await signedIn(page, context, 'admin', `#/tools/${id}`)
    await page.locator('[data-your-step="signin"]').getByRole('button', { name: 'Sign in again' }).click()
    await page.waitForURL(u => u.host === loginHost)
    // The callback's error return (the grant covered less than was asked): the id left for it is still in the session.
    await page.goto(`${originFor('admin')}/tools/mcp?connect_error=scope_mismatch`)
    await expect(main(page).getByRole('heading', { level: 1, name })).toBeVisible()
    expect(new URL(page.url()).hash).toBe(`#/tools/${id}`)
    await expect(page.locator('[data-toast]').filter({ hasText: "The sign-in didn't give the tool all that it needs. Sign in again." })).toHaveCount(1)
    await expect(status(page)).toHaveText('Sign in again')
    await expect(page.locator('[data-your-step="signin"]').getByRole('button', { name: 'Sign in again' })).toBeVisible()
  })
})

test.describe('the Admin\'s step: a key', () => {
  test('write-only and checked first: a wrong key is one sentence of ours and clears the field, the right one is saved, and the key is nowhere', async ({ page, context, request }) => {
    const { id, name } = await prepareKey(request, true)
    const sent: { url: string; method: string; body: string | null }[] = []
    page.on('request', r => sent.push({ url: r.url(), method: r.method(), body: r.postData() }))
    await signedIn(page, context, 'admin', `#/tools/${id}`)
    await expect(main(page).getByRole('heading', { level: 1, name })).toBeVisible()
    await expect(status(page)).toHaveText('Waiting for you')
    const card = page.locator('[data-your-step="key"]')
    await expect(card.getByRole('heading', { level: 2, name: `Add ${name}'s API key` })).toBeVisible()
    const key = page.getByLabel('API key', { exact: true })
    await expect(key).toHaveAttribute('type', 'password')
    await expect(page.getByRole('button', { name: /show|reveal|view the key/i })).toHaveCount(0)
    await expect(card).toContainText(HOSTS.helpdesk)
    await expect(card).toContainText('no one can view it after that')
    await checkBothThemes(page, 'tool-page-key-step')

    // A wrong key: nothing is saved, the field is cleared and one plain line says why.
    await key.fill(WRONG)
    await page.getByRole('button', { name: 'Check and save key' }).click()
    const problem = page.locator('[data-your-step-problem]')
    await expect(problem).toContainText(CONNECT_REASON_TEXT.credential_rejected)
    await expect(key).toHaveValue('')
    expect(await detailOf(request, id)).toMatchObject({ state: 'waiting_key' })
    expect(await page.content()).not.toContain(WRONG)
    await checkBothThemes(page, 'tool-page-key-refused')

    // The right one: the card gives way to what happens next.
    await key.fill(HELPDESK_KEY)
    await page.getByRole('button', { name: 'Check and save key' }).click()
    await expect(status(page)).toHaveText('Being connected')
    await expect(page.getByText('Key saved. Your Inhouse team reviews the tools next.', { exact: true })).toHaveCount(1)
    await expect(page.locator('[data-your-step]')).toHaveCount(0)
    await expect(page.locator('[data-tool-setup]')).toContainText('Your Inhouse team reviews its tools next')
    expect(await detailOf(request, id)).toMatchObject({ state: 'needs_review' })
    const credential = `PUT /api/tools/connections/${encodeURIComponent(id)}/credential`
    const carrying = (secret: string) => sent.filter(s => s.url.includes(secret) || (s.body ?? '').includes(secret)).map(s => `${s.method} ${new URL(s.url).pathname}`)
    expect(carrying(HELPDESK_KEY), 'the key left in the credential call alone').toEqual([credential])
    expect(carrying(WRONG), 'the refused key too').toEqual([credential])
    for (const secret of [HELPDESK_KEY, WRONG]) {
      expect(await page.content()).not.toContain(secret)
      expect(await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]))).not.toContain(secret)
    }
    await checkBothThemes(page, 'tool-page-key-saved')
  })
})

test.describe('a tool that lost its login, its key or a tool', () => {
  test('"Needs a new key": the Admin gets the card and the key goes in; a Member is told to ask an admin and gets no button', async ({ page, context, request }) => {
    const { id, name } = await prepareKey(request, true)
    await asState(page, id, { state: 'needs_key' })
    await toolsAre(page, TICKETS)
    await signedIn(page, context, 'admin', `#/tools/${id}`)
    await expect(status(page)).toHaveText('Needs a new key')
    const card = page.locator('[data-your-step="key"]')
    await expect(card.getByRole('heading', { level: 2, name: `${name} stopped accepting the saved key` })).toBeVisible()
    await expect(card).toContainText("can't read")
    await expect(page.locator('[data-ability]')).toHaveCount(2)
    await expect(page.locator('[data-ability]').first()).toContainText('Waiting for a new key')
    await checkBothThemes(page, 'tool-page-needs-key-admin')
    await card.getByRole('button', { name: 'Add a new key' }).click()
    await expect(page.getByLabel('API key', { exact: true })).toHaveAttribute('type', 'password')
    await checkBothThemes(page, 'tool-page-needs-key-field')
    // The hub's own state is waiting for a key (the stub only says what a revoked one would), so the real key is taken.
    await page.unroute('**/api/tools')
    await page.getByLabel('API key', { exact: true }).fill(HELPDESK_KEY)
    await page.getByRole('button', { name: 'Check and save key' }).click()
    await expect(status(page)).toHaveText('Being connected')
    expect(await detailOf(request, id)).toMatchObject({ state: 'needs_review' })

    // A Member sees the same words and who to ask, and reads nothing of the connection.
    const asked: string[] = []
    page.on('request', r => { if (new URL(r.url()).pathname.includes('/api/tools/connections')) asked.push(r.url()) })
    await asState(page, id, { state: 'needs_key' })
    await signedIn(page, context, 'dana', `#/tools/${id}`)
    await expect(main(page).getByRole('heading', { level: 1, name })).toBeVisible()
    await expect(status(page)).toHaveText('Needs a new key')
    const notice = page.locator('[data-tool-notice]')
    await expect(notice).toContainText(`${name} stopped accepting the saved key`)
    await expect(notice).toContainText('Ask an admin.')
    await expect(notice.getByRole('button')).toHaveCount(0)
    await expect(page.locator('[data-your-step]')).toHaveCount(0)
    await expect(main(page).getByRole('textbox')).toHaveCount(0)
    expect(asked, 'a Member reads nothing of the connection').toEqual([])
    await checkBothThemes(page, 'tool-page-needs-key-member')
  })

  test('"Sign in again": the Admin gets the card with the host named, a Member is told to ask an admin', async ({ page, context, request }) => {
    const { id, name, loginHost } = await prepareSignIn(request, true)
    await stubLogin(page, loginHost)
    await asState(page, id, { state: 'sign_in_again' })
    await toolsAre(page, TICKETS)
    await signedIn(page, context, 'admin', `#/tools/${id}`)
    await expect(status(page)).toHaveText('Sign in again')
    const card = page.locator('[data-your-step="signin"]')
    await expect(card.getByRole('heading', { level: 2, name: `${name}'s sign-in ended` })).toBeVisible()
    await expect(card).toContainText(loginHost)
    await expect(card).toContainText("can't read")
    await expect(page.locator('[data-ability]').first()).toContainText('Waiting for a sign-in')
    await checkBothThemes(page, 'tool-page-sign-in-again-admin')
    await card.getByRole('button', { name: 'Sign in again' }).click()
    await page.waitForURL(u => u.host === loginHost)

    await signedIn(page, context, 'dana', `#/tools/${id}`)
    await expect(status(page)).toHaveText('Sign in again')
    await expect(page.locator('[data-tool-notice]')).toContainText(`${name}'s sign-in ended`)
    await expect(page.locator('[data-tool-notice]')).toContainText('Ask an admin.')
    await expect(page.locator('[data-your-step]')).toHaveCount(0)
    await checkBothThemes(page, 'tool-page-sign-in-again-member')
  })

  test('"Tools changed": the tool stays connected and only the changed one is hidden; the Admin and the Member are told who checks it, the team gets "Review the change"', async ({ page, context, request }) => {
    const { id, name } = await prepareKey(request, true)
    await asState(page, id, { state: 'live', changed: 1 })
    await readAs(page, 'live')
    await toolsAre(page, [...TICKETS, tool('close_ticket', { hidden: 'changed', title: 'Close a ticket', defHash: hex(99) })])
    await signedIn(page, context, 'admin', `#/tools/${id}`)
    await expect(main(page).getByRole('heading', { level: 1, name })).toBeVisible()
    await expect(status(page)).toHaveText('Connected')
    const notice = page.locator('[data-tool-notice]')
    await expect(notice.getByRole('heading', { level: 2, name: "One tool changed, so it's hidden" })).toBeVisible()
    await expect(notice).toContainText("Your agent won't use it until your Inhouse team checks the change")
    await expect(notice).toContainText('Everything else works as before')
    await expect(notice).toContainText('Ask your Inhouse team to review it.')
    await expect(notice.getByRole('button')).toHaveCount(0)
    const rows = page.locator('[data-ability]')
    await expect(rows).toHaveCount(3)
    await expect(page.locator('[data-ability="close_ticket"]')).toContainText('Hidden')
    await expect(page.locator('[data-ability="list_tickets"]')).toContainText('On')
    await expect(page.locator('[data-ability="send_reply"]')).toContainText('Asks first')
    await checkBothThemes(page, 'tool-page-tools-changed-admin')

    await signedIn(page, context, 'dana', `#/tools/${id}`)
    await expect(status(page)).toHaveText('Connected')
    await expect(notice.getByRole('heading', { level: 2, name: "One tool changed, so it's hidden" })).toBeVisible()
    await expect(page.locator('[data-ability]')).toHaveCount(0)
    await checkBothThemes(page, 'tool-page-tools-changed-member')

    // The team's button opens its own ladder at the review, with the changed tool in it.
    await signedIn(page, context, 'inhouse', `#/tools/${id}`)
    await expect(notice.getByRole('button', { name: 'Review the change' })).toBeVisible()
    await checkBothThemes(page, 'tool-page-tools-changed-team')
    await notice.getByRole('button', { name: 'Review the change' }).click()
    await expect(main(page).getByRole('heading', { level: 1, name: `Connect ${name}` })).toBeVisible()
    expect(new URL(page.url()).hash).toBe(`#/tools/connect/${slugOf(name)}`)
    await expect(page.locator('[data-step="review"]')).toHaveAttribute('data-state', 'now')
    await expect(page.locator('[data-step="review"]')).toContainText('close_ticket')
  })

  test('a tool that works and has nothing changed says nothing', async ({ page, context, request }) => {
    const { id, name } = await prepareKey(request, false)
    await asState(page, id, { state: 'live' })
    await toolsAre(page, TICKETS)
    await signedIn(page, context, 'dana', `#/tools/${id}`)
    await expect(main(page).getByRole('heading', { level: 1, name })).toBeVisible()
    await expect(status(page)).toHaveText('Connected')
    await expect(page.locator('[data-tool-notice], [data-tool-setup], [data-your-step]')).toHaveCount(0)
    await expect(main(page).getByRole('button', { name: `Ask about ${name}` })).toBeVisible()
    await checkBothThemes(page, 'tool-page-connected-member')
  })
})

test.describe('who sees what', () => {
  test('a Member sees a tool being connected as that, with no step, and no read of the connection', async ({ page, context, request }) => {
    const { id, name } = await prepareSignIn(request, true)
    const asked: string[] = []
    page.on('request', r => { if (new URL(r.url()).pathname.includes('/api/tools/connections')) asked.push(r.url()) })
    await signedIn(page, context, 'dana', '#/tools')
    const row = page.locator(`[data-mcp-row="${id}"]`)
    await expect(row).toContainText('Being connected')
    await expect(row).not.toContainText('Waiting for you')
    await row.click()
    await expect(main(page).getByRole('heading', { level: 1, name })).toBeVisible()
    await expect(status(page)).toHaveText('Being connected')
    await expect(page.locator('[data-tool-setup]')).toContainText('Your Inhouse team is setting this up')
    await expect(page.locator('[data-your-step]')).toHaveCount(0)
    await expect(main(page).getByRole('textbox')).toHaveCount(0)
    await expect(main(page).getByRole('button', { name: /sign in|key|continue|review/i })).toHaveCount(0)
    expect(asked).toEqual([])
    await checkBothThemes(page, 'tool-page-waiting-member')
  })

  test('an Admin it was not prepared for gets no step either', async ({ page, context, request }) => {
    const { id, name } = await prepareSignIn(request, false)
    await signedIn(page, context, 'admin', `#/tools/${id}`)
    await expect(main(page).getByRole('heading', { level: 1, name })).toBeVisible()
    await expect(status(page)).toHaveText('Being connected')
    await expect(page.locator('[data-your-step]')).toHaveCount(0)
    await expect(page.locator('[data-tool-setup]')).toContainText('Your Inhouse team is setting this up')
    await checkBothThemes(page, 'tool-page-waiting-admin-not-asked')
  })

  test('the Inhouse team finishes a prepared tool on its own ladder and, once it is connected, opens its page from there', async ({ page, context, request }) => {
    const { id, name, slug } = await prepareKey(request, false)
    await signedIn(page, context, 'inhouse', `#/tools/${id}`)
    await expect(main(page).getByRole('heading', { level: 1, name })).toBeVisible()
    await expect(page.locator('[data-tool-setup]')).toContainText(`Finish connecting ${name}`)
    await expect(page.locator('[data-your-step]')).toHaveCount(0)
    await checkBothThemes(page, 'tool-page-waiting-team')
    await page.getByRole('button', { name: 'Continue connecting' }).click()
    await expect(main(page).getByRole('heading', { level: 1, name: `Connect ${name}` })).toBeVisible()
    expect(new URL(page.url()).hash).toBe(`#/tools/connect/${slug}`)

    // The key is given (here through the API: the ladder's key step is U1's), and the page offers the review.
    const given = await call(request, inhouse, 'PUT', `/api/tools/connections/${id}/credential`, { json: { kind: 'key', key: HELPDESK_KEY } })
    expect(given.status, given.text).toBe(204)
    await open(page, 'inhouse', `#/tools/${id}`)
    await page.reload()
    await expect(status(page)).toHaveText('Needs review')
    await expect(page.locator('[data-tool-setup]')).toContainText('Review the tools to finish')
    await checkBothThemes(page, 'tool-page-needs-review-team')
    await page.getByRole('button', { name: 'Review the tools' }).click()
    await expect(page.locator('[data-step="review"]')).toHaveAttribute('data-state', 'now')
    await page.getByRole('button', { name: 'Confirm and connect' }).click()
    await expect(page.locator('[data-step="connected"]')).toHaveAttribute('data-state', 'now')
    await page.getByRole('button', { name: `Open ${name}` }).click()
    expect(new URL(page.url()).hash).toBe(`#/tools/${id}`)
    await expect(status(page)).toHaveText('Connected')
    await expect(page.locator('[data-tool-notice], [data-tool-setup], [data-your-step]')).toHaveCount(0)
    await expect(page.locator('[data-ability]').first()).toBeVisible()
    await expect(main(page).getByRole('button', { name: 'Pause access' })).toBeVisible()
    await expect(main(page).getByRole('button', { name: 'Disconnect' })).toBeVisible()
    await checkBothThemes(page, 'tool-page-connected-team')

    // The list files it under Connected.
    await main(page).getByRole('button', { name: 'Tools' }).first().click()
    await expect(page.locator(`[data-mcp-row="${id}"]`)).toContainText('Connected')
    await checkBothThemes(page, 'tools-list-connected-team')
  })
})

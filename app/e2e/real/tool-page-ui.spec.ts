// Stage 1 M4-U2a on the test build (CI's `test-build`, no container): what an Admin and a Member see of a tool
// connected by address, on desktop and phone, through the real Worker, its access matrix, the test hub's SignIn objects and M4-F's
// fixtures. An Admin gets the notices with their buttons, each opening the connect dialog. The
// page's states say one thing at a time with the status by the name. Every state is checked with axe in light and dark, scrolls no
// sideways, and is saved as a named screenshot in the run's artifact. Each test prepares its own `mcp:<unique>` connection through the
// API (as an Admin) and removes it. A state the hub reaches only after a server's own change (a key it revoked, a login it
// ended, a tool it changed) is set at the browser, on the real connection's answers, because the fixtures that revoke a key or a
// login are shared by every other spec.
// It would fail if:
//  - "Needs a new key", "Sign in again" or "Tools changed" shows no notice, the wrong words or no way on (the connect dialog's button for
//    an Admin, "Ask an admin" for a Member), or the page says something while all is well;
//  - a Member gets a credential step, a button or a level's menu, or a Member's page reads the connection (route 162; only its
//    tools, route 168, for the Permissions tab);
//  - an Admin isn't sent to the connect dialog (finish, review, sign in again, a new key, review the change, a Permissions row's
//    Review on a tool nobody has reviewed), or can't remove a connect
//    left unfinished from the Tools list (route 171), or
//    "Open" after Connected doesn't open the tool's page;
//  - a sign-in that granted less doesn't come back to the tool's own page saying to sign in again;
//  - any state fails axe (WCAG 2.1 A and AA) in light or dark, or scrolls sideways.
import AxeBuilder from '@axe-core/playwright'
import type { APIRequestContext, Page } from '@playwright/test'
import { HOSTS } from '../../test/upstreams/mcp/wire.ts'
import { actor, call } from '../api/kit.ts'
import { open, originFor, signInAs } from '../support/clients/real.js'
import type { Who } from '../support/clients/real.js'
import { expect, test } from '../support/test-build/index.js'

const main = (page: Page) => page.getByRole('main')
const MODERN = `https://${HOSTS.modern}`
const SIGNIN = `${MODERN}/as/reg-only/mcp`
const HELPDESK = `https://${HOSTS.helpdesk}/mcp`
/** The fixtures' invented key, written out here (test/upstreams/mcp/helpdesk.ts): the spec doesn't import the code it checks. */
const HELPDESK_KEY = 'test-only-helpdesk-key-8a2c'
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

const admin = actor('admin')
/** The connections each test made, removed after it. */
const made: string[] = []
test.afterEach(async ({ request, context }) => {
  // Each removal below tells the open page its tools changed (S2b's live notice), and the page reads `GET /api/tools`
  // again through this test's route handlers. Unrouted first, so a read still out when the context closes is dropped
  // instead of failing a handler on a disposed response.
  for (const p of context.pages()) await p.unrouteAll({ behavior: 'ignoreErrors' })
  for (const id of made.splice(0)) {
    const r = await call(request, admin, 'DELETE', `/api/tools/connections/${id}`)
    expect([200, 404], r.text).toContain(r.status)
  }
})

interface Prepared { id: string; slug: string; name: string; /** The host of the login page, from the connection's own addresses. */ loginHost: string }

/** An Admin detects and prepares a sign-in connection. */
async function prepareSignIn(request: APIRequestContext): Promise<Prepared> {
  const d = await call(request, admin, 'POST', '/api/tools/connections/detect', { json: { url: SIGNIN } })
  expect(d.status, d.text).toBe(200)
  const name = unique()
  const slug = slugOf(name)
  const r = await call(request, admin, 'POST', '/api/tools/connections', { json: {
    slug, name, about: 'Notes and tickets', binding: { transport: 'https', path: 'signin', destinations: d.json.destinations, settings: {} },
  } })
  expect(r.status, r.text).toBe(201)
  made.push(`mcp:${slug}`)
  const dest = (r.json as { destinations: { authorize: string | null; issuer: string | null } }).destinations
  return { id: `mcp:${slug}`, slug, name, loginHost: new URL((dest.authorize ?? dest.issuer)!).host }
}
async function prepareKey(request: APIRequestContext): Promise<Prepared> {
  const name = unique()
  const slug = slugOf(name)
  const r = await call(request, admin, 'POST', '/api/tools/connections', { json: {
    slug, name, about: 'Tickets and customers',
    binding: { transport: 'https', path: 'key', destinations: { mcp: HELPDESK, ...NO_ADDRESSES }, key: { header: 'X-Api-Key', prefix: '' }, settings: {} },
  } })
  expect(r.status, r.text).toBe(201)
  made.push(`mcp:${slug}`)
  return { id: `mcp:${slug}`, slug, name, loginHost: HOSTS.login }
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
  name, hubName: `e2e_${name}`, title: null, description: `Does ${name}.`, inputSchema: {}, defHash: hex(name.length), mode: 'read', confirmedHash: hex(name.length), hidden: null, readOnlyHint: true, class: 'read', start: 'read', ...o,
})
/** The stored tool list (route 168), set at the browser: a connection that lost its login can't be listed on the test build. */
async function toolsAre(page: Page, tools: Record<string, unknown>[]) {
  const now = Date.now()
  await page.route(/\/api\/tools\/connections\/mcp%3A[a-z0-9]+\/tools(\?.*)?$/, async route => {
    if (route.request().method() !== 'GET') { await route.fallback(); return }
    await route.fulfill({ json: { generation: 1, rev: 1, list: { fetchedAt: { iso: new Date(now).toISOString(), ms: now }, ttlMs: 60_000, complete: true }, manifest: false, tools } })
  })
}
const TICKETS = [tool('list_tickets', { title: 'Read tickets' }), tool('send_reply', { mode: 'write', readOnlyHint: false, class: 'write', start: 'off', title: 'Reply to a ticket' })]
const status = (page: Page) => page.locator('[data-tool-status]')
/** The tool page's Permissions tab: the tools, each at its level. */
const permissionsTab = (page: Page) => main(page).getByRole('tab', { name: 'Permissions' }).click()
/** Requests that read connection `id` itself (route 162), or anything else but its own tools (route 168, exactly). */
const notTools = (asked: string[], id: string) => asked.filter(u => new URL(u).pathname !== `/api/tools/connections/${encodeURIComponent(id)}/tools`)

test.describe('a tool that lost its login, its key or a tool', () => {
  test('"Needs a new key": an Admin gets the team\'s button to the connect dialog; a Member is told to ask an admin and gets no button', async ({ page, context, request }) => {
    const { id, name, slug } = await prepareKey(request)
    await asState(page, id, { state: 'needs_key' })
    await toolsAre(page, TICKETS)
    await signedIn(page, context, 'admin', `#/tools/${id}`)
    await expect(status(page)).toHaveText('Needs a new key')
    const notice = page.locator('[data-tool-notice]')
    await expect(notice.getByRole('heading', { level: 2, name: `${name} stopped accepting the saved key` })).toBeVisible()
    await expect(notice).toContainText("can't read")
    await permissionsTab(page)
    await expect(page.locator('[data-permission]')).toHaveCount(2)
    await expect(page.locator('[data-permission]').first()).toContainText('Waiting for a new key')
    // Held, not blocked: nothing can be set until the key is back.
    await expect(main(page).locator('[aria-haspopup="menu"]')).toHaveCount(0)
    await checkBothThemes(page, 'tool-page-needs-key-admin')
    await notice.getByRole('button', { name: 'Add a new key' }).click()
    await expect(page.getByRole('dialog', { name: `Connect ${name}` })).toBeVisible()
    expect(new URL(page.url()).hash).toBe(`#/tools/connect/${slug}`)

    // A Member sees the same words and who to ask, and reads nothing of the connection but its tools.
    const asked: string[] = []
    page.on('request', r => { if (new URL(r.url()).pathname.includes('/api/tools/connections')) asked.push(r.url()) })
    await signedIn(page, context, 'dana', `#/tools/${id}`)
    await expect(main(page).getByRole('heading', { level: 1, name })).toBeVisible()
    await expect(status(page)).toHaveText('Needs a new key')
    await expect(notice).toContainText(`${name} stopped accepting the saved key`)
    await expect(notice).toContainText('Ask an admin.')
    await expect(notice.getByRole('button')).toHaveCount(0)
    await expect(main(page).getByRole('textbox')).toHaveCount(0)
    expect(notTools(asked, id), 'a Member reads nothing of the connection but its tools').toEqual([])
    await checkBothThemes(page, 'tool-page-needs-key-member')
  })

  test('"Sign in again": an Admin signs in from the team\'s connect dialog, and a refused sign-in comes back to the dialog\'s sign-in view saying why; a Member is told to ask an admin', async ({ page, context, request }) => {
    const { id, name, slug, loginHost } = await prepareSignIn(request)
    await stubLogin(page, loginHost)
    await asState(page, id, { state: 'sign_in_again' })
    await toolsAre(page, TICKETS)
    await signedIn(page, context, 'admin', `#/tools/${id}`)
    await expect(status(page)).toHaveText('Sign in again')
    const notice = page.locator('[data-tool-notice]')
    await expect(notice.getByRole('heading', { level: 2, name: `${name}'s sign-in ended` })).toBeVisible()
    await expect(notice).toContainText("can't read")
    await permissionsTab(page)
    await expect(page.locator('[data-permission]').first()).toContainText('Waiting for a sign-in')
    await checkBothThemes(page, 'tool-page-sign-in-again-admin')
    await notice.getByRole('button', { name: 'Sign in again' }).click()
    expect(new URL(page.url()).hash).toBe(`#/tools/connect/${slug}`)
    await expect(page.locator('[data-step="signin"] [data-signin-host]')).toContainText(`You sign in at ${loginHost}.`)
    await page.locator('[data-step="signin"]').getByRole('button', { name: `Continue to ${name}` }).click()
    await page.waitForURL(u => u.host === loginHost)
    // The callback's error return (the grant didn't match a pinned review): the id left for it is still in the session, and
    // the connect dialog says why on its sign-in view, where signing in again is one click.
    await page.goto(`${originFor('admin')}/tools/mcp?connect_error=scope_mismatch`)
    await expect.poll(() => new URL(page.url()).hash).toBe(`#/tools/connect/${slug}`)
    const signinStep = page.locator('[data-step="signin"]')
    await expect(signinStep).toContainText(`${name} didn't connect`)
    await expect(signinStep).toContainText(`${name} gave Inhouse different permissions than the ones it needs.`)
    await expect(signinStep.getByRole('button', { name: `Continue to ${name}` })).toBeVisible()
    await expect(page.locator('[data-toast]')).toHaveCount(0)

    await signedIn(page, context, 'dana', `#/tools/${id}`)
    await expect(status(page)).toHaveText('Sign in again')
    await expect(notice).toContainText(`${name}'s sign-in ended`)
    await expect(notice).toContainText('Ask an admin.')
    await expect(notice.getByRole('button')).toHaveCount(0)
    await checkBothThemes(page, 'tool-page-sign-in-again-member')
  })

  test('"Tools changed": the tool stays connected and only the changed one is hidden; a Member is told who checks it, the team and an Admin get "Review the change"', async ({ page, context, request }) => {
    const { id, name } = await prepareKey(request)
    await asState(page, id, { state: 'live', changed: 1 })
    await readAs(page, 'live')
    await toolsAre(page, [...TICKETS, tool('close_ticket', { hidden: 'changed', title: 'Close a ticket', defHash: hex(99) })])
    await signedIn(page, context, 'dana', `#/tools/${id}`)
    await expect(main(page).getByRole('heading', { level: 1, name })).toBeVisible()
    await expect(status(page)).toHaveText('Connected')
    const notice = page.locator('[data-tool-notice]')
    await expect(notice.getByRole('heading', { level: 2, name: 'One tool is waiting for a check' })).toBeVisible()
    await expect(notice).toContainText('That happens on its own, or an admin can review it now.')
    await expect(notice).toContainText('Everything else works as before')
    await expect(notice).toContainText('Ask an admin to review it.')
    await expect(notice.getByRole('button')).toHaveCount(0)
    // The Member reads every tool's level and can change none.
    await permissionsTab(page)
    await expect(page.locator('[data-permission]')).toHaveCount(3)
    await expect(page.locator('[data-permission="close_ticket"]')).toContainText('Hidden')
    await expect(page.locator('[data-permission="send_reply"]')).toHaveAttribute('data-level', 'allow')
    await expect(main(page).locator('[aria-haspopup="menu"]')).toHaveCount(0)
    await checkBothThemes(page, 'tool-page-tools-changed-member')

    // The button opens the connect dialog at the review, with the changed tool in it.
    await signedIn(page, context, 'admin', `#/tools/${id}`)
    await expect(status(page)).toHaveText('Connected')
    await expect(notice.getByRole('button', { name: 'Review the change' })).toBeVisible()
    await permissionsTab(page)
    const rows = page.locator('[data-permission]')
    await expect(rows).toHaveCount(3)
    await expect(page.locator('[data-permission="close_ticket"]')).toContainText('Hidden')
    await expect(page.locator('[data-permission="close_ticket"]').locator('[aria-haspopup="menu"]')).toHaveCount(0)
    await expect(page.locator('[data-permission="list_tickets"]')).toHaveAttribute('data-level', 'allow')
    // TICKETS stores send_reply as `write` (it runs without a card), so its level is Always allow, never Needs approval.
    await expect(page.locator('[data-permission="send_reply"]').getByRole('button', { name: 'Permission for Reply to a ticket: Always allow' })).toBeVisible()
    await checkBothThemes(page, 'tool-page-tools-changed-admin')
    await notice.getByRole('button', { name: 'Review the change' }).click()
    await expect(page.getByRole('dialog', { name: `Review changes to ${name}` })).toBeVisible()
    expect(new URL(page.url()).hash).toBe(`#/tools/connect/${slugOf(name)}`)
    await expect(page.locator('[data-step="review"]')).toHaveAttribute('data-state', 'now')
    await expect(page.locator('[data-step="review"]')).toContainText('close_ticket')
  })

  test('"Waiting for review": an Admin\'s Permissions row offers Review, which opens the connect dialog at the review with that tool in it', async ({ page, context, request }) => {
    const { id, name } = await prepareKey(request)
    await asState(page, id, { state: 'live' })
    await readAs(page, 'live')
    // A tool the server added that nobody has confirmed yet: its stored mode is `new`.
    await toolsAre(page, [...TICKETS, tool('tag_ticket', { title: 'Tag a ticket', mode: 'new', confirmedHash: null, defHash: hex(98) })])
    await signedIn(page, context, 'admin', `#/tools/${id}`)
    await expect(main(page).getByRole('heading', { level: 1, name })).toBeVisible()
    await permissionsTab(page)
    const row = page.locator('[data-permission="tag_ticket"]')
    await expect(row).toContainText('Waiting for review')
    // Only the unreviewed tool offers Review.
    await expect(page.locator('[data-review-tool]')).toHaveCount(1)
    await row.locator('[data-review-tool]').click()
    await expect(page.getByRole('dialog', { name: `Review changes to ${name}` })).toBeVisible()
    expect(new URL(page.url()).hash).toBe(`#/tools/connect/${slugOf(name)}`)
    await expect(page.locator('[data-step="review"]')).toHaveAttribute('data-state', 'now')
    await expect(page.locator('[data-step="review"] [data-permission="tag_ticket"]')).toBeVisible()
  })

  test('a tool that works and has nothing changed says nothing', async ({ page, context, request }) => {
    const { id, name } = await prepareKey(request)
    await asState(page, id, { state: 'live' })
    await toolsAre(page, TICKETS)
    await signedIn(page, context, 'dana', `#/tools/${id}`)
    await expect(main(page).getByRole('heading', { level: 1, name })).toBeVisible()
    await expect(status(page)).toHaveText('Connected')
    await expect(page.locator('[data-tool-notice], [data-tool-setup]')).toHaveCount(0)
    await expect(main(page).getByRole('button', { name: `Ask about ${name}` })).toBeVisible()
    await checkBothThemes(page, 'tool-page-connected-member')
  })
})

test.describe('the Tools list', () => {
  test('an Admin finds a connect left unfinished under Not connected, with Continue and Remove, and removes it', async ({ page, context, request }) => {
    const { id, name } = await prepareSignIn(request)
    await signedIn(page, context, 'admin', '#/tools')
    await expect(main(page).getByRole('heading', { name: /^Not connected/ })).toBeVisible()
    const row = page.locator(`[data-not-connected="${id}"]`)
    await expect(row.locator('[data-row-status]')).toHaveText('Finish connecting')
    await expect(row.getByRole('button', { name: `Continue, ${name}` })).toBeVisible()
    await checkBothThemes(page, 'tools-list-not-connected-admin')
    await row.getByRole('button', { name: `Remove, ${name}` }).click()
    const ask = page.getByRole('dialog')
    await expect(ask).toContainText(`Remove ${name}?`)
    await ask.getByRole('button', { name: 'Remove', exact: true }).click()
    // Route 171 deleted it, and the list read again no longer has it.
    await expect(page.getByText(`${name} is removed.`)).toBeVisible()
    await expect(row).toHaveCount(0)
  })
})

test.describe('who sees what', () => {
  test('a Member sees a tool being connected as that, with no step, and no read of the connection', async ({ page, context, request }) => {
    const { id, name } = await prepareSignIn(request)
    const asked: string[] = []
    page.on('request', r => { if (new URL(r.url()).pathname.includes('/api/tools/connections')) asked.push(r.url()) })
    await signedIn(page, context, 'dana', '#/tools')
    const row = page.locator(`[data-mcp-row="${id}"]`)
    await expect(row).toContainText('Waiting on an admin')
    await expect(row.getByRole('button', { name: /Remove|Continue|Review/ })).toHaveCount(0)
    await row.click()
    await expect(main(page).getByRole('heading', { level: 1, name })).toBeVisible()
    await expect(status(page)).toHaveText('Being connected')
    await expect(page.locator('[data-tool-setup]')).toContainText('An admin is setting this up')
    await expect(main(page).getByRole('textbox')).toHaveCount(0)
    await expect(main(page).getByRole('button', { name: /sign in|key|continue|review/i })).toHaveCount(0)
    expect(asked).toEqual([])
    await checkBothThemes(page, 'tool-page-waiting-member')
  })

  test('an Admin finishes a prepared tool in the connect dialog and, once it is connected, opens its page from there', async ({ page, context, request }) => {
    const { id, name, slug } = await prepareKey(request)
    await signedIn(page, context, 'admin', `#/tools/${id}`)
    await expect(main(page).getByRole('heading', { level: 1, name })).toBeVisible()
    await expect(page.locator('[data-tool-setup]')).toContainText(`Finish connecting ${name}`)
    await checkBothThemes(page, 'tool-page-waiting-admin')
    await page.getByRole('button', { name: 'Continue connecting' }).click()
    await expect(page.getByRole('dialog', { name: `Connect ${name}` })).toBeVisible()
    expect(new URL(page.url()).hash).toBe(`#/tools/connect/${slug}`)

    // The key is given (here through the API: the dialog's key view is U1's), and the page offers to finish.
    const given = await call(request, actor('admin'), 'PUT', `/api/tools/connections/${id}/credential`, { json: { kind: 'key', key: HELPDESK_KEY } })
    expect(given.status, given.text).toBe(204)
    await open(page, 'admin', `#/tools/${id}`)
    await page.reload()
    await expect(status(page)).toHaveText('Needs review')
    await expect(page.locator('[data-tool-setup]')).toContainText(`${name} is signed in`)
    await checkBothThemes(page, 'tool-page-needs-review-admin')
    // Finish connecting opens the dialog, which sets the defaults by itself: no review on a first connect.
    await page.getByRole('button', { name: 'Finish connecting' }).click()
    await expect(page.locator('[data-step="connected"]')).toHaveAttribute('data-state', 'now')
    await page.getByRole('dialog').getByRole('button', { name: 'Review each tool' }).click()
    expect(new URL(page.url()).hash).toBe(`#/tools/${id}`)
    await expect(status(page)).toHaveText('Connected')
    await expect(page.locator('[data-tool-notice], [data-tool-setup]')).toHaveCount(0)
    // Review each tool opens on Permissions, the tools at their levels; Overview has the connection, with Pause access and Disconnect.
    await expect(main(page).getByRole('tab', { name: 'Permissions' })).toHaveAttribute('aria-selected', 'true')
    await expect(page.locator('[data-permission]').first()).toBeVisible()
    await checkBothThemes(page, 'tool-page-connected-admin-permissions')
    await main(page).getByRole('tab', { name: 'Overview' }).click()
    await expect(main(page).getByRole('button', { name: 'Pause access' })).toBeVisible()
    await expect(main(page).getByRole('button', { name: 'Disconnect' })).toBeVisible()
    await checkBothThemes(page, 'tool-page-connected-admin')

    // The list files it under Connected.
    await main(page).getByRole('button', { name: 'Tools' }).first().click()
    await expect(page.locator(`[data-mcp-row="${id}"]`)).toContainText('Connected')
    await checkBothThemes(page, 'tools-list-connected-admin')
  })
})

// Stage 1 M4-U1 on the test build (CI's `test-build`, no container): connecting a tool by address from the Tools page, on desktop and
// phone, through the real Worker, its access matrix, the test hub's SignIn objects and M4-F's fixtures. The screens are Wasim's picks
// for the connect dialog over the Tools page: one quiet line while it checks, the found tool with one button to it, what each tool
// starts as in lists, a quiet notice with one plain reason. Every state is checked with axe in light and dark, scrolls no sideways, and is saved as a
// named screenshot in the run's artifact. Each test makes its own `mcp:<unique>` connection and removes it.
// It would fail if:
//  - the entry or the field doesn't show to an Admin, or shows to a Member (or a link gives one a field);
//  - a refusal (a private address, a firewall page, a redirect, a hostile metadata address) shows anything but its one sentence of ours
//    from the fixed list, or the page leaves the address to fix;
//  - the found tool doesn't name the login page's host under its button, or the button goes to anywhere but the address the
//    API gave, or the sign-in's return (`/tools/mcp?connected=1`, which names no connection) doesn't open the dialog again on it;
//  - the key field can be revealed, or the key is anywhere on the page, in storage or in any request but the one credential call;
//  - a first connect stops at a review, or connects a tool in a mode other than the server's hints give (a read Always allowed,
//    anything else Ask each time), or trusts an address outside the catalog with other tools' data;
//  - an address with no MCP server on a host a built connector lists isn't offered the built connector choice;
//  - the tools by address couldn't be read and the Tools page says nothing;
//  - any state fails axe (WCAG 2.1 A and AA) in light or dark, or scrolls sideways.
// Route 165 (the sign-in's start) is M4-X's and still answers `not built` on main: the sign-in tests answer it at the browser with the
// fixture login server's address, so the screen's own behavior is proven now; M4-X's spec proves the real round trip. A built
// connector's real run is M4-J's: only its card is shown here (its choice is component-tested).
import AxeBuilder from '@axe-core/playwright'
import type { APIRequestContext, Page } from '@playwright/test'
import { CONNECT_REASON_TEXT } from '../../shared/connect-reasons.ts'
import { HOSTS } from '../../test/upstreams/mcp/wire.ts'
import { actor, call } from '../api/kit.ts'
import { open, originFor, signInAs } from '../support/clients/real.js'
import type { Who } from '../support/clients/real.js'
import { expect, test } from '../support/test-build/index.js'

const phone = (page: Page) => (page.viewportSize()?.width ?? 1440) < 600
const main = (page: Page) => page.getByRole('main')
/** The connect dialog (it portals over the Tools page, outside main). */
const dialog = (page: Page) => page.getByRole('dialog').first()
const stepOf = (page: Page, id: 'address' | 'signin' | 'review' | 'connected') => page.locator(`[data-step="${id}"]`)

const MODERN = `https://${HOSTS.modern}`
const HELPDESK = `https://${HOSTS.helpdesk}/mcp`
/** The fixtures' invented key, written out here (test/upstreams/mcp/helpdesk.ts): the spec doesn't import the code it checks. */
const HELPDESK_KEY = 'test-only-helpdesk-key-8a2c'
const unique = () => `E2e ${crypto.randomUUID().replaceAll('-', '').slice(0, 10)}`
const slugOf = (name: string) => name.toLowerCase().replaceAll(/[^a-z0-9]/g, '')

/** axe on the page as it is, then in dark; a named screenshot of each for the run's artifacts. */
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
  await signInAs(context, who)
  await open(page, who, hash)
}

const admin = actor('admin')
/** The connections each test made (read off the prepare answer), removed after it. */
const made: string[] = []
function trackMade(page: Page) {
  page.on('response', async r => {
    if (r.request().method() !== 'POST' || r.status() !== 201 || !new URL(r.url()).pathname.endsWith('/api/tools/connections')) return
    made.push(((await r.json()) as { id: string }).id)
  })
}
test.afterEach(async ({ request, context }) => {
  // A removal tells an open page its tools changed (S2b's live notice): unrouted first, so a read it starts that is still
  // out when the context closes is dropped instead of failing a route handler on a disposed response.
  for (const p of context.pages()) await p.unrouteAll({ behavior: 'ignoreErrors' })
  for (const id of made.splice(0)) {
    const r = await call(request, admin, 'DELETE', `/api/tools/connections/${id}`)
    expect([200, 404], r.text).toContain(r.status)
  }
})

async function paste(page: Page, address: string) {
  await page.getByRole('textbox', { name: 'Address', exact: true }).fill(address)
  await dialog(page).getByRole('button', { name: 'Check the address', exact: true }).click()
}
/** Names the connection before it is saved: the first action prepares it under that slug. */
async function nameIt(page: Page): Promise<string> {
  const name = unique()
  await stepOf(page, 'signin').getByRole('button', { name: 'Edit name' }).click()
  await page.getByLabel('Name', { exact: true }).fill(name)
  return name
}
const detailOf = async (request: APIRequestContext, id: string) => (await call(request, admin, 'GET', `/api/tools/connections/${id}`)).json as { state: string; name: string }

test.describe('who sees it', () => {
  test('an Admin gets "Connect a tool", and it opens the dialog over Tools; a Member gets neither the button nor a field', async ({ page, context }) => {
    await signedIn(page, context, 'admin', '#/tools')
    await expect(main(page).getByRole('button', { name: 'Connect a tool' }), 'admin sees the entry').toBeVisible()
    await main(page).getByRole('button', { name: 'Connect a tool' }).click()
    await expect(page.getByRole('dialog', { name: 'Connect a tool by address' })).toBeVisible()
    expect(new URL(page.url()).hash).toBe('#/tools/connect')
    await expect(dialog(page).getByRole('textbox', { name: 'Address', exact: true })).toBeVisible()
    await dialog(page).getByRole('button', { name: 'Close' }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(main(page).getByRole('button', { name: 'Connect a tool' })).toBeVisible()

    for (const who of ['dana'] as const) {
      // Away first: the Admin's tab is on this same address, and a goto that differs by its hash alone keeps the page
      // (and who it read as signed in) instead of loading it again as `who`.
      await page.goto('about:blank')
      await signedIn(page, context, who, '#/tools')
      await expect(main(page).getByRole('radio', { name: 'Tools', exact: true, checked: true })).toBeVisible()
      await expect(main(page).getByRole('button', { name: 'Request a tool' })).toHaveCount(0)
      await expect(main(page).getByRole('button', { name: 'Connect a tool' }), `${who} sees the entry`).toHaveCount(0)
      await open(page, who, '#/tools/connect')
      await expect(page.getByRole('dialog', { name: 'Connect a tool' })).toBeVisible()
      await expect(dialog(page).getByText('Ask Sam to connect tools.')).toBeVisible()
      await expect(dialog(page).getByRole('textbox')).toHaveCount(0)
      await checkBothThemes(page, `connect-not-yours-${who}`)
    }
  })

  test('Escape closes the dialog and leaves the Tools list as it was: its search kept and focus back on "Connect a tool"', async ({ page, context }) => {
    await signedIn(page, context, 'admin', '#/tools')
    await main(page).getByLabel('Search tools').fill('desk')
    const opener = main(page).getByRole('button', { name: 'Connect a tool' })
    await opener.click()
    await expect(page.getByRole('dialog', { name: 'Connect a tool by address' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    expect(new URL(page.url()).hash).toBe('#/tools')
    await expect(main(page).getByLabel('Search tools')).toHaveValue('desk')
    await expect(opener).toBeFocused()
  })

  test('the tools by address couldn\'t be read: the page says so plainly, and says nothing when they were read', async ({ page, context }) => {
    await signInAs(context, 'admin')
    await open(page, 'admin', '#/tools')
    await expect(main(page).getByRole('radio', { name: 'Tools', exact: true, checked: true })).toBeVisible()
    await expect(page.locator('[data-connections-unreadable]'), 'control: a normal read says nothing').toHaveCount(0)
    await page.route('**/api/tools', async route => {
      const answer = await route.fetch()
      await route.fulfill({ response: answer, json: { ...(await answer.json()), connectionsUnreadable: true } })
    })
    // A reload, not another goto: the address differs by its hash alone, so a goto would not read the tools again.
    await page.reload()
    const unreadable = page.locator('[data-connections-unreadable]')
    await expect(unreadable.getByRole('alert')).toContainText("Couldn't load your custom tools. Try again in a moment.")
    await expect(unreadable.getByRole('button', { name: 'Retry' })).toBeEnabled()
    await checkBothThemes(page, 'tools-unreadable')
  })
})

test.describe('the address step', () => {
  // What the page did, kept for the report when a test fails (a reload after a refusal would show as a second navigation).
  let events: string[] = []
  const watch = async (page: Page) => {
    events = []
    page.on('console', m => { events.push(`console ${m.type()}: ${m.text().slice(0, 200)}`) })
    page.on('pageerror', e => { events.push(`pageerror: ${e.name}`) })
    page.on('framenavigated', f => { events.push(`navigated: ${f.url()}`) })
    await page.addInitScript(() => { addEventListener('vite:preloadError', e => { console.error('vite:preloadError', String((e as Event & { payload?: { message?: string } }).payload?.message).slice(0, 200)) }) })
  }
  // Playwright wants the fixtures argument as an object pattern, even an empty one.
  test.afterEach(async ({}, info) => {
    if (info.status !== info.expectedStatus) await info.attach('page-events', { body: events.join('\n'), contentType: 'text/plain' })
  })

  test('one quiet line while it checks, then each refusal as one plain sentence of ours, and the address stays to fix', async ({ page, context }) => {
    await watch(page) // before the first open(): an init script only applies to later navigations
    await signedIn(page, context, 'admin', '#/tools/connect')
    await checkBothThemes(page, 'connect-address')

    // The first screen's own refusals, before anything is asked.
    const asked: string[] = []
    page.on('request', r => { if (new URL(r.url()).pathname.endsWith('/connections/detect')) asked.push(r.url()) })
    await paste(page, 'http://mcp.example.com/mcp')
    await expect(page.getByRole('alert').filter({ hasText: CONNECT_REASON_TEXT.address_not_https })).toBeVisible()
    expect(asked, 'an http address is refused at the page, never asked').toEqual([])

    // The quiet line: the field stands still and names the host (held by a gate the spec opens, never a timer).
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    await page.route('**/api/tools/connections/detect', async route => { await gate; await route.continue() })
    await paste(page, `https://${HOSTS.blocked}/mcp`)
    await expect(page.getByText(`Asking ${HOSTS.blocked} what it needs. No login is sent.`)).toBeVisible()
    await expect(page.getByRole('textbox', { name: 'Address', exact: true })).toHaveAttribute('readonly', '')
    await expect(page.getByRole('button', { name: 'Checking' })).toBeDisabled()
    await checkBothThemes(page, 'connect-checking')
    release()
    // A firewall page is told as the answer's reason; a redirect too; a private address and a hostile metadata address as refusals.
    await expect(page.locator('[data-connect-notice]')).toContainText(CONNECT_REASON_TEXT.firewall_page)
    // The reason code is for the team: it goes only into Copy details, never on the screen.
    await expect(page.locator('[data-connect-notice]')).not.toContainText('firewall_page')
    await checkBothThemes(page, 'connect-refused')
    const cases: [string, keyof typeof CONNECT_REASON_TEXT][] = [
      [`https://${HOSTS.redirect}/mcp`, 'redirected'],
      ['https://10.0.0.7/mcp', 'address_not_public'],
      [`${MODERN}/private-meta/mcp`, 'metadata_address_refused'],
    ]
    for (const [address, reason] of cases) {
      await paste(page, address)
      const notice = page.locator('[data-connect-notice]')
      await expect(notice, address).toContainText(CONNECT_REASON_TEXT[reason])
      await expect(notice, address).not.toContainText(reason)
      await expect(page.getByRole('textbox', { name: 'Address', exact: true }), 'the address stays to fix').toHaveValue(address)
      await expect(stepOf(page, 'address')).toHaveAttribute('data-state', 'now')
    }
  })

  test('an address with no MCP server is offered the built connector choice, and Not now goes back', async ({ page, context }) => {
    await signedIn(page, context, 'admin', '#/tools/connect')
    await paste(page, `https://${HOSTS.rest}/api/v1`)
    await expect(stepOf(page, 'signin')).toHaveAttribute('data-state', 'now')
    await expect(page.getByText(/has no connection address Inhouse can use\./)).toBeVisible()
    await expect(page.getByText('Your coding agent writes it from the connector kit.')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Start a built connector' })).toBeVisible()
    await checkBothThemes(page, 'connect-no-mcp')
    await page.getByRole('button', { name: 'Not now' }).click()
    await expect(stepOf(page, 'address')).toHaveAttribute('data-state', 'now')
  })
})

test.describe('a key', () => {
  test('from the pasted address to Connected: the key is write-only, and a first connect takes the defaults with no review (reads allowed, changes ask each time)', async ({ page, context, request }) => {
    trackMade(page)
    const sent: { url: string; method: string; body: string | null }[] = []
    page.on('request', r => sent.push({ url: r.url(), method: r.method(), body: r.postData() }))
    await signedIn(page, context, 'admin', '#/tools/connect')
    await paste(page, HELPDESK)

    // The key: the field is dots with no reveal; where the key goes is shown and editable.
    await expect(stepOf(page, 'signin')).toHaveAttribute('data-state', 'now')
    await expect(stepOf(page, 'signin')).toContainText('connects with an API key.')
    await expect(page.locator('[data-step]')).toHaveCount(1)
    const key = page.getByLabel('API key', { exact: true })
    await expect(key).toHaveAttribute('type', 'password')
    await expect(page.getByRole('button', { name: /show|reveal|view the key/i })).toHaveCount(0)
    await expect(stepOf(page, 'signin')).toContainText('Authorization: Bearer <key>')
    await expect(stepOf(page, 'signin')).toContainText(HOSTS.helpdesk)
    const name = await nameIt(page)
    await stepOf(page, 'signin').getByRole('button', { name: 'Edit where the key goes' }).click()
    await page.getByLabel('Header name', { exact: true }).fill('X-Api-Key')
    await page.getByLabel('Before the key', { exact: true }).fill('')
    await expect(stepOf(page, 'signin')).toContainText('X-Api-Key: <key>')
    await checkBothThemes(page, 'connect-key')

    // Connect: the key goes to the credential route once, and nowhere else. A first connect needs no review: the dialog
    // sets the hub's defaults by itself and lands on Connected.
    await key.fill(HELPDESK_KEY)
    await dialog(page).getByRole('button', { name: 'Save key and connect', exact: true }).click()
    await expect(stepOf(page, 'connected')).toHaveAttribute('data-state', 'now')
    const slug = slugOf(name)
    expect(new URL(page.url()).hash).toBe(`#/tools/connect/${slug}`)
    const carrying = sent.filter(s => s.url.includes(HELPDESK_KEY) || (s.body ?? '').includes(HELPDESK_KEY))
    expect(carrying.map(s => `${s.method} ${new URL(s.url).pathname}`), 'the key left in the credential call alone').toEqual([`PUT /api/tools/connections/mcp%3A${slug}/credential`])
    expect(await page.content()).not.toContain(HELPDESK_KEY)
    expect(await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]))).not.toContain(HELPDESK_KEY)

    // The defaults, by the server's own hints: each read Always allowed, everything else Ask each time; an address
    // outside the catalog stays untrusted with other tools' data.
    const now = (await call(request, admin, 'GET', `/api/tools/connections/mcp:${slug}/tools`)).json as { tools: { name: string; mode: string; readOnlyHint: boolean | null }[] }
    const reads = now.tools.filter(t => t.readOnlyHint === true)
    const writes = now.tools.filter(t => t.readOnlyHint !== true)
    expect(reads.length + writes.length, 'the helpdesk fixture lists its four tools').toBe(4)
    expect(reads.length, 'the fixture marks some tools read-only').toBeGreaterThan(0)
    expect(Object.fromEntries(now.tools.map(t => [t.name, t.mode]))).toEqual(Object.fromEntries(now.tools.map(t => [t.name, t.readOnlyHint === true ? 'read' : 'ask'])))
    expect(await detailOf(request, `mcp:${slug}`)).toMatchObject({ state: 'live', name, trusted: false })
    await expect(stepOf(page, 'connected')).toContainText(`${name} is connected`)
    await expect(stepOf(page, 'connected')).toContainText(`Your Inhouse agent can use ${now.tools.length} ${name} tools, for the whole team.`)
    await expect(stepOf(page, 'connected').locator('[data-row="read"]')).toContainText(`${reads.length} ${reads.length === 1 ? 'tool reads' : 'tools read'}`)
    await expect(stepOf(page, 'connected').locator('[data-row="read"]')).toContainText('Allowed')
    await expect(stepOf(page, 'connected').locator('[data-row="ask"]')).toContainText('Ask each time')
    await expect(page.locator('[data-step]')).toHaveCount(1)
    await checkBothThemes(page, 'connect-connected')
    // Nothing of the key anywhere, still.
    expect(await page.content()).not.toContain(HELPDESK_KEY)

    // A reload on the connection's own link opens it where it stands; Done goes to the list.
    await page.reload()
    await expect(stepOf(page, 'connected')).toHaveAttribute('data-state', 'now')
    await dialog(page).getByRole('button', { name: 'Done', exact: true }).click()
    await expect(main(page).getByRole('radio', { name: 'Tools', exact: true, checked: true })).toBeVisible()
  })
})

test.describe('no sign-in needed', () => {
  test('an address that answers openly connects straight away with the defaults', async ({ page, context, request }) => {
    trackMade(page)
    // Each project's run takes the connection's default name from the host, and a removed name is never taken again: the phone's
    // run uses the other open server. If the name is taken anyway, the step opens to fix it, and the spec fixes it.
    const address = phone(page) ? `https://${HOSTS.legacy}/mcp` : `${MODERN}/open/mcp`
    await signedIn(page, context, 'admin', '#/tools/connect')
    await paste(page, address)
    const fix = page.getByRole('button', { name: 'Continue to the tools' })
    await expect(page.locator('[data-step="connected"][data-state="now"]').or(fix)).toBeVisible()
    if (await fix.isVisible()) {
      await nameIt(page)
      await fix.click()
    }
    await expect(stepOf(page, 'connected')).toHaveAttribute('data-state', 'now')
    await checkBothThemes(page, 'connect-open-connected')
    const id = `mcp:${new URL(page.url()).hash.split('/')[3]}`
    expect(await detailOf(request, id)).toMatchObject({ state: 'live' })
  })
})

test.describe('a sign-in', () => {
  const LOGIN = `https://${HOSTS.login}`
  const AUTHORIZE = `${LOGIN}/std/authorize?e2e=1`
  /** Route 165 answers `not built` until M4-X: the browser gets the fixture login server's address instead, and the login page itself is a stub. */
  async function stubSignIn(page: Page) {
    await page.route('**/api/tools/connections/*/signin/start', route => {
      // One reading of the clock for both fields: the contract refuses an `iso` and `ms` that name different moments, and two reads can straddle a millisecond.
      const ms = Date.now() + 600_000
      return route.fulfill({ json: { authorizeUrl: AUTHORIZE, host: HOSTS.login, expiresAt: { iso: new Date(ms).toISOString(), ms } } })
    })
    // The stub login page carries a Content-Security-Policy as a real one does, so the CSP guard (e2e/csp.ts) sees a guarded page.
    await page.route(`${LOGIN}/**`, route => route.fulfill({
      contentType: 'text/html', headers: { 'content-security-policy': "default-src 'none'" }, body: '<!doctype html><title>Login</title><p>fixture login</p>',
    }))
  }

  test('the found tool names the login page\'s host under its button, which goes to the address the API gave, and the return opens the dialog again on it', async ({ page, context, request }) => {
    trackMade(page)
    await stubSignIn(page)
    await signedIn(page, context, 'admin', '#/tools/connect')
    await paste(page, `${MODERN}/mcp`)
    const body = stepOf(page, 'signin')
    await expect(body).toHaveAttribute('data-state', 'now')
    // No sign-in has been started and nothing is prepared yet.
    expect(made).toEqual([])
    const name = await nameIt(page)
    // The host is named right under the button, before anyone leaves.
    await expect(body.locator('[data-signin-host]')).toHaveText(`You sign in at ${HOSTS.login}. Your password stays with ${name}.`)
    await expect(body.getByRole('button', { name: `Continue to ${name}` })).toBeVisible()
    await checkBothThemes(page, 'connect-signin')
    await body.getByRole('button', { name: `Continue to ${name}` }).click()
    await page.waitForURL(AUTHORIZE)
    const slug = slugOf(name)
    expect(made).toEqual([`mcp:${slug}`])
    expect(await detailOf(request, `mcp:${slug}`)).toMatchObject({ state: 'waiting_signin' })

    // The callback returns to `/tools/mcp` (it names a connector by what comes before the colon): the page finds its connection and
    // opens the dialog again where it stands (the stub signed no one in, so it waits for the sign-in still).
    await page.goto(`${originFor('admin')}/tools/mcp?connected=1`)
    await expect(page.getByRole('dialog', { name: `Connect ${name}` })).toBeVisible()
    expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe('/')
    expect(new URL(page.url()).hash).toBe(`#/tools/connect/${slug}`)
    await expect(stepOf(page, 'signin')).toHaveAttribute('data-state', 'now')
    // The Tools page is mounted under it; the modal dialog hides the page from the accessibility tree, hence includeHidden.
    await expect(page.getByRole('main', { includeHidden: true }).getByRole('radio', { name: 'Tools', exact: true, checked: true, includeHidden: true })).toBeAttached()
  })

  test('a login server that needs a registered app asks for its ID and secret, write-only', async ({ page, context }) => {
    await signedIn(page, context, 'admin', '#/tools/connect')
    await paste(page, `${MODERN}/as/noreg/mcp`)
    await expect(stepOf(page, 'signin')).toHaveAttribute('data-state', 'now')
    // Step 1: the hub's own callback address to register the app with, and what the sign-in asks for.
    await expect(page.locator('[data-redirect-address]')).toHaveText(/^https:\/\/[^/]+\/api\/connect\/callback$/)
    await expect(page.locator('[data-scopes]')).toContainText('Signing in asks for')
    await expect(page.getByRole('button', { name: 'Use an API key instead' })).toBeVisible()
    await checkBothThemes(page, 'connect-needs-app-register')
    await page.getByRole('button', { name: 'Add ID and secret' }).click()
    await expect(page.getByLabel('Client secret', { exact: true })).toHaveAttribute('type', 'password')
    await expect(page.getByRole('button', { name: /^Save app and sign in/ })).toBeDisabled()
    await checkBothThemes(page, 'connect-needs-app')
  })
})

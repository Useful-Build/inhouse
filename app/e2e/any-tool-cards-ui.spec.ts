// Stage 1 M4-U2b in the demo (decision D3: it shows only what a brand's people see), on desktop in both themes. The phone's:
// any-tool-cards-ui-phone.spec.ts. The product's own tool page: e2e/real/tool-page-ui.spec.ts. The five things D3 names, each on sample data
// (sample-data/connections.json, tools.json, actions.json, traces.json), and what each one is not:
//  1. a tool connected by address: Larkdesk under Connected, Ledgerline under Being connected as "Waiting for you", and nothing of the
//     Inhouse team's (no "Connect by address", no review of tools);
//  2. the Admin's "sign in or enter the key" step: Ledgerline's page names the login page's host and its button starts nothing (no request
//     leaves the app, the page stays put and says so in plain words); a Member sees no step and reads nothing of the connection;
//  3. a "this tool changed" notice: Larkdesk stays Connected, one notice says one tool is hidden and who checks it, the changed tool is
//     Hidden and the rest work, and the bell's line for it opens the page;
//  4. the card for an unreviewed write: it names the tool, says it is unreviewed, lists every argument by name and value in full, offers an
//     admin Approve and No (its hold, then "Sent."), and a Member sees it wait for an admin; it is on Approvals too. Stage 2 S-40:
//     the demo's Admin marked Larkdesk "members can approve", so a Member approves the same card themselves until the Admin takes
//     the mark off on Larkdesk's page (it holds after a reload);
//  5. a script step in a trace: the ticket chat's steps list "Running a script" and the trace window says what it asked for and got back.
// Also: the Tool disconnected scenario says it couldn't read the tools connected by address, and lists none.
// It would fail if any of these is missing or says something else, if the Admin's step reached another site, or if any state failed axe
// (WCAG 2.1 A and AA) or scrolled sideways in light or dark. Named screenshots of each state go to the run's artifacts.
import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { expect, fxFor, test, type Theme } from './support/fx.js'
import { openTraceFrom } from './support/steps.js'
import { settleAnimations } from './support/settle-animations.js'

const CARD = 'Use larkdesk_close_ticket in Larkdesk'
const NOTE = 'Hi Maya, your refund of $64.00 for order 4807 has gone back to your card. It should show in 3 to 5 working days. Thanks for your patience, and sorry about the torn seam.'
const SENTENCE = "Your Inhouse team hasn't reviewed this tool yet, so an admin approves each use."

async function start(page: Page, hash: string, theme: Theme = 'light', scenario: 'Normal' | 'Tool disconnected' = 'Normal') {
  await page.clock.install()
  await fxFor(page, undefined).seed({ scenario, theme })
  await page.goto('/?demo' + hash)
}
const go = (page: Page, hash: string) => page.evaluate(h => { location.hash = h }, hash)
const shot = async (page: Page, name: string, fullPage = false) => {
  await settleAnimations(page)
  await page.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage })
}
async function axeClean(page: Page, name: string) {
  await settleAnimations(page)
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
  expect(violations.map(v => `${v.id}: ${v.nodes.map(n => n.target.join(' ')).join(', ')}`), name).toEqual([])
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), `${name} scrolls sideways`).toBe(true)
}
const cardOf = (page: Page) => page.locator('[data-action-card]').filter({ has: page.getByRole('heading', { name: CARD, exact: true }) })
const toast = (page: Page, text: string) => page.locator('[data-toast]').filter({ hasText: text })
const h1 = (page: Page, name: string) => page.getByRole('heading', { level: 1, name, exact: true })
/** The demo's "View as" switch, picked in its panel as a person would. */
async function viewAs(page: Page, who: 'Admin' | 'Member') {
  await page.getByRole('button', { name: /^Demo switches:/ }).click()
  const panel = page.getByRole('dialog', { name: 'Demo switches' })
  await panel.getByRole('radio', { name: who, exact: true }).click()
  await expect(panel.getByRole('radio', { name: who, exact: true })).toBeChecked()
  await panel.getByRole('button', { name: 'Close demo switches' }).click()
  await expect(panel).toHaveCount(0)
}
/** The demo's 9-line internal note (S-39): past 8 lines, so the card folds it behind Show all. */
const INTERNAL = [
  'Refund of $64.00 for order 4807 went back to the card on file in Shopify.',
  "Reason: a torn seam on the Ridge 40 pack, with a photo in Maya's first message.",
  "The pack isn't coming back: it's under $80, so no return label was sent.",
  'Maya has ordered three times this year, with no earlier refunds.',
  'This supplier batch has had two seam reports this month.',
  'I added this ticket to the supplier thread in #ops-alerts.',
  'If Maya writes again, a 10% code is fine, but not a second refund.',
  "Closed by the agent after an admin's approval.",
  'Nothing else is open for this customer.',
].join('\n')
/** A Persian tag with a zero width non-joiner (U+200C), shown and sent as it is. */
const TAG_FA = 'بازپرداخت\u200cشده'
const JOINER_NOTE = 'Some of this text has joiner characters, as Persian, Arabic, Hindi and emoji use. They go out exactly as shown.'
/** Every argument of the ticket card as the card draws it: a name and its value. */
const ARGS = [['Ticket id', '5102'], ['Status', 'solved'], ['Customer note', NOTE], ['Notify customer', 'Yes'], ['Internal note', INTERNAL], ['tags[0]', 'refund'], ['tags[1]', TAG_FA]]
const argsOf = (page: Page) => cardOf(page).locator('[data-arg]').evaluateAll(rows => rows.map(r => [r.querySelector('[data-arg-label]')?.textContent, r.querySelector('[data-arg-value]')?.textContent]))

for (const theme of ['light', 'dark'] as const) {
  test(`a tool connected by address: Larkdesk is connected, Ledgerline waits for an Admin, and none of the Inhouse team's controls show (${theme})`, async ({ page }) => {
    await start(page, '#/tools', theme)
    await expect(h1(page, 'Tools')).toBeVisible()
    const lark = page.locator('[data-mcp-row="mcp:larkdesk"]')
    await expect(lark).toContainText('Larkdesk')
    await expect(lark).toContainText('Helpdesk tickets and customers')
    await expect(lark).toContainText('Connected')
    const ledger = page.locator('[data-mcp-row="mcp:ledgerline"]')
    await expect(ledger).toContainText('Ledgerline')
    await expect(ledger).toContainText('Waiting for you')
    // Larkdesk sits under Connected and Ledgerline under Being connected: the one above the other, in that order.
    const [a, b] = await Promise.all([lark.boundingBox(), ledger.boundingBox()])
    expect(a!.y).toBeLessThan(b!.y)
    await expect(page.getByRole('heading', { name: /^Being connected/ })).toBeVisible()
    // The demo shows what a brand's people see: nothing of the Inhouse team's.
    await expect(page.getByRole('button', { name: 'Connect by address' })).toHaveCount(0)
    await expect(page.locator('[data-connections-unreadable]')).toHaveCount(0)
    await shot(page, `demo-tools-by-address-${theme}`, true)
    await axeClean(page, `demo tools by address ${theme}`)
    // A row opens the tool's own page.
    await lark.click()
    await expect(h1(page, 'Larkdesk')).toBeVisible()
    expect(new URL(page.url()).hash).toBe('#/tools/mcp:larkdesk')
  })

  test(`the Admin's step: Ledgerline's page names the login page's host, and Sign in starts nothing and says so (${theme})`, async ({ page }) => {
    await start(page, '#/tools/mcp:ledgerline', theme)
    const origin = new URL(page.url()).origin
    const outside: string[] = []
    page.on('request', r => { if (!r.url().startsWith(origin) && !/^(data|blob):/.test(r.url())) outside.push(r.url()) })
    await expect(h1(page, 'Ledgerline')).toBeVisible()
    await expect(page.locator('[data-tool-status]')).toHaveText('Waiting for you')
    const step = page.locator('[data-your-step="signin"]')
    await expect(step.getByRole('heading', { name: 'Sign in to finish connecting' })).toBeVisible()
    await expect(step).toContainText("You'll sign in at")
    await expect(step).toContainText('auth.ledgerline.example')
    const button = step.getByRole('button', { name: 'Sign in at auth.ledgerline.example' })
    await expect(button).toBeEnabled()
    // Nothing of the Inhouse team's: no review, no ladder.
    await expect(page.getByRole('button', { name: /^(Review the tools|Continue connecting|Review the change)$/ })).toHaveCount(0)
    await shot(page, `demo-admin-step-${theme}`, true)
    await axeClean(page, `demo admin step ${theme}`)

    const before = page.url()
    await button.click()
    await expect(step.locator('[data-your-step-problem]')).toHaveText("Signing in isn't available in this demo.")
    // The demo started no sign-in: the page is where it was, the step is still there, and not one request went to another site.
    expect(page.url()).toBe(before)
    await expect(button).toBeEnabled()
    await expect(page.locator('[data-tool-status]')).toHaveText('Waiting for you')
    expect(outside, 'requests to another site').toEqual([])
    await shot(page, `demo-admin-step-refused-${theme}`, true)
    await axeClean(page, `demo admin step refused ${theme}`)
  })

  test(`a tool that changed: Larkdesk stays connected, one notice says one tool is hidden, and the rest of its tools work (${theme})`, async ({ page }) => {
    await start(page, '#/tools/mcp:larkdesk', theme)
    await expect(h1(page, 'Larkdesk')).toBeVisible()
    await expect(page.locator('[data-tool-status]')).toHaveText('Connected')
    const notice = page.locator('[data-tool-notice]')
    await expect(notice).toContainText("One tool changed, so it's hidden")
    await expect(notice).toContainText("Larkdesk changed how a tool works. Your agent won't use it until your Inhouse team checks the change. Everything else works as before.")
    // The Admin has nothing to do about it: they are told who does, and given no button.
    await expect(notice).toContainText('Ask your Inhouse team to review it.')
    await expect(notice.getByRole('button')).toHaveCount(0)
    await expect(page.getByRole('button', { name: /^Review the change$/ })).toHaveCount(0)
    // Only the changed tool is held back.
    await expect(page.locator('[data-ability="update_ticket"]')).toContainText('Hidden')
    await expect(page.locator('[data-ability="update_ticket"]')).toContainText('Hidden since it changed. Your Inhouse team checks it first.')
    await expect(page.locator('[data-ability="search_tickets"]')).toContainText('On')
    await expect(page.locator('[data-ability="get_customer"]')).toContainText('On')
    await expect(page.locator('[data-ability="close_ticket"]')).toContainText('Asks first')
    // The connection's own facts: where it signed in, where its tools are, and when the agent last read them (on the demo's clock).
    const main = page.getByRole('main')
    await expect(main).toContainText('Signed in at login.larkdesk.example')
    await expect(main).toContainText('mcp.larkdesk.example/mcp')
    await expect(main).toContainText(/today at 6:00\s?AM/)
    await expect(page.getByRole('button', { name: 'Ask about Larkdesk' })).toBeVisible()
    await shot(page, `demo-tool-changed-${theme}`, true)
    await axeClean(page, `demo tool changed ${theme}`)

    // The bell has the notice the admins get once a changed tool is hidden, and it opens this page.
    await go(page, '#/today')
    await page.getByRole('button', { name: /^Notifications/ }).click()
    const bell = page.getByRole('dialog', { name: 'Notifications' })
    const line = bell.getByRole('button', { name: /^A connected tool changed/ })
    await expect(line).toBeVisible()
    await expect(line).toContainText("Your agent won't use it until the Inhouse team reviews it")
    await shot(page, `demo-bell-tool-changed-${theme}`)
    await axeClean(page, `demo bell tool changed ${theme}`)
    await line.click()
    await expect.poll(() => new URL(page.url()).hash).toBe('#/tools/mcp:larkdesk')
    await expect(h1(page, 'Larkdesk')).toBeVisible()
  })

  test(`the card for an unreviewed write: it names the tool, says so, and lists every argument by name and value, in full (${theme})`, async ({ page }) => {
    await start(page, '#/chats/ticket-refund', theme)
    const card = cardOf(page)
    await expect(card).toBeVisible()
    await expect(card).toHaveAttribute('data-action-card', 'waiting')
    await expect(card.locator('[data-card-subtitle]')).toHaveText("Larkdesk · Needs an admin's approval")
    await expect(card.locator('[data-card-unreviewed]')).toHaveText(SENTENCE)
    expect(await argsOf(page)).toEqual(ARGS)
    // The generic risk line gives way to the sentence; nothing but an admin's two answers.
    await expect(card.locator('[data-card-risk]')).toHaveCount(0)
    await expect(card.locator('[data-card-actions] button')).toHaveText(['Approve', 'No'])
    // Nothing is cut: the long note is on screen whole, wrapped, never clipped.
    const note = card.locator('[data-arg-value]').nth(2)
    await expect(note).toHaveText(NOTE)
    expect(await note.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    // S-39: the joiner note, for the Persian tag's zero width non-joiner.
    await expect(card.locator('[data-card-joiners]')).toHaveText(JOINER_NOTE)
    // The 9-line internal note is folded: clamped on screen, its whole text on the card, Show all under it.
    const internal = card.locator('[data-arg-value]').nth(4)
    await expect(internal).toHaveAttribute('data-arg-folded', '')
    await expect(internal).toHaveText(INTERNAL)
    expect(await internal.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true)
    await card.scrollIntoViewIfNeeded()
    await shot(page, `demo-unreviewed-card-${theme}`, true)
    await axeClean(page, `demo unreviewed card ${theme}`)
    // Show all opens it in place; the same button stays as Show less, keeps the focus, and folds it again.
    const more = card.getByRole('button', { name: 'Show all of Internal note' })
    await expect(more).toHaveAttribute('aria-expanded', 'false')
    await more.click()
    await expect(internal).not.toHaveAttribute('data-arg-folded')
    expect(await internal.evaluate(el => el.scrollHeight <= el.clientHeight + 1)).toBe(true)
    const less = card.getByRole('button', { name: 'Show less of Internal note' })
    await expect(less).toHaveAttribute('aria-expanded', 'true')
    await expect(less).toBeFocused()
    await shot(page, `demo-unreviewed-card-open-${theme}`, true)
    await axeClean(page, `demo unreviewed card open ${theme}`)
    await page.keyboard.press('Enter')
    await expect(internal).toHaveAttribute('data-arg-folded', '')
    await expect(more).toBeFocused()
  })

  test(`a script step in a trace: the ticket chat's steps list "Running a script", and the trace window says what it asked for and got back (${theme})`, async ({ page }) => {
    await start(page, '#/chats/ticket-refund', theme)
    const line = page.getByRole('log', { name: 'Conversation' }).locator('[data-steps] > button')
    await expect(line).toHaveCount(1)
    await expect(line).toContainText('4 steps')
    await line.click()
    await expect(line).toHaveAttribute('aria-expanded', 'true')
    const list = page.getByRole('log', { name: 'Conversation' }).locator('[data-steps]')
    await expect(list).toContainText('Running a script')
    await expect(list).toContainText('Waits for an admin')
    await shot(page, `demo-script-step-${theme}`, true)
    await axeClean(page, `demo script step ${theme}`)

    await line.click()
    await openTraceFrom(line)
    const trace = page.getByRole('dialog', { name: 'What your Inhouse agent did' })
    await expect(trace).toBeVisible()
    await expect(trace.getByTestId('trace-row')).toHaveCount(5)
    const script = trace.getByTestId('trace-row').filter({ hasText: 'Running a script' })
    await script.click()
    await expect(trace).toContainText("Asked for: Maya Lin's open ticket in Larkdesk, the refund on order 4807 in Shopify")
    await expect(trace).toContainText('1 change waits for an admin')
    await shot(page, `demo-script-step-window-${theme}`)
  })
}

test('Approve: the hold, then it went out; Approvals lists the same card, and answering it in the chat settles it there too', async ({ page }) => {
  await start(page, '#/approvals')
  const section = page.locator('section[aria-labelledby="agent-actions"]')
  await expect(section.getByRole('heading', { name: /^Actions for you/ })).toBeVisible()
  await expect(section.locator('[data-action-card]').filter({ has: page.getByRole('heading', { name: CARD, exact: true }) })).toHaveCount(1)
  expect(await argsOf(page)).toEqual(ARGS)
  await go(page, '#/chats/ticket-refund')
  const card = cardOf(page)
  await card.getByRole('button', { name: 'Approve', exact: true }).click()
  await expect(toast(page, 'Approved. It goes out in a few seconds.')).toBeVisible()
  await expect(card).toHaveAttribute('data-action-card', 'approved')
  await expect(card.locator('[data-hold]')).toContainText(/Goes out in \d+ seconds?/)
  await expect(card.getByRole('button', { name: /^Undo/ })).toBeVisible()
  await page.clock.runFor(14_000)
  await expect(card).toHaveAttribute('data-action-card', 'sent')
  await expect(card).toContainText('Sent.')
  await expect(card.locator('[data-card-actions]')).toHaveCount(0)
  // The arguments stay on the card after it went out: what was sent is still what was approved.
  expect(await argsOf(page)).toEqual(ARGS)
  // It left Approvals' "Actions for you": it is settled.
  await go(page, '#/approvals')
  await expect(page.locator('[data-action-card]').filter({ has: page.getByRole('heading', { name: CARD, exact: true }) })).toHaveCount(0)
})

test('No says it was not approved and nothing went out', async ({ page }) => {
  await start(page, '#/chats/ticket-refund')
  const card = cardOf(page)
  await card.getByRole('button', { name: 'No', exact: true }).click()
  await expect(card).toHaveAttribute('data-action-card', 'denied')
  await expect(card).toContainText("It wasn't approved. Nothing went out.")
})

test("View as Member: Larkdesk is marked \"members can approve\", so the same card is theirs to approve; the tool's page says so in plain words", async ({ page }) => {
  await start(page, '#/approvals')
  await viewAs(page, 'Member')
  await expect(h1(page, 'Approvals')).toBeVisible()
  const card = cardOf(page)
  await expect(card).toBeVisible()
  await expect(card.locator('[data-card-subtitle]')).toHaveText('Larkdesk · Needs your approval')
  await expect(card.locator('[data-card-unreviewed]')).toHaveText("Your Inhouse team hasn't reviewed this tool yet, so each use needs its own OK.")
  expect(await argsOf(page)).toEqual(ARGS)
  await expect(card.locator('[data-card-actions] button')).toHaveText(['Approve', 'No'])
  await shot(page, 'demo-unreviewed-card-member-marked', true)
  await axeClean(page, 'demo unreviewed card as a member, marked')
  await go(page, '#/tools/mcp:larkdesk')
  await expect(page.locator('[data-members-approve]')).toHaveText('You can approve changesYou approve your own changes in Larkdesk. Each one still shows its card first.')
  await expect(page.locator('[data-members-approve]').getByRole('switch')).toHaveCount(0)
  // Approve: its hold, then it went out.
  await go(page, '#/chats/ticket-refund')
  await cardOf(page).getByRole('button', { name: 'Approve', exact: true }).click()
  await expect(cardOf(page)).toHaveAttribute('data-action-card', 'approved')
  await page.clock.runFor(14_000)
  await expect(cardOf(page)).toHaveAttribute('data-action-card', 'sent')
})

test("the Admin takes the mark off on Larkdesk's page and it holds after a reload; the Member's card it covered went to the admins and stays theirs with the mark back on, and they can withdraw it, and see no step and none of the connection", async ({ page }) => {
  await start(page, '#/tools/mcp:larkdesk')
  await expect(h1(page, 'Larkdesk')).toBeVisible()
  const row = page.locator('[data-members-approve]')
  const sw = row.getByRole('switch', { name: 'Members can approve changes in Larkdesk' })
  await expect(row).toHaveAttribute('data-members-approve', 'on')
  await expect(row).toContainText('Every change a member asks for in Larkdesk is theirs to approve, each from its own card.')
  await shot(page, 'demo-members-approve-admin', true)
  await axeClean(page, 'demo members approve, admin')
  await sw.click()
  await expect(toast(page, 'An admin approves each change in Larkdesk again.')).toBeVisible()
  await expect(row).toHaveAttribute('data-members-approve', 'off')
  await page.reload()
  await expect(sw).not.toBeChecked()
  await expect(row).toContainText('Off: an admin approves every change in Larkdesk. On, members approve every change they ask for here.')
  await sw.click()
  await page.reload()
  await expect(sw).toBeChecked()

  // PR #915 round 1: taking the mark off handed the Member's waiting card to the admins; turned back on, it stays theirs.
  await go(page, '#/approvals')
  await viewAs(page, 'Member')
  await expect(h1(page, 'Approvals')).toBeVisible()
  const card = cardOf(page)
  await expect(card).toBeVisible()
  await expect(card.locator('[data-card-subtitle]')).toHaveText('Larkdesk · Waiting for an admin')
  expect(await argsOf(page)).toEqual(ARGS)
  await expect(card.locator('[data-card-actions] button')).toHaveText(['Withdraw'])
  await shot(page, 'demo-unreviewed-card-member', true)
  await axeClean(page, 'demo unreviewed card as a member')
  // The chat's message names the same card as theirs.
  await go(page, '#/chats/ticket-refund')
  await expect(cardOf(page)).toBeVisible()
  await expect(cardOf(page).locator('[data-card-actions] button')).toHaveText(['Withdraw'])
  await cardOf(page).getByRole('button', { name: /^Withdraw/ }).click()
  await expect(toast(page, 'Withdrawn. Nothing goes out.')).toBeVisible()
  await expect(cardOf(page)).toHaveAttribute('data-action-card', 'withdrawn')

  // A tool waiting for an Admin is "Being connected" to a Member, with no step and nothing of the connection.
  await go(page, '#/tools/mcp:ledgerline')
  await expect(h1(page, 'Ledgerline')).toBeVisible()
  await expect(page.locator('[data-tool-status]')).toHaveText('Being connected')
  await expect(page.locator('[data-tool-setup]')).toContainText('Your Inhouse team is setting this up')
  await expect(page.locator('[data-your-step]')).toHaveCount(0)
  await expect(page.getByRole('main')).not.toContainText('auth.ledgerline.example')
  await shot(page, 'demo-admin-step-member', true)
  await axeClean(page, 'demo admin step as a member')
  // And a tool that changed: the status, one notice, no controls, and no connection read.
  await go(page, '#/tools/mcp:larkdesk')
  await expect(h1(page, 'Larkdesk')).toBeVisible()
  await expect(page.locator('[data-tool-notice]')).toContainText("One tool changed, so it's hidden")
  await expect(page.locator('[data-tool-notice]')).toContainText('Ask your Inhouse team to review it.')
  await expect(page.getByRole('main')).not.toContainText('login.larkdesk.example')
  await expect(page.locator('[data-ability]')).toHaveCount(0)
})

test('Tool disconnected: the demo says it could not read the tools connected by address and lists none; a link to one says the page failed', async ({ page }) => {
  await start(page, '#/tools', 'light', 'Tool disconnected')
  await expect(page.locator('[data-connections-unreadable]')).toHaveText("We couldn't read the tools connected by address, so they aren't listed here. Reload to try again.")
  await expect(page.locator('[data-mcp-row]')).toHaveCount(0)
  await expect(page.locator('[data-tool-row]').first()).toBeVisible()
  await shot(page, 'demo-tools-unreadable', true)
  await axeClean(page, 'demo tools unreadable')
  await go(page, '#/tools/mcp:larkdesk')
  await expect(page.getByText("That page doesn't exist")).toHaveCount(0)
  await expect(page.locator('[data-mcp-tool]')).toHaveCount(0)
  // The bell's line for it isn't there either: it would open a page that can't be read.
  await page.getByRole('button', { name: /^Notifications/ }).click()
  await expect(page.getByRole('dialog', { name: 'Notifications' }).getByRole('button', { name: /^A connected tool changed/ })).toHaveCount(0)
})

test('the first day lists none of them', async ({ page }) => {
  await page.clock.install()
  await fxFor(page, undefined).seed({ scenario: 'First day' })
  await page.goto('/?demo#/tools')
  await expect(h1(page, 'Tools')).toBeVisible()
  await expect(page.locator('[data-tool-row]').first()).toBeVisible()
  await expect(page.locator('[data-mcp-row]')).toHaveCount(0)
})

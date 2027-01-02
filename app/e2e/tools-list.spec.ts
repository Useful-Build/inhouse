// The Connectors list in the demo: Needs you (what waits for a person), then a section per category, connected ones first.
// The rules behind each card are src/screens/tools/list.test.ts; the removal itself, on the real Worker, is
// e2e/real/tool-page-ui.spec.ts. It would fail if:
//  - another heading came back (Channels, Being connected, Not connected), or a heading showed over nothing;
//  - the Slack channel row read like the Slack tool, or an unfinished connection said "Being connected";
//  - an Admin's unfinished row had no way on (its connect dialog, Remove on its card and its page), or a Member got a button;
//  - a card's menu couldn't be reached with the pointer or the keyboard, or a card with nothing to press said nothing;
//  - the search or a picked category left another section in view;
//  - the list scrolled sideways or clipped what's wrong at 1100 px, or an unfinished card's button wrapped under its name.
import type { Page } from '@playwright/test'
import { expect, fxFor, test } from './support/fx.js'
import { settleAnimations } from './support/settle-animations.js'

async function start(page: Page) {
  await fxFor(page, undefined).seed({ scenario: 'Normal' })
  await page.goto('/?demo#/tools')
}
const main = (page: Page) => page.getByRole('main')
const headings = (page: Page) => main(page).getByRole('heading', { level: 2 })
const row = (page: Page, key: string) => page.locator(`[data-not-connected="${key}"]`)
const keysOf = (page: Page, hook: string) => page.locator(`[${hook}]`).evaluateAll((els, h) => els.map(e => e.getAttribute(h)), hook)

async function asMember(page: Page) {
  await page.getByRole('button', { name: /^Demo switches:/ }).click()
  const panel = page.getByRole('dialog', { name: 'Demo switches' })
  await panel.getByRole('radio', { name: 'Member', exact: true }).click()
  await panel.getByRole('button', { name: 'Close demo switches' }).click()
  await expect(panel).toHaveCount(0)
}

test('Connectors groups its cards: Needs you says what waits and why, then a section per category with the connected ones first', async ({ page }) => {
  await start(page)
  await expect(headings(page)).toHaveText(['Needs you 3', 'Store and shipping 5', 'Money 4', 'Customers 2', 'Marketing 7', 'Team and files 4'])
  // The channel sits with the tools and says what it's for.
  const slack = main(page).locator('[data-channel-row]')
  await expect(slack).toContainText('Slack')
  await expect(slack).not.toContainText('Gets notices from your agent')
  await expect(slack.getByRole('img', { name: 'Connected' })).toBeVisible()
  // The unfinished connect before what only wants a check or a choice.
  expect(await keysOf(page, 'data-needs')).toEqual(['mcp:ledgerline', 'mcp:larkdesk', 'mcp:tidewell'])
  // Every section is open, and a long one folds to its first four.
  const marketing = main(page).getByRole('region', { name: 'Marketing' })
  await expect(marketing.locator('[data-tool-row]')).toHaveCount(7)
  await marketing.getByRole('button', { name: 'Show less, Marketing' }).click()
  await expect(marketing.locator('[data-tool-row]')).toHaveCount(4)
  await marketing.getByRole('button', { name: 'Show all, Marketing' }).click()
  await expect(marketing.locator('[data-tool-row]')).toHaveCount(7)
  // In each section what an Admin connects from here comes before what Inhouse support sets up.
  expect(await keysOf(page, 'data-not-connected')).toEqual([
    'mcp:ledgerline', 'loopreturns', 'shipstation', 'stripe', 'paypal', 'quickbooks', 'zendesk', 'klaviyo', 'mailchimp', 'customerio',
    'triplewhale', 'google-analytics', 'notion', 'linear', 'airtable',
  ])
  await expect(row(page, 'mcp:ledgerline').locator('[data-row-status]')).toHaveText("Didn't connect. The sign-in was refused.")
  await expect(main(page)).not.toContainText('Being connected')
  // Connected alone: everything that has worked, what needs a look among it, and nothing to add.
  await main(page).getByRole('radio', { name: /^Connected/ }).click()
  await expect(headings(page)).toHaveText(['Needs you 2', 'Store and shipping 3', 'Money 1', 'Customers 1', 'Marketing 2', 'Team and files 1'])
  await main(page).getByRole('radio', { name: /^All/ }).click()

  // Try again opens the connect dialog at the connection (the demo's skips the sign-in).
  await row(page, 'mcp:ledgerline').getByRole('button', { name: 'Try again, Ledgerline' }).click()
  await expect(page).toHaveURL(/#\/tools\/connect\/ledgerline$/)
  await page.goBack()
  // The card shows no Remove until its menu is opened; the page has its own.
  await expect(main(page).getByRole('button', { name: /^Remove/ })).toHaveCount(0)
  await row(page, 'mcp:ledgerline').locator('[data-row-main]').click()
  await expect(page).toHaveURL(/#\/tools\/mcp:ledgerline$/)
  await main(page).locator('[data-remove-tool]').click()
  await page.getByRole('dialog').getByRole('button', { name: 'Remove', exact: true }).click()
  await expect(page).toHaveURL(/#\/tools$/)
  await expect(row(page, 'mcp:ledgerline')).toHaveCount(0)
})

test('Connected shows every connector that works by category, with nothing folded and no other heading', async ({ page }) => {
  await start(page)
  await main(page).getByRole('radio', { name: /^Connected/ }).click()
  await expect(headings(page)).toHaveText(['Needs you 2', 'Store and shipping 3', 'Money 1', 'Customers 1', 'Marketing 2', 'Team and files 1'])
  const total = Number((await main(page).getByRole('radio', { name: /^Connected/ }).textContent())!.replace(/\D/g, ''))
  await expect(main(page).locator('[data-tool-row], [data-channel-row]')).toHaveCount(total)
})

test("an unfinished connect is removed from its card's menu, once asked", async ({ page }) => {
  await start(page)
  await row(page, 'mcp:ledgerline').getByRole('button', { name: 'More for Ledgerline' }).click()
  await page.getByRole('menuitem', { name: 'Remove' }).click()
  await page.getByRole('dialog', { name: 'Remove Ledgerline' }).getByRole('button', { name: 'Remove', exact: true }).click()
  await expect(row(page, 'mcp:ledgerline')).toHaveCount(0)
  await expect(headings(page).first()).toHaveText('Needs you 2')
})

test('a picked category shows its own section alone, and the menu counts each', async ({ page }) => {
  await start(page)
  await main(page).getByRole('button', { name: 'All categories' }).click()
  const menu = page.getByRole('menu')
  await expect(menu.getByRole('menuitemradio')).toHaveText([/^All categories.*25$/, /^Store and shipping5$/, /^Money5$/, /^Customers4$/, /^Marketing7$/, /^Team and files4$/])
  await menu.getByRole('menuitemradio', { name: /^Marketing/ }).click()
  // Every one of them, never folded.
  await expect(headings(page)).toHaveText(['Marketing 7'])
  await expect(main(page).locator('[data-tool-row]')).toHaveCount(7)
  // A press while the menu is still fading out only closes it.
  await expect(menu).toHaveCount(0)
  await main(page).getByRole('button', { name: 'Marketing', exact: true }).click()
  await page.getByRole('menuitemradio', { name: /^All categories/ }).click()
  await expect(headings(page)).toHaveCount(6)
})

test("a card's check gives way to its menu under the pointer and with focus inside, and Pause access works from there", async ({ page }) => {
  await start(page)
  const xero = main(page).locator('[data-tool-row]').filter({ has: page.getByRole('button', { name: 'Xero', exact: true }) })
  const more = xero.getByRole('button', { name: 'More for Xero' })
  const shown = () => more.evaluate(e => getComputedStyle(e.parentElement!).opacity)
  await expect.poll(shown).toBe('0')
  await xero.hover()
  await expect.poll(shown).toBe('1')
  await page.mouse.move(0, 0)
  await expect.poll(shown).toBe('0')
  await more.focus()
  await expect.poll(shown).toBe('1')
  await page.keyboard.press('Enter')
  await page.getByRole('menuitem', { name: 'Pause access' }).click()
  await expect(xero.locator('[data-row-status]')).toHaveText('Paused')
  await expect(page.getByRole('menu')).toHaveCount(0)
  await more.click()
  await page.getByRole('menuitem', { name: 'Resume access' }).click()
  await expect(xero.getByRole('img', { name: 'Connected' })).toHaveCount(1)
})

test('a card with nothing to press says who connects it, and when', async ({ page }) => {
  await start(page)
  await expect(row(page, 'klaviyo')).toContainText('Live by Nov 20')
  await row(page, 'klaviyo').click()
  const dialog = page.getByRole('dialog', { name: 'Klaviyo' })
  await expect(dialog).toContainText('Inhouse support is setting this up. It goes live by Friday, November 20.')
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(row(page, 'klaviyo').getByRole('button', { name: 'Klaviyo', exact: true })).toBeFocused()
  await expect(row(page, 'zendesk')).toContainText('On request')
  await row(page, 'zendesk').click()
  await expect(page.getByRole('dialog', { name: 'Zendesk' })).toContainText('Inhouse support sets this one up for you')
})

test('the search filters both sections, and a section with nothing left has no heading', async ({ page }) => {
  await start(page)
  const search = page.getByRole('searchbox', { name: 'Search connectors' })
  await search.fill('ledger')
  await expect(headings(page)).toHaveText(['Needs you 1'])
  await expect(page.locator('[data-not-connected]')).toHaveCount(1)
  await search.fill('lark')
  await expect(headings(page)).toHaveText(['Needs you 1'])
  await expect(page.locator('[data-mcp-row="mcp:larkdesk"]')).toBeVisible()
  // A description matches, though a card that needs something shows that instead.
  await search.fill('helpdesk')
  await expect(headings(page)).toHaveText(['Needs you 1'])
  await expect(page.locator('[data-mcp-row="mcp:larkdesk"]')).toBeVisible()
  await search.fill('nothing like it')
  await expect(headings(page)).toHaveCount(0)
  await expect(main(page)).toContainText('Nothing matches "nothing like it"')
})

test('a Member reads where each tool stands, with nothing to press', async ({ page }) => {
  await start(page)
  await asMember(page)
  // A Member reads the same status and reason, with no Try again.
  await expect(row(page, 'mcp:ledgerline').locator('[data-row-status]')).toHaveText("Didn't connect. The sign-in was refused.")
  await expect(page.locator('[data-not-connected] button').filter({ hasText: /Sign in|Add API key|Finish|Review|Try again/ })).toHaveCount(0)
  await expect(main(page).getByRole('button', { name: /^(Connect|Remove|Try again|Review|Choose), |^More for / })).toHaveCount(0)
  await expect(headings(page).first()).toHaveText('Need an admin 3')
  await row(page, 'mcp:ledgerline').locator('[data-row-main]').click()
  await expect(page).toHaveURL(/#\/tools\/mcp:ledgerline$/)
})

test("the list fits at 1100px: no sideways scroll, no clipped word, an unfinished row's buttons beside its name", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 900 })
  await start(page)
  await expect(headings(page)).toHaveText([/^Needs you/, /^Store and shipping/, /^Money/, /^Customers/, /^Marketing/, /^Team and files/])
  await settleAnimations(page)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
  // A line on what a tool is for may be cut with an ellipsis; a name, a status or what's wrong never is.
  const clipped = await page.locator('[data-not-connected] *, [data-tool-row] *, [data-channel-row] *').evaluateAll(els => els
    .filter(el => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'visible')
    .filter(el => el.matches('[data-card-open], [data-card-open] *, [data-row-status], [data-needs] *') || getComputedStyle(el).textOverflow !== 'ellipsis')
    .map(el => (el.textContent ?? '').slice(0, 40)))
  expect(clipped).toEqual([])
  // Try again sits beside the name and its line, not wrapped under them.
  const ledgerline = row(page, 'mcp:ledgerline')
  const name = (await ledgerline.locator('[data-row-main]').boundingBox())!
  const line = (await ledgerline.locator('[data-row-status]').boundingBox())!
  const button = (await ledgerline.getByRole('button', { name: 'Try again, Ledgerline' }).boundingBox())!
  expect(button.x).toBeGreaterThan(name.x + name.width)
  expect(button.y).toBeLessThan(line.y + line.height)
  await page.screenshot({ path: test.info().outputPath('tools-list-1100.png'), fullPage: true })
})

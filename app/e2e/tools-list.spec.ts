// The Connectors list in the demo: three sections, Needs you (what waits for a person), Connected (the tools that work, with
// the Slack channel among them) and Not connected (a tool being set up, the tools offered). The rules behind each card are
// src/screens/tools/list.test.ts; the removal itself, on the real Worker, is e2e/real/tool-page-ui.spec.ts. It would fail if:
//  - another heading came back (Channels, Being connected, Add a tool), or a heading showed over nothing;
//  - the Slack channel row read like the Slack tool, or an unfinished connection said "Being connected";
//  - an Admin's unfinished row had no way on (Continue to its connect dialog, Remove behind a question), or a Member got a button;
//  - the search left one section unfiltered;
//  - the list scrolled sideways or clipped a word at 1100 px, or an unfinished card's buttons wrapped under its name.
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

test('Connectors has three sections: Needs you says what waits and why, Connected holds the Slack channel beside the tools, Not connected offers the rest', async ({ page }) => {
  await start(page)
  await expect(headings(page)).toHaveText(['Needs you 3', 'Connected 8', 'Not connected 14'])
  // The channel sits with the tools and says what it's for.
  const slack = main(page).locator('[data-channel-row]')
  await expect(slack).toContainText('Slack')
  await expect(slack).not.toContainText('Gets notices from your agent')
  await expect(slack.getByRole('img', { name: 'Connected' })).toBeVisible()
  // The unfinished connect before what only wants a check or a choice.
  expect(await keysOf(page, 'data-needs')).toEqual(['mcp:ledgerline', 'mcp:larkdesk', 'mcp:tidewell'])
  // Being set up first, then what's offered (by name): the built-in catalog and every open catalog connector.
  expect(await keysOf(page, 'data-not-connected')).toEqual([
    'mcp:ledgerline', 'klaviyo', 'airtable', 'customerio', 'google-analytics', 'linear', 'loopreturns', 'mailchimp', 'notion', 'paypal',
    'quickbooks', 'shipstation', 'stripe', 'triplewhale', 'zendesk',
  ])
  await expect(row(page, 'mcp:ledgerline').locator('[data-row-status]')).toHaveText("Didn't connect. The tool's login server refused the sign-in.")
  await expect(main(page)).not.toContainText('Being connected')
  // Connected alone: everything that has worked, what needs a look among it, and nothing to add.
  await main(page).getByRole('radio', { name: /^Connected/ }).click()
  await expect(headings(page)).toHaveText(['Needs you 2', 'Connected 8'])
  await main(page).getByRole('radio', { name: /^All/ }).click()

  // Continue opens the connect dialog at the connection (the demo's skips the sign-in).
  await row(page, 'mcp:ledgerline').getByRole('button', { name: 'Try again, Ledgerline' }).click()
  await expect(page).toHaveURL(/#\/tools\/connect\/ledgerline$/)
  await page.goBack()
  // Remove asks first; Cancel keeps it.
  await row(page, 'mcp:ledgerline').getByRole('button', { name: 'Remove, Ledgerline' }).click()
  const ask = page.getByRole('dialog')
  await expect(ask).toContainText('Remove Ledgerline?')
  await ask.getByRole('button', { name: 'Cancel' }).click()
  await expect(ask).toHaveCount(0)
  await expect(row(page, 'mcp:ledgerline')).toBeVisible()
  // Confirmed, it's gone from the list, as the hub's route 171 does it (the demo removes sample tools too).
  await row(page, 'mcp:ledgerline').getByRole('button', { name: 'Remove, Ledgerline' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Remove', exact: true }).click()
  await expect(row(page, 'mcp:ledgerline')).toHaveCount(0)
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
  await expect(row(page, 'mcp:ledgerline').locator('[data-row-status]')).toHaveText("Didn't connect. The tool's login server refused the sign-in.")
  await expect(page.locator('[data-not-connected] button').filter({ hasText: /Continue|Review|Try again/ })).toHaveCount(0)
  await expect(main(page).getByRole('button', { name: /^(Connect|Remove|Try again|Review the change), / })).toHaveCount(0)
  await expect(headings(page).first()).toHaveText('Need an admin 3')
  await row(page, 'mcp:ledgerline').locator('[data-row-main]').click()
  await expect(page).toHaveURL(/#\/tools\/mcp:ledgerline$/)
})

test("the list fits at 1100px: no sideways scroll, no clipped word, an unfinished row's buttons beside its name", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 900 })
  await start(page)
  await expect(headings(page)).toHaveText([/^Needs you/, /^Connected/, /^Not connected/])
  await settleAnimations(page)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
  const clipped = await page.locator('[data-not-connected] *, [data-tool-row] *, [data-channel-row] *').evaluateAll(els => els
    .filter(el => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'visible')
    .map(el => (el.textContent ?? '').slice(0, 40)))
  expect(clipped).toEqual([])
  // Try again and Remove sit beside the name and its line, not wrapped under them.
  const ledgerline = row(page, 'mcp:ledgerline')
  const name = (await ledgerline.locator('[data-row-main]').boundingBox())!
  const line = (await ledgerline.locator('[data-row-status]').boundingBox())!
  for (const label of ['Try again, Ledgerline', 'Remove, Ledgerline']) {
    const b = (await ledgerline.getByRole('button', { name: label }).boundingBox())!
    expect(b.x, label).toBeGreaterThan(name.x + name.width)
    expect(b.y, label).toBeLessThan(line.y + line.height)
  }
  await page.screenshot({ path: test.info().outputPath('tools-list-1100.png'), fullPage: true })
})

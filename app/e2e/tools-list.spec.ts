// The Tools list in the demo: two sections, Connected (the tools that have worked, with the Slack channel among them) and Not
// connected (a connect left unfinished, a tool being set up, the tools offered), and nothing else. The rules behind each row are
// src/screens/tools/list.test.ts; the removal itself, on the real Worker, is e2e/real/tool-page-ui.spec.ts. It would fail if:
//  - a third heading came back (Channels, Being connected, Add a tool), or a heading showed over nothing;
//  - the Slack channel row read like the Slack tool, or an unfinished connection said "Being connected";
//  - an Admin's unfinished row had no way on (Continue to its connect dialog, Remove behind a question), or a Member got a button;
//  - the search left one section unfiltered;
//  - the list scrolled sideways or clipped a word at 1440 or 1100 px, or an unfinished row's buttons wrapped under its name.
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

async function asMember(page: Page) {
  await page.getByRole('button', { name: /^Demo switches:/ }).click()
  const panel = page.getByRole('dialog', { name: 'Demo switches' })
  await panel.getByRole('radio', { name: 'Member', exact: true }).click()
  await panel.getByRole('button', { name: 'Close demo switches' }).click()
  await expect(panel).toHaveCount(0)
}

test('Tools has two sections: Connected holds the Slack channel beside the tools, Not connected says where each one stands', async ({ page }) => {
  await start(page)
  await expect(headings(page)).toHaveText([/^Connected/, /^Not connected/])
  // The channel sits with the tools; its row shows only its name and status.
  const slack = main(page).locator('[data-channel-row]')
  await expect(slack).toContainText('Slack')
  await expect(slack).not.toContainText('Talk to your agent and get notices')
  // The count is the tools only (the composer's), not the channel row.
  await expect(headings(page).first()).toHaveText('Connected · 8')
  await expect(slack).toContainText('Connected Nov 2')
  // Unfinished first (by name), then what's offered (by name): the built-in catalog and every open catalog connector.
  const keys = await page.locator('[data-not-connected]').evaluateAll(els => els.map(e => e.getAttribute('data-not-connected')))
  expect(keys).toEqual([
    'klaviyo', 'mcp:ledgerline', 'airtable', 'customerio', 'google-analytics', 'higgsfield', 'linear', 'loopreturns', 'mailchimp', 'notion', 'paypal',
    'quickbooks', 'shipstation', 'stripe', 'triplewhale', 'zendesk',
  ])
  await expect(row(page, 'mcp:ledgerline').locator('[data-row-status]')).toHaveText("Didn't connect · The tool's login server refused the sign-in.")
  await expect(main(page)).not.toContainText('Being connected')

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
  const search = page.getByRole('searchbox', { name: 'Search tools' })
  await search.fill('ledger')
  await expect(headings(page)).toHaveText([/^Not connected/])
  await expect(page.locator('[data-not-connected]')).toHaveCount(1)
  await search.fill('lark')
  await expect(headings(page)).toHaveText(['Connected · 1'])
  await expect(page.locator('[data-mcp-row="mcp:larkdesk"]')).toBeVisible()
  // A description still matches, though the row no longer shows it.
  await search.fill('helpdesk')
  await expect(headings(page)).toHaveText(['Connected · 1'])
  await expect(page.locator('[data-mcp-row="mcp:larkdesk"]')).toBeVisible()
  await search.fill('nothing like it')
  await expect(headings(page)).toHaveCount(0)
  await expect(main(page)).toContainText('No tools match "nothing like it".')
})

test('a Member reads where each tool stands, with nothing to press', async ({ page }) => {
  await start(page)
  await asMember(page)
  // A Member reads the same status and reason, with no Try again.
  await expect(row(page, 'mcp:ledgerline').locator('[data-row-status]')).toHaveText("Didn't connect · The tool's login server refused the sign-in.")
  await expect(page.locator('[data-not-connected] button').filter({ hasText: /Continue|Remove|Review|Connect|Try again/ })).toHaveCount(0)
  await row(page, 'mcp:ledgerline').click()
  await expect(page).toHaveURL(/#\/tools\/mcp:ledgerline$/)
})

for (const width of [1440, 1100]) {
  test(`the list fits at ${width}px: no sideways scroll, no clipped word, an unfinished row's buttons beside its name`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await start(page)
    await expect(headings(page)).toHaveText([/^Connected/, /^Not connected/])
    await settleAnimations(page)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
    const clipped = await page.locator('[data-not-connected] *, [data-tool-row] *, [data-channel-row] *').evaluateAll(els => els
      .filter(el => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'visible')
      .map(el => (el.textContent ?? '').slice(0, 40)))
    expect(clipped).toEqual([])
    // Try again and Remove sit on the name's line, not wrapped under it (which would leave a band beside the next cell).
    const ledgerline = row(page, 'mcp:ledgerline')
    const name = (await ledgerline.locator('[data-row-main]').boundingBox())!
    for (const label of ['Try again, Ledgerline', 'Remove, Ledgerline']) {
      const b = (await ledgerline.getByRole('button', { name: label }).boundingBox())!
      expect(b.y + b.height / 2, label).toBeGreaterThan(name.y)
      expect(b.y + b.height / 2, label).toBeLessThan(name.y + name.height)
    }
    await page.screenshot({ path: test.info().outputPath(`tools-list-${width}.png`), fullPage: true })
  })
}

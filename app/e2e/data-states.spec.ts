// PR 3, data states and what flows from them (H10, M16, M17, M39, D6): First day and Loading open every page without a
// crash, a console error or another state's data (the demo has no stages since decision A13); pausing and disconnecting
// a tool change the Tools count, the tool page and the composer alike; a $50 cap shows the banner without changing what
// was spent; Slack is a connected channel. Screenshots of each state go to the report.
import { expect, fxFor, test } from './support/fx.js'
import type { Page } from '@playwright/test'
import { settleAnimations } from './support/settle-animations.js'

async function start(page: Page, scenario: string, hash: string) {
  await fxFor(page, undefined).seed({ scenario })
  await page.goto('/?demo' + hash)
}

const shot = async (page: Page, name: string) => { await settleAnimations(page); await page.screenshot({ path: test.info().outputPath(`${name}.png`) }) }
const side = (page: Page) => page.getByRole('complementary', { name: 'Sidebar' })
const go = (page: Page, h: string) => page.evaluate(x => { location.hash = x }, h)
/** Collects every console error and uncaught exception from now on. */
function errorsOf(page: Page): string[] {
  const out: string[] = []
  page.on('console', m => { if (m.type() === 'error') out.push(m.text()) })
  page.on('pageerror', e => out.push(e.message))
  return out
}

const PAGES = ['#/today', '#/library', '#/chats', '#/chats/all', '#/approvals', '#/routines', '#/activity', '#/tools', '#/tools/shopify', '#/skills', '#/usage',
  '#/settings/you-general', '#/settings/team-spend', '#/settings/team-audit', '#/settings/team-memory']

for (const scenario of ['First day', 'Loading']) {
  {
    test(`${scenario}: every page opens without a crash, a console error or another state's data`, async ({ page }) => {
      const errors = errorsOf(page)
      await start(page, scenario, '#/today')
      await expect(page.getByRole('button', { name: `Demo switches: ${scenario}` })).toBeVisible()
      for (const hash of PAGES) {
        await go(page, hash)
        await expect(page.locator('main')).toBeVisible()
        await expect(page.getByText('Something went wrong.'), hash).toHaveCount(0)
        // Nothing found, asked or spent yet: no chats in the sidebar, no files, no money spent.
        await expect(side(page).locator('[data-chat-row]'), hash).toHaveCount(0)
        // While the chats are read (Loading) Recent tasks holds quiet rows where they will be; on day one it has none.
        await expect(side(page).locator('[data-chat-skeleton]'), hash).toHaveCount(scenario === 'Loading' ? 6 : 0)
        if (hash === '#/library') await expect(page.locator('[data-file-id]')).toHaveCount(0)
        if (hash === '#/usage') await expect(page.locator('main')).toContainText('$0.00')
        if (hash === '#/chats') await expect(page.getByRole('heading', { name: 'What should we work on today?' })).toBeVisible()
        // U-03: while the chats are read (Loading) the list shows its skeleton, not "No chats yet".
        if (hash === '#/chats/all') await expect(scenario === 'Loading' ? page.locator('main [data-list-loading]') : page.getByText('No tasks yet', { exact: true })).toBeVisible()
        if (hash === '#/activity') await expect(page.locator('button[data-activity-row]')).toHaveCount(0)
      }
      await go(page, '#/today')
      if (scenario === 'First day') await expect(page.locator('[data-setup]')).toContainText('2 steps left') // the sample team is already there, so Invite your team is done
      else await expect(page.locator('[data-scene=loading] [data-list-loading]')).toHaveText('Loading') // the dimmed cards while the lists are read
      await shot(page, `${scenario === 'First day' ? 'first-day' : 'loading'}-today`)
      expect(errors, errors.join('\n')).toEqual([])
    })
  }
}

const toolsCount = (page: Page) => page.getByRole('heading', { name: /^Connected/ })
const toolRow = (page: Page, name: string) => page.locator('[data-tool-row]').filter({ hasText: name })
const ability = (page: Page, key: string) => page.locator(`[data-ability="${key}"]`)
const composerTools = (page: Page) => page.getByRole('button', { name: /^Tools read in this task:/ })

test('Tools: pausing a tool and a disconnected tool change the count, the tool page and the composer alike', async ({ page }) => {
  await start(page, 'Normal', '#/tools/shopify')
  await page.getByRole('button', { name: 'Pause access' }).click()
  // The tool page: paused, its reads say so and its changes keep the limits an admin set, no suggested questions.
  await expect(page.locator('main')).toContainText('Access paused')
  await page.getByRole('main').getByRole('tab', { name: 'Permissions', exact: true }).click()
  await expect(ability(page, 'orders_search')).toContainText('Paused')
  await expect(ability(page, 'shopify.order.tag_add')).toContainText('Up to')
  await page.getByRole('main').getByRole('tab', { name: 'Overview', exact: true }).click()
  await expect(page.locator('[data-tool-example]')).toHaveCount(0)
  await shot(page, 'tool-paused-page')
  // Tools: eight of nine read now (Larkdesk, Tidewell and Higgsfield, connected by address, are three of them), Shopify's row says paused.
  await go(page, '#/tools')
  await expect(toolsCount(page)).toContainText('8 of 9')
  await expect(toolRow(page, 'Shopify')).toContainText('Access paused')
  // The composer: Shopify isn't among the tools read; it is the one tool that needs attention (its menu says why).
  await side(page).getByRole('button', { name: 'New Task' }).click()
  await expect(composerTools(page)).toHaveAccessibleName(/1 needs attention$/)
  await expect(composerTools(page)).not.toHaveAccessibleName(/Shopify/)
  await expect(page.locator('main')).not.toContainText('I can work in Shopify')
  await composerTools(page).click()
  await expect(page.getByRole('menu').locator('[data-attention-row="shopify"]')).toContainText('Paused by Sam on Nov 16')
  await page.keyboard.press('Escape')
  await shot(page, 'tool-paused-composer')
})

test('Tools: a disconnected tool reads as off on its page, in the count and in the composer', async ({ page }) => {
  await start(page, 'Tool disconnected', '#/tools/gorgias')
  await expect(page.locator('main')).toContainText('Disconnected · login expired at 5:41 AM')
  await expect(ability(page, 'read')).toContainText('Off')
  // Gorgias has no write operation, so its page offers no drafts at all (#654: only Shopify and Slack act).
  await expect(ability(page, 'draft')).toHaveCount(0)
  await expect(page.locator('main')).not.toContainText('Today, 6:00 AM')
  await expect(page.locator('[data-tool-example]')).toHaveCount(0)
  await shot(page, 'tool-disconnected-page')
  await go(page, '#/tools')
  await expect(toolsCount(page)).toContainText('5 of 6')
  await expect(toolRow(page, 'Gorgias')).toContainText('Needs reconnecting')
  await go(page, '#/chats/new')
  await expect(composerTools(page)).toHaveAccessibleName(/1 needs attention$/)
  await expect(composerTools(page)).not.toHaveAccessibleName(/Gorgias/)
})

test('First day: a tool being connected shows when it connects, as Today says, never an old connect date', async ({ page }) => {
  await start(page, 'First day', '#/today')
  // Today's setup list is the source: Shopify today, Amazon and ShipBob tomorrow, the rest this week.
  await expect(page.locator('main')).toContainText('Connecting today')
  await go(page, '#/tools')
  await expect(toolRow(page, 'Shopify')).toContainText('Connecting today')
  await expect(toolRow(page, 'Amazon')).toContainText('Tomorrow')
  await expect(toolRow(page, 'Meta Ads')).toContainText('This week')
  await expect(page.locator('main')).not.toContainText(/\bNov (2|9|11|12|13)\b/)
  await shot(page, 'first-day-tools')
  await go(page, '#/tools/shopify')
  await expect(page.locator('main')).toContainText('Being connected')
  await expect(page.locator('main dt', { hasText: /^Connected$/ }).locator('xpath=..')).toContainText('Not yet')
  await expect(page.locator('main')).not.toContainText(/\bNov 2\b/)
  await shot(page, 'first-day-tool-page')
  // No chats yet: no Recent chats heading over an empty list.
  await expect(side(page).getByText('Recent tasks')).toHaveCount(0)
  await expect(side(page).getByRole('button', { name: 'See all' })).toHaveCount(0)
})

test('First day: one task in Recent tasks has See all under it and the account row at the foot of the sidebar', async ({ page }) => {
  await start(page, 'First day', '#/today')
  await side(page).getByRole('button', { name: 'New Task' }).click()
  await page.getByRole('textbox', { name: 'Message Inhouse' }).fill('Where is order 4821?')
  await page.keyboard.press('Enter')
  const rows = side(page).getByRole('group', { name: 'Recent tasks' }).locator('[data-chat-row]')
  await expect(rows).toHaveCount(1)
  const row = (await rows.boundingBox())!
  const seeAll = (await side(page).getByRole('button', { name: 'See all' }).boundingBox())!
  // See all sits right under the one row, on its titles' line.
  expect(seeAll.y).toBeGreaterThanOrEqual(row.y + row.height)
  expect(seeAll.y - (row.y + row.height)).toBeLessThan(8)
  // The empty room is between the list and the account row, which keeps to the sidebar's foot.
  const aside = (await side(page).boundingBox())!
  const account = (await side(page).getByRole('button', { name: /account and settings/i }).boundingBox())!
  expect(aside.y + aside.height - (account.y + account.height)).toBeLessThan(24)
  await shot(page, 'first-day-one-chat-sidebar')
})

test('A $50 cap shows the cap banner and never changes what was spent', async ({ page }) => {
  await start(page, 'Normal', '#/usage')
  await expect(page.locator('main')).toContainText('$78.40')
  await expect(page.getByText('Spending limit reached.')).toHaveCount(0)
  await go(page, '#/settings/team-spend')
  const cap = page.getByRole('textbox', { name: 'Monthly spending limit' })
  await cap.fill('$50')
  await cap.press('Enter')
  await expect(cap).toHaveValue('$50')
  await go(page, '#/today')
  await expect(page.getByRole('alert')).toContainText('Spending limit reached.')
  await expect(page.getByRole('alert')).toContainText('$78.40 of $50')
  await go(page, '#/usage')
  // Spend, the cost per conversation and the peak day are what was spent; only "reached" moves with the cap.
  await expect(page.locator('main')).toContainText('$78.40 of $50')
  await expect(page.locator('main')).toContainText('Spending limit reached with')
  await expect(page.locator('main')).toContainText('$0.19')
  await shot(page, 'cap-50-usage')
})

test('Slack is a connected channel', async ({ page }) => {
  await start(page, 'Normal', '#/tools')
  const slack = page.locator('[data-channel-row]').filter({ hasText: 'Slack' })
  await expect(slack.getByText('On', { exact: true })).toBeVisible()
  // A channel, not a tool the agent reads: its own row under Connected, never a tool row too.
  await expect(page.locator('[data-tool-row]').filter({ hasText: 'Slack' })).toHaveCount(0)
  await expect(page.locator('main').getByText('Slack', { exact: true })).toHaveCount(1)
  await shot(page, 'slack-act')
})

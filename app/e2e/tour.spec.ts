// Visual tour: every page, scenario and pop-up, one screenshot each (the demo has no stages since decision A13).
// Assertions are light; the screenshots are the artifact reviewed by eye.
import { expect, test, type Fx, type Theme } from './support/fx.js'
import type { Page } from '@playwright/test'
import { atRest } from './states.js'

// TOUR_THEME=dark captures the same tour in dark mode.
const THEME = process.env.TOUR_THEME ?? ''

async function open(page: Page, fx: Fx, scenario: string, hash: string) {
  await fx.seed({ scenario, ...(THEME ? { theme: THEME as Theme } : {}), demo: { ambient: 'Always' }, once: false })
  await page.goto('/?demo' + hash)
  await expect(page.locator('main')).toBeVisible() // the page drew (some tour pages are chats, with no h1)
  await atRest(page)
}
const shot = (page: Page, name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage: true })

const PAGES: [string, string, string][] = [
  ['Normal', '#/today', '3 things need you today.'],
  ['Normal', '#/approvals', 'Waiting on your team'],
  ['Normal', '#/chats/order-tags', 'Post to #ops-alerts in Slack'],
  ['Normal', '#/activity', 'Activity'],
  ['Normal', '#/routines', 'Routines'],
  ['Normal', '#/tools', 'Being connected'],
  ['Normal', '#/tools/shopify', 'What your Inhouse agent can do with Shopify'],
  ['Tool disconnected', '#/tools/gorgias', 'Disconnected'],
  ['Normal', '#/skills', 'Suggested for Shopify brands'],
  ['Normal', '#/usage', 'Breakdown'],
  ['Cap reached', '#/usage', '$250.00'],
  ['Normal', '#/settings/you-general', 'Profile'],
  ['Normal', '#/settings/you-permissions', 'Done without asking'],
  ['Normal', '#/settings/team-memory', 'Suppliers'],
  ['Normal', '#/settings/team-audit', 'Audit log'],
  ['Normal', '#/settings/team-data', 'Where your data stays'],
  ['First day', '#/today', "Let's get your agent ready."],
  ['Setup hidden', '#/today', 'Finish setup'],
  ['Quiet day', '#/today', "You're all caught up."],
  ['Check failed', '#/today', "Your store wasn't checked today."],
  ['Loading', '#/today', 'Reading your tools'],
  ['Cap reached', '#/today', 'Spending cap reached.'],
]

for (const [scenario, hash, text] of PAGES) {
  test(`${scenario} · ${hash}`, async ({ fx, page }) => {
    await open(page, fx, scenario, hash)
    await expect(page.getByText(text, { exact: false }).first()).toBeVisible()
    await shot(page, `${scenario}-${hash.replace(/[#/]+/g, '-')}`.replace(/\s+/g, '_'))
  })
}

test('Pop-ups: notifications, account menu, team window, empty chat', async ({ fx, page }) => {
  await open(page, fx, 'Normal', '#/today')
  await page.getByRole('button', { name: 'Notifications' }).click()
  await expect(page.getByText('Mark all as read')).toBeVisible()
  await shot(page, 'pop-notifications')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Settings' }).click()
  await expect(page.getByRole('menu').getByText('sam@northline.example', { exact: true })).toBeVisible()
  await expect(page.getByRole('menu').getByText('Admin', { exact: true })).toBeVisible()
  await shot(page, 'pop-account')
  await page.getByRole('menuitem', { name: /^Your Inhouse team/ }).click()
  await expect(page.getByRole('dialog', { name: 'Your Inhouse team' })).toBeVisible()
  await shot(page, 'pop-team')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'New chat' }).click()
  await expect(page.getByText('What should we look into?')).toBeVisible()
  await shot(page, 'chat-empty')
})

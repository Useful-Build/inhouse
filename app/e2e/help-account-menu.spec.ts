// Help and guides and the account menu's other items, at 1440. Help shows one guide at a time and ends with where to
// write, as plain text. The account menu has no team entry and ends with Inhouse support's address; Usage, Your
// settings and Team settings open their pages. (Help's keyboard path is in overlays-keyboard.spec.ts, its focus return in
// cross-screen.spec.ts, Sign out in sample-data.spec.ts.)
import { expect, fxFor, test } from './support/fx.js'
import type { Page } from '@playwright/test'

async function start(page: Page, hash: string) {
  await fxFor(page, undefined).seed({})
  await page.goto('/?demo' + hash)
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
}

const side = (page: Page) => page.getByRole('complementary', { name: 'Sidebar' })
const help = (page: Page) => page.getByRole('dialog', { name: 'Help and guides' })

async function accountItem(page: Page, name: string | RegExp) {
  const menu = page.getByRole('menu', { name: 'Account' })
  // A click on the trigger while the last menu is still closing is lost, so wait for it to be gone first.
  await expect(menu).toHaveCount(0)
  await side(page).getByRole('button', { name: /account and settings/i }).click()
  await expect(menu).toBeVisible()
  await menu.getByRole('menuitem', typeof name === 'string' ? { name, exact: true } : { name }).click()
}

test('Help: one guide open at a time, and the support line names Inhouse support as plain text', async ({ page }) => {
  await start(page, '#/today')
  await accountItem(page, 'Help and guides')
  await expect(help(page)).toBeVisible()
  await expect(help(page).locator('button[aria-expanded]')).toHaveCount(6)

  // Opening a guide shows its text; opening another closes the first.
  const approvals = help(page).getByRole('button', { name: 'How approvals work' })
  const rule = help(page).getByRole('button', { name: 'Teach a rule' })
  await approvals.click()
  await expect(approvals).toHaveAttribute('aria-expanded', 'true')
  await expect(help(page)).toContainText('never spends money or messages a customer on its own')
  await rule.click()
  await expect(rule).toHaveAttribute('aria-expanded', 'true')
  await expect(approvals).toHaveAttribute('aria-expanded', 'false')
  await expect(help(page)).toContainText('Tell your Inhouse agent once, in a task.')
  await expect(help(page)).not.toContainText('never spends money or messages a customer on its own')
  // And the open one closes again.
  await rule.click()
  await expect(rule).toHaveAttribute('aria-expanded', 'false')

  // Where to write when Help doesn't answer it: plain text, no button that sends anything.
  await expect(help(page).locator('[data-support-line]')).toHaveText("Can't find it? Write to Inhouse support at wasim@usefulbuild.com.")
  await expect(help(page).getByRole('button', { name: 'Ask the team' })).toHaveCount(0)
})

test('Account menu: no team entry, Inhouse support\'s address as plain text; Usage, Your settings and Team settings open their pages', async ({ page }) => {
  await start(page, '#/today')
  // No team entry and no Report a bug or Send feedback items: the menu ends with Inhouse support's address, as plain text.
  await side(page).getByRole('button', { name: /account and settings/i }).click()
  const menu = page.getByRole('menu', { name: 'Account' })
  await expect(menu).toBeVisible()
  for (const name of [/Inhouse team/, /Report a bug/, /Send feedback/]) await expect(menu.getByRole('menuitem', { name })).toHaveCount(0)
  await expect(menu.locator('[data-support-line]')).toHaveText('Inhouse support · wasim@usefulbuild.com')
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)

  // Usage lives in the account menu, and the account row shows selected there.
  await accountItem(page, 'Usage')
  await expect(page.getByRole('heading', { level: 1, name: 'Usage' })).toBeVisible()
  await expect(page).toHaveURL(/#\/usage$/)
  await expect(side(page).getByRole('button', { name: /account and settings/i })).toHaveAttribute('aria-current', 'page')

  // Activity too, now that Approvals holds only what waits.
  await accountItem(page, 'Activity')
  await expect(page.getByRole('heading', { level: 1, name: 'Activity' })).toBeVisible()
  await expect(page).toHaveURL(/#\/activity$/)
  await expect(side(page).getByRole('button', { name: /account and settings/i })).toHaveAttribute('aria-current', 'page')

  await accountItem(page, 'Your settings')
  await expect(page.getByRole('heading', { level: 1, name: 'General', exact: true })).toBeVisible()
  await expect(page).toHaveURL(/#\/settings\/you-general$/)
  // Stage and plan, where Team settings opened in the demo, left with its stages (decision A13): the first team page now.
  await accountItem(page, 'Team settings')
  await expect(page.getByRole('heading', { level: 1, name: 'Inhouse agent', exact: true })).toBeVisible()
  await expect(page).toHaveURL(/#\/settings\/team-agent$/)
})

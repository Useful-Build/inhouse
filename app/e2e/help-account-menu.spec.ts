// Help and guides and the account menu's other items, at 1440. Help shows one guide at a time and ends with where to
// write, as plain text. The account menu's Contact support copies Inhouse support's address, its Theme changes the look
// in place, an Admin invites from it, and Usage, Activity
// and its one Settings item open their pages. (Help's keyboard path is in overlays-keyboard.spec.ts, its focus return in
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
})

test('Account menu: no team entry, Inhouse support\'s address as plain text; Usage, Activity and the one Settings item open their pages', async ({ page }) => {
  await start(page, '#/today')
  // Contact support shows Inhouse support's address.
  await side(page).getByRole('button', { name: /account and settings/i }).click()
  const menu = page.getByRole('menu', { name: 'Account' })
  await expect(menu).toBeVisible()
  await expect(menu.getByRole('menuitem', { name: /settings/i })).toHaveText([/Settings$/])
  await expect(menu.locator('[data-support-line]')).toContainText('Contact supportwasim@usefulbuild.com')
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

  await accountItem(page, 'Settings')
  await expect(page.getByRole('heading', { level: 1, name: 'Account', exact: true })).toBeVisible()
  await expect(page).toHaveURL(/#\/settings\/you-general$/)
})

test('Account menu: Contact support copies the address, Theme changes the look and keeps the menu open, Invite a member opens over Members', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await start(page, '#/today')
  await accountItem(page, /Contact support/)
  await expect(page.getByText('Support email copied')).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('wasim@usefulbuild.com')

  const menu = page.getByRole('menu', { name: 'Account' })
  const account = side(page).getByRole('button', { name: /account and settings/i })
  await expect(menu).toHaveCount(0)
  await account.click()
  await menu.getByRole('menuitemradio', { name: 'Dark' }).click()
  await expect(page.locator('html')).toHaveClass(/(^| )dark( |$)/)
  await expect(menu.getByRole('menuitemradio', { name: 'Dark' })).toBeChecked()
  // The address shows whole at the menu's width.
  await expect.poll(() => menu.locator('[data-support-line]').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)

  await menu.getByRole('menuitem', { name: 'Invite a member' }).click()
  const invite = page.getByRole('dialog', { name: 'Invite someone' })
  await expect(invite.getByRole('textbox', { name: 'Name', exact: true })).toBeFocused()
  await expect(page).toHaveURL(/#\/settings\/team-members$/)
  await page.keyboard.press('Escape')
  await expect(invite).toHaveCount(0)
  await expect(page.getByRole('heading', { level: 1, name: 'Members' })).toBeVisible()
  await expect(account).toBeFocused()
})

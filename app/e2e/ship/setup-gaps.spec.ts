// Ship spec for the setup project: the feature-map coverage it added (Notifications, Memory, Inhouse agent, Data and
// access, Audit log, Help). Recorded at 1440x900 and 390x844. Every page is opened through the UI, as a person would.
// On a phone the team pages read as text (their selects and fields are hidden) and Settings opens through a menu.
import { expect, test, type Fx } from '../support/fx.js'
import type { Page } from '@playwright/test'

const phone = () => test.info().project.name === 'ship-phone'

async function start(page: Page, fx: Fx) {
  await fx.seed({ demo: { ambient: 'Always' } })
  await page.goto('/?demo#/today')
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
}

const main = (page: Page) => page.getByRole('main')
const h1 = (page: Page, name: string) => page.getByRole('heading', { level: 1, name, exact: true })
const combo = (page: Page, name: string) => main(page).getByRole('combobox', { name, exact: true })
const toast = (page: Page, text: string) => page.locator('[data-toast]').filter({ hasText: text })

/** Opens an account menu item; on a phone the sidebar is a drawer behind the Menu button. */
async function accountItem(page: Page, name: string) {
  if (phone()) await page.getByRole('button', { name: 'Menu' }).click()
  await page.getByRole('complementary', { name: 'Sidebar' }).getByRole('button', { name: /account and settings/i }).click()
  await page.getByRole('menu', { name: 'Account' }).getByRole('menuitem', { name, exact: true }).click()
}

/** Picks a page in Settings' menu. On a phone a page is shown alone, so go Back to the menu first when it is open. */
async function pickPage(page: Page, name: string) {
  const back = page.getByRole('button', { name: 'Back to settings' })
  if (await back.isVisible()) await back.click()
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name, exact: true }).click()
  await expect(h1(page, name)).toBeVisible()
}

/** The person's own memory: Plugins, Memory, Only you. */
async function openMemory(page: Page) {
  if (phone()) await page.getByRole('button', { name: 'Menu' }).click()
  await page.getByRole('complementary', { name: 'Sidebar' }).getByRole('button', { name: 'Plugins', exact: true }).click()
  await main(page).getByRole('radio', { name: 'Memory', exact: true }).click()
  await main(page).getByRole('radio', { name: /^Only you/ }).click()
  await expect(page).toHaveURL(/#\/memory\/you$/)
}

test('S1: Notifications: change when approvals alert you, reload, the choice is kept', async ({ fx, page }) => {
  await start(page, fx)
  await accountItem(page, 'Your settings')
  await pickPage(page, 'Notifications')
  await combo(page, 'Approvals waiting: Right away').click()
  await page.getByRole('option', { name: 'Once an hour' }).click()
  await expect(combo(page, 'Approvals waiting: Once an hour')).toBeVisible()
  await page.reload()
  await expect(h1(page, 'Notifications')).toBeVisible()
  await expect(combo(page, 'Approvals waiting: Once an hour')).toBeVisible()
})

test('S2: Memory: forget a personal memory line, Undo brings it back', async ({ fx, page }) => {
  await start(page, fx)
  await openMemory(page)
  const line = main(page).getByText('For the Friday numbers, compare with the same week last year, not last week, and leave wholesale out.', { exact: true })
  const forgets = main(page).getByRole('button', { name: /^Forget: / })
  await expect(forgets).toHaveCount(4)
  await forgets.first().click()
  await expect(line).toHaveCount(0)
  await expect(forgets).toHaveCount(3)
  const forgotten = toast(page, "Forgotten. Inhouse won't use this any more.")
  await expect(forgotten).toBeVisible()
  await forgotten.getByRole('button', { name: 'Undo' }).click()
  await expect(line).toBeVisible()
  await expect(forgets).toHaveCount(4)
})

test('S3: Inhouse agent: change which websites it can read, then Open skills goes to Skills', async ({ fx, page }) => {
  await start(page, fx)
  await accountItem(page, 'Team settings')
  await pickPage(page, 'Inhouse agent')
  if (phone()) {
    // Team pages are read-only on a phone: the reach shows as text.
    await expect(page.getByRole('note')).toContainText('Open Inhouse on a computer to change these settings.')
    await expect(main(page).getByText('Only the listed websites')).toBeVisible()
  } else {
    await combo(page, 'Which websites it can read: Only the listed websites').click()
    await page.getByRole('option', { name: 'Any public website' }).click()
    await expect(combo(page, 'Which websites it can read: Any public website')).toBeVisible()
  }
  await main(page).getByRole('button', { name: 'Open skills', exact: true }).click()
  await expect(main(page).getByRole('radio', { name: 'Skills', exact: true, checked: true })).toBeVisible()
  await expect(page).toHaveURL(/#\/skills$/)
})

test('S4: Data and privacy: change how long chats are kept; the delete row names Inhouse support as plain text', async ({ fx, page }) => {
  await start(page, fx)
  await accountItem(page, 'Team settings')
  await pickPage(page, 'Data and privacy')
  if (phone()) {
    // Retention reads as text on a phone.
    await expect(page.getByRole('note')).toContainText('Open Inhouse on a computer to change these settings.')
    // The Tasks row: the innermost block holding both its label and a retention value (no styling classes).
    const tasksRow = main(page).locator('div').filter({ has: page.getByText('Tasks', { exact: true }) }).filter({ hasText: /\d+ months|Until deleted/ }).last()
    await expect(tasksRow).not.toContainText('Audit log') // the row itself, not the card around every row
    await expect(tasksRow).toContainText('12 months')
  } else {
    await combo(page, 'Tasks: 12 months').click()
    await page.getByRole('option', { name: '6 months' }).click()
    await expect(combo(page, 'Tasks: 6 months')).toBeVisible()
  }
  // Deleting is Inhouse support's: the row names them and their address as plain text, with nothing to send.
  await expect(main(page)).toContainText('Email Inhouse support at wasim@usefulbuild.com to request deletion.')
  await expect(main(page).getByText('Inhouse support · wasim@usefulbuild.com', { exact: true })).toBeVisible()
})

test('S5: Audit log: pause the Inhouse agent, the audit log shows it at the top; resume', async ({ fx, page }) => {
  await start(page, fx)
  await accountItem(page, 'Team settings')
  await pickPage(page, 'Spending limits')
  await main(page).getByRole('button', { name: 'Pause Inhouse agent', exact: true }).click()
  await expect(toast(page, 'Your Inhouse agent is paused.')).toBeVisible()
  // The top bar's pill shows on every desktop page; on a phone only on Today.
  if (!phone()) await expect(page.getByRole('status', { name: 'Inhouse agent is paused' })).toBeVisible()
  await pickPage(page, 'Audit log')
  const paused = main(page).getByText('Sam Mercer paused your Inhouse agent', { exact: true })
  const seeded = main(page).getByText('Sam Mercer changed an approval rule', { exact: true })
  await expect(paused).toBeVisible()
  await expect(seeded).toBeVisible()
  const top = async (l: typeof paused) => (await l.boundingBox())!.y
  expect(await top(paused)).toBeLessThan(await top(seeded))
  await pickPage(page, 'Spending limits')
  await main(page).getByRole('button', { name: 'Resume Inhouse agent', exact: true }).click()
  await expect(toast(page, 'Your Inhouse agent is running again')).toBeVisible()
  await pickPage(page, 'Audit log')
  await expect(paused).toHaveCount(0)
})

test('S6: Help and guides: open a guide, and the support line names Inhouse support as plain text', async ({ fx, page }) => {
  await start(page, fx)
  await accountItem(page, 'Help and guides')
  const help = page.getByRole('dialog', { name: 'Help and guides' })
  await expect(help).toBeVisible()
  const guide = help.getByRole('button', { name: 'How approvals work' })
  await guide.click()
  await expect(guide).toHaveAttribute('aria-expanded', 'true')
  await expect(help).toContainText('never spends money or messages a customer on its own')
  await expect(help.locator('[data-support-line]')).toHaveText("Can't find it? Write to Inhouse support at wasim@usefulbuild.com.")
})

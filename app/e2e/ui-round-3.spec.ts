// UI plan 3 at 1440, the flows no older spec walks: the review window's queue stepping, an Activity line's Review the
// draft, a skill page's Use, a brand
// skill's Edit in a task and Delete (P6a brand skills), the Settings menu's five sections, the account menu's role badge and the sidebar's collapse button in its
// bottom row. The member's lock on Settings is in real/settings-lock.spec.ts (the demo has no member).
import { expect, test, type Fx } from './support/fx.js'
import type { Page } from '@playwright/test'
import { settleAnimations } from './support/settle-animations.js'
import { draftRows, openDraft } from './support/approvals.js'

async function start(page: Page, fx: Fx, hash: string) {
  await fx.seed({ demo: { ambient: 'Always' } })
  await page.goto('/?demo' + hash)
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
}
const side = (page: Page) => page.getByRole('complementary', { name: 'Sidebar' })
const toast = (page: Page, text: string) => page.locator('[data-toast]').filter({ hasText: text })

test('Review window: Previous and Next step through the drafts that need you, in the order Approvals shows them', async ({ fx, page }) => {
  // Today's cards turn over in place on a computer; the review window opens from a draft's About row.
  await start(page, fx, '#/approvals')
  const rows = draftRows(page)
  await expect(rows.first()).toBeVisible()
  // Each draft's About line names the finding it fixes.
  const titles = await rows.locator('[data-about] span').filter({ hasText: /^About: / }).evaluateAll(els => els.map(e => (e.textContent ?? '').replace('About: ', '')))
  expect(titles.length, 'Act has several drafts waiting').toBeGreaterThan(2)
  await (await openDraft(page, titles[0]!)).locator('[data-about]').click()
  const win = page.getByRole('dialog')
  const title = win.getByRole('heading', { level: 2 })
  await expect(title).toHaveText(titles[0])
  await expect(win).toContainText(`1 of ${titles.length}`)
  await expect(win.getByRole('button', { name: 'Previous' })).toBeDisabled()
  await win.getByRole('button', { name: 'Next' }).click()
  await expect(title).toHaveText(titles[1])
  await expect(win).toContainText(`2 of ${titles.length}`)
  await win.getByRole('button', { name: 'Previous' }).click()
  await expect(title).toHaveText(titles[0])

  // The window sits in the room right of the sidebar and never covers it.
  // The sidebar is hidden from the accessibility tree behind the modal, so it's found by its id here.
  const sidebar = (await page.locator('#sidebar').boundingBox())!
  const box = (await win.boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(sidebar.x + sidebar.width)
  const room = 1440 - (sidebar.x + sidebar.width)
  expect(Math.abs(box.x + box.width / 2 - (sidebar.x + sidebar.width + room / 2)), 'centred in that room').toBeLessThanOrEqual(12)

  // Escape on the window's More menu closes the menu only; the next Escape closes the window.
  await win.getByRole('button', { name: 'More', exact: true }).click()
  const more = page.getByRole('menu', { name: 'More actions' })
  await expect(more).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(more).toHaveCount(0)
  await expect(win).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('At 800 wide with the sidebar open, the review window stacks its brief over the draft', async ({ fx, page }) => {
  await page.setViewportSize({ width: 800, height: 900 })
  await start(page, fx, '#/approvals')
  const sidebarRight = async () => { const b = (await page.locator('#sidebar').boundingBox())!; return b.x + b.width }
  // The payout's post: a draft, on Approvals since the Today redesign (its About row opens the review window).
  const payout = 'Amazon paid out $1,240 less than expected'
  await (await openDraft(page, payout)).locator('[data-about]').click()
  const win = page.getByRole('dialog')
  const draft = win.getByRole('article', { name: /draft$/ })
  await expect(draft).toBeVisible()
  const w = (await win.boundingBox())!, d = (await draft.boundingBox())!, h = (await win.getByRole('heading', { level: 2 }).boundingBox())!
  expect(w.x, 'the window sits right of the sidebar').toBeGreaterThanOrEqual(await sidebarRight())
  // One column: the draft sits under the title and takes the window's width less its padding, never a sliver beside it.
  expect(d.y).toBeGreaterThan(h.y + h.height)
  expect(d.width).toBeGreaterThan(w.width * 0.75)
  await page.keyboard.press('Escape')
  await expect(win).toHaveCount(0)
})

test("Activity: a line that needs you opens a side sheet whose Review the draft opens that draft's review window", async ({ fx, page }) => {
  await start(page, fx, '#/activity')
  // A drafted line waits for someone: Activity has no Needs you tab (Approvals holds those), so it's found by its words.
  const row = page.locator('button[data-activity-row]').filter({ hasText: 'Drafted: ' }).first()
  await row.click()
  const sheet = page.getByRole('dialog')
  await expect(sheet).toBeVisible()
  // The open row is the selected one.
  await expect(row).toHaveClass(/bg-fill-hover/)
  await expect(sheet).toContainText('Needs you')
  await expect(sheet).not.toContainText(/trace|\bms\b|\$0\.\d/i)
  await sheet.getByRole('button', { name: 'Review the draft', exact: true }).click()
  // The sheet closes and the review window takes its place: one dialog, with the window's More.
  await expect(page.getByRole('dialog')).toHaveCount(1)
  await expect(page.getByRole('button', { name: 'Review the draft', exact: true })).toHaveCount(0)
  const win = page.getByRole('dialog')
  await expect(win.getByRole('heading', { level: 2 })).toBeVisible()
  await expect(win.getByRole('button', { name: 'More', exact: true })).toBeVisible()
  // Closing the review window gives focus back to the Activity line the sheet was opened from.
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(row).toBeFocused()
})

test("A skill's page: Try in a task starts a task holding the skill; one of ours has no Edit, Delete or Versions", async ({ fx, page }) => {
  await start(page, fx, '#/skills/reorder-check')
  await expect(page.getByRole('heading', { level: 1, name: 'Reorder check' })).toBeVisible()
  // Plugins, which holds Skills, stays the selected sidebar row on a skill's page.
  await expect(side(page).getByRole('button', { name: 'Plugins', exact: true })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('article', { name: 'Instructions' })).toContainText('When to use')
  const rail = page.getByRole('complementary', { name: 'About this skill' })
  await expect(rail).toContainText('Who can change itInhouse')
  await expect(rail.getByRole('heading', { name: 'Versions' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Edit in a task' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Delete skill' })).toHaveCount(0)

  await page.getByRole('button', { name: 'Use in a task', exact: true }).click()
  await expect(page).toHaveURL(/#\/chats\/new$/)
  await expect(page.getByRole('textbox', { name: 'Message Inhouse' })).toHaveValue('Use the "Reorder check" skill: ')
})

test("Ideas for you: a press on a card's body, away from its \"+\", starts the task", async ({ fx, page }) => {
  await start(page, fx, '#/skills')
  const card = page.getByRole('main').locator('[data-card-face]').filter({ has: page.getByRole('button', { name: /^Create, / }) }).first()
  await card.scrollIntoViewIfNeeded()
  const box = (await card.boundingBox())!
  // The card lifts under the pointer, and a press that changes the button changes it over time: each settles first.
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await settleAnimations(page)
  await page.mouse.down()
  await settleAnimations(page)
  await page.mouse.up()
  await expect(page).toHaveURL(/#\/chats\/new$/)
  await expect(page.getByRole('textbox', { name: 'Message Inhouse' })).toHaveValue(/^Create a skill that /)
})

test('Brand skills: Create a skill starts a task; a brand skill shows its maker, a team skill has no Edit in a task while your private one does, and deletes after a confirmation in the page', async ({ fx, page }) => {
  await start(page, fx, '#/skills')
  await page.getByRole('button', { name: 'Create in a task' }).click()
  await expect(page).toHaveURL(/#\/chats\/new$/)
  await expect(page.getByRole('textbox', { name: 'Message Inhouse' })).toHaveValue('Create a skill that ')

  await page.goto('/?demo#/skills')
  const main = page.getByRole('main')
  await expect(main.getByRole('heading', { level: 2 }).first()).toHaveText('Made by your team 4')
  await main.getByRole('button', { name: 'Stuck order nudge', exact: true }).click()
  await expect(page).toHaveURL(/#\/skills\/stuck-order-nudge$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Stuck order nudge' })).toBeVisible()
  await expect(page.getByRole('complementary', { name: 'About this skill' })).toContainText('Who can change itYou and admins')
  await expect(page.getByRole('complementary', { name: 'About this skill' })).toContainText('Made bySam Mercer')

  // A team skill isn't edited in a chat (the agent refuses one); your own private skill is.
  await expect(page.getByRole('button', { name: 'Edit in a task' })).toHaveCount(0)
  await page.goto('/?demo#/skills/wholesale-order-summary')
  await page.getByRole('button', { name: 'Edit in a task' }).click()
  await expect(page.getByRole('textbox', { name: 'Message Inhouse' })).toHaveValue('Change the "Wholesale order summary" skill: ')
  await page.goto('/?demo#/skills/stuck-order-nudge')

  // Delete asks first, in the page's own window: Cancel keeps the skill.
  const remove = page.getByRole('button', { name: 'Delete skill' })
  await remove.click()
  const ask = page.getByRole('dialog', { name: 'Delete skill' })
  await expect(ask).toContainText('Delete "Stuck order nudge"?')
  await ask.getByRole('button', { name: 'Cancel' }).click()
  await expect(ask).toHaveCount(0)
  await expect(remove).toBeFocused()
  await expect(page.getByRole('heading', { level: 1, name: 'Stuck order nudge' })).toBeVisible()

  await remove.click()
  await ask.getByRole('button', { name: 'Delete skill' }).click()
  await expect(page).toHaveURL(/#\/skills$/)
  await expect(toast(page, 'Deleted "Stuck order nudge".')).toBeVisible()
  await expect(page.getByRole('main').getByRole('button', { name: 'Stuck order nudge', exact: true })).toHaveCount(0)
  // Gone after a reload too.
  await page.reload()
  await expect(page.getByRole('radio', { name: 'Skills', exact: true, checked: true })).toBeVisible()
  await expect(page.getByRole('main').getByRole('button', { name: 'Stuck order nudge', exact: true })).toHaveCount(0)
})

test('Settings: five sections in order, each announced, and no lock for an Admin', async ({ fx, page }) => {
  await start(page, fx, '#/settings/you-general')
  const nav = page.getByRole('navigation', { name: 'Settings' })
  const groups = nav.getByRole('group')
  await expect(groups).toHaveCount(5)
  const sections: [string, string[]][] = [
    // The demo's own pages (Notifications, Who approves what, Run limits, Stage and plan) left with its stages (decision
    // A13); Auto-approvals came in with its permissions, and Actions and limits (the demo catch-up's PR 3).
    ['You', ['General', 'Auto-approvals']],
    ['Agent', ['Inhouse agent', 'Models', 'Actions and limits']],
    ['Spending', ['Spending limits']],
    ['Team', ['Members', 'Slack notifications']],
    ['Workspace', ['Data and privacy', 'Audit log']],
  ]
  for (const [i, [label, pages]] of sections.entries()) {
    const group = groups.nth(i)
    await expect(group).toHaveAccessibleName(label)
    const rows = group.getByRole('button')
    await expect(rows).toHaveCount(pages.length)
    for (const [j, p] of pages.entries()) await expect(rows.nth(j)).toHaveAccessibleName(p)
  }
  await expect(nav.getByRole('button', { name: 'Only admins can change these. Ask an admin.' })).toHaveCount(0)
})

test("Account menu and sidebar: the role is a badge beside the name; the collapse button sits in the sidebar's bottom row", async ({ fx, page }) => {
  await start(page, fx, '#/today')
  // No sidebar button in the top bar any more: the one button is in the sidebar.
  await expect(page.getByRole('button', { name: 'Sidebar', exact: true })).toHaveCount(1)
  const toggle = side(page).getByRole('button', { name: 'Sidebar', exact: true })
  const account = side(page).getByRole('button', { name: /account and settings/i })
  const t = (await toggle.boundingBox())!, a = (await account.boundingBox())!
  expect(Math.abs((t.y + t.height / 2) - (a.y + a.height / 2)), 'beside the account row').toBeLessThanOrEqual(4)
  expect(t.x).toBeGreaterThan(a.x + a.width - 1)
  // A click keeps focus on the button, now on the rail above the avatar.
  await toggle.click()
  const railToggle = side(page).getByRole('button', { name: 'Sidebar', exact: true })
  await expect(railToggle).toHaveAttribute('aria-expanded', 'false')
  await expect(railToggle).toBeFocused()
  const rt = (await railToggle.boundingBox())!, ra = (await account.boundingBox())!
  expect(rt.y + rt.height).toBeLessThanOrEqual(ra.y)
  await railToggle.click()
  await expect(side(page).getByRole('button', { name: 'Sidebar', exact: true })).toHaveAttribute('aria-expanded', 'true')

  await account.click()
  const label = page.getByRole('menu', { name: 'Account' }).locator('[data-slot="dropdown-menu-label"]')
  const badge = label.locator('[data-slot="badge"]')
  await expect(badge).toHaveText('Admin')
  // Measure once the menu's open animation (a fade and a small zoom) has finished, not mid-zoom.
  await settleAnimations(page.getByRole('menu', { name: 'Account' }), { subtree: true })
  const name = label.getByText('Sam Mercer', { exact: true })
  const b = (await badge.boundingBox())!, n = (await name.boundingBox())!
  expect(Math.abs((b.y + b.height / 2) - (n.y + n.height / 2)), 'the badge sits on the name line').toBeLessThanOrEqual(3)
  await expect(label).not.toContainText('·')
})

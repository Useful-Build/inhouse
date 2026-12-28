// Your own memory (Plugins > Memory, Only you), at 1440. Each control does what it says; the picks survive a reload and Reset demo
// clears them. The Notifications page left the demo with its stages (decision A13, option B), as it left the product;
// Auto-approvals is e2e/real/actions-ui.spec.ts's, and src/agent/mock.asking.test.ts's for the demo. The phone twin is settings-pages-phone.spec.ts.
import { expect, test, type Fx } from './support/fx.js'
import type { Page } from '@playwright/test'
import { main, toast, forgetsOf, goTo, resetDemo } from './support/settings.js'

async function start(page: Page, fx: Fx, hash: string) {
  await fx.seed({})
  await page.goto('/?demo' + hash)
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
}

const sw = (page: Page, name: string) => main(page).getByRole('switch', { name, exact: true })

const PERSONAL = [
  'For the Friday numbers, compare with the same week last year, not last week, and leave wholesale out.',
  'You like numbers in a table, most urgent first.',
  'You want short answers, with the source for each number.',
  'You handle supplier questions yourself. Dana handles money.',
]

test('Memory: the lines, Forget and the learn switch are available, and privacy is said as a fact', async ({ fx, page }) => {
  await start(page, fx, '#/memory/you')
  await expect(main(page).getByRole('radio', { name: 'Memory', exact: true, checked: true })).toBeVisible()
  for (const line of PERSONAL) await expect(main(page).getByText(line, { exact: true })).toBeVisible()
  const forgets = forgetsOf(page)
  await expect(forgets).toHaveCount(4)
  for (const forget of await forgets.all()) await expect(forget).toBeEnabled()
  await expect(sw(page, 'Learn from my tasks')).toBeEnabled()
  // Privacy is a fact, not a control.
  await expect(main(page).getByText("Teammates and admins can't read your personal memory.", { exact: true })).toBeVisible()
})

test('Memory: Forget (with Undo) and the learn switch work, survive a reload and Reset demo clears them', async ({ fx, page }) => {
  await start(page, fx, '#/memory/you')
  const forgets = forgetsOf(page)
  const learn = sw(page, 'Learn from my tasks')
  await expect(forgets).toHaveCount(4)
  await expect(learn).toBeChecked()

  // Forget takes the line away and says so; Undo brings it back.
  await forgetsOf(page, PERSONAL[0]).click()
  await expect(main(page).getByText(PERSONAL[0], { exact: true })).toHaveCount(0)
  await expect(forgets).toHaveCount(3)
  const forgotten = toast(page, "Forgotten. Inhouse won't use this any more.")
  await expect(forgotten).toBeVisible()
  await forgotten.getByRole('button', { name: 'Undo' }).click()
  await expect(main(page).getByText(PERSONAL[0], { exact: true })).toBeVisible()
  await expect(forgets).toHaveCount(4)

  // Forget the second line and turn learning off: both survive a reload, and the other lines stay.
  await forgetsOf(page, PERSONAL[1]).click()
  await expect(main(page).getByText(PERSONAL[1], { exact: true })).toHaveCount(0)
  await learn.click()
  await expect(learn).not.toBeChecked()
  await page.reload()
  await expect(forgets).toHaveCount(3)
  await expect(main(page).getByText(PERSONAL[1], { exact: true })).toHaveCount(0)
  await expect(main(page).getByText(PERSONAL[0], { exact: true })).toBeVisible()
  await expect(main(page).getByText(PERSONAL[2], { exact: true })).toBeVisible()
  await expect(learn).not.toBeChecked()

  // Your memory is your own: Team memory still has all its lines.
  await goTo(page, 'team-memory')
  await expect(forgetsOf(page)).toHaveCount(8)

  // Reset demo brings the line and the switch back.
  await resetDemo(page)
  await goTo(page, 'you-memory')
  await expect(page).toHaveURL(/#\/memory\/you$/)
  await expect(forgets).toHaveCount(4)
  await expect(main(page).getByText(PERSONAL[1], { exact: true })).toBeVisible()
  await expect(learn).toBeChecked()
})

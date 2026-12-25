// A team rule proposed in a task, decided from its card there. It would fail if the card were missing, showed the new words
// without the old, let a Member decide, kept its buttons after a decision, forgot the decision on a reload, or left the
// team's memory as it was.
import { expect, test } from './support/fx.js'
import type { Page } from '@playwright/test'

const OLD = 'Reorder when a product has under 21 days of stock.'
const NEW = 'Reorder when a product has under 28 days of stock.'
const card = (page: Page) => page.getByRole('log', { name: 'Conversation' }).getByRole('group', { name: 'Change a team rule', exact: true })
const main = (page: Page) => page.getByRole('main')

test('an Admin approves a proposed change from the task, and the card says so after a reload', async ({ fx, page }) => {
  await fx.seed({})
  await page.goto('/?demo#/chats/friday')
  await expect(card(page).getByRole('definition')).toHaveText([OLD, NEW])
  await expect(card(page)).toContainText('Waiting for your approval')
  await expect(card(page).getByRole('button')).toHaveText(['Approve', 'Reject'])
  await card(page).getByRole('button', { name: `Approve: ${NEW}`, exact: true }).click()
  await expect(card(page)).toContainText('The new words replaced the old ones.')
  await expect(card(page).getByRole('button')).toHaveCount(0)

  await page.reload()
  await expect(card(page)).toContainText('The new words replaced the old ones.')
  await expect(card(page).getByRole('button')).toHaveCount(0)

  await page.goto('/?demo#/settings/team-memory')
  await expect(main(page).getByText(NEW, { exact: true })).toBeVisible()
  await expect(main(page).getByText(OLD, { exact: true })).toHaveCount(0)
})

test('a Member reads the same words and that they wait for an admin, with no buttons', async ({ fx, page }) => {
  await fx.seed({})
  await page.goto('/?demo#/chats/friday')
  await page.getByRole('button', { name: /^Demo switches:/ }).click()
  const panel = page.getByRole('dialog', { name: 'Demo switches' })
  await panel.getByRole('radio', { name: 'Member', exact: true }).click()
  await panel.getByRole('button', { name: 'Close demo switches' }).click()
  await expect(card(page).getByRole('definition')).toHaveText([OLD, NEW])
  await expect(card(page)).toContainText('Waiting for an admin')
  await expect(card(page).getByRole('button')).toHaveCount(0)
})

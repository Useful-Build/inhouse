// The connector page's Review button in the demo: Larkdesk has an action that changed, so an Admin's Permissions tab offers
// "Review" on it, and the button opens that action's question (the product's on the real Worker is
// e2e/real/tool-page-ui.spec.ts). The rules are src/screens/tools/page/levels.test.ts (`offersReview`). It would fail if:
//  - the changed action's row had no Review button for an Admin, or a Member got one;
//  - the button led anywhere but that action's question, or an answer there didn't settle it on the page.
import type { Page } from '@playwright/test'
import { expect, fxFor, test } from './support/fx.js'

async function start(page: Page) {
  await fxFor(page, undefined).seed({ scenario: 'Normal' })
  await page.goto('/?demo#/tools/mcp:larkdesk')
}
const permissions = (page: Page) => page.getByRole('tab', { name: 'Permissions' })

test('an Admin reviews a changed action from its page: Permissions, Review, its question, and Use the new version settles it', async ({ page }) => {
  await start(page)
  await permissions(page).click()
  // The one that changed: nothing else.
  await expect(page.locator('[data-review-tool]')).toHaveCount(1)
  await page.getByRole('button', { name: 'Review Update a ticket', exact: true }).click()
  await expect(page).toHaveURL(/#\/tools\/connect\/larkdesk$/)
  const dialog = page.getByRole('dialog', { name: '"Update a ticket" changed', exact: true })
  await expect(dialog.getByRole('button', { name: 'Block it', exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: 'Use the new version', exact: true }).click()
  await expect(page).toHaveURL(/#\/tools\/mcp:larkdesk$/)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await permissions(page).click()
  await expect(page.locator('[data-permission]').first()).toBeVisible()
  await expect(page.locator('[data-review-tool]')).toHaveCount(0)
})

test('a Member sees the waiting tool but gets no Review button', async ({ page }) => {
  await start(page)
  await page.getByRole('button', { name: /^Demo switches:/ }).click()
  const panel = page.getByRole('dialog', { name: 'Demo switches' })
  await panel.getByRole('radio', { name: 'Member', exact: true }).click()
  await panel.getByRole('button', { name: 'Close demo switches' }).click()
  await permissions(page).click()
  await expect(page.locator('[data-permission="update_ticket"]')).toBeVisible()
  await expect(page.locator('[data-review-tool]')).toHaveCount(0)
})

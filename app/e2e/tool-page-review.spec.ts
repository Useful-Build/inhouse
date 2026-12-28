// The tool page's Review button in the demo: Larkdesk has a tool nobody has reviewed yet and one that changed, so an Admin's Permissions tab offers "Review" on both
// and the button opens the connect dialog at that connection, on its review of the tools (the product's review on the real
// Worker is e2e/real/tool-page-ui.spec.ts). The rules are src/screens/tools/page/levels.test.ts (`offersReview`). It would fail if:
//  - the unreviewed tool's row had no Review button for an Admin, or a Member got one;
//  - the button led anywhere but the connect dialog's review at that connection.
import type { Page } from '@playwright/test'
import { expect, fxFor, test } from './support/fx.js'

async function start(page: Page) {
  await fxFor(page, undefined).seed({ scenario: 'Normal' })
  await page.goto('/?demo#/tools/mcp:larkdesk')
}
const permissions = (page: Page) => page.getByRole('tab', { name: 'Permissions' })

test('an Admin reviews a waiting tool from its page: Permissions, Review, the connect dialog at that connection', async ({ page }) => {
  await start(page)
  await permissions(page).click()
  // The new action, and the one that changed: nothing else.
  await expect(page.locator('[data-review-tool]')).toHaveCount(2)
  await expect(page.getByRole('button', { name: 'Review Update a ticket', exact: true })).toBeVisible()
  const review = page.getByRole('button', { name: 'Review List ticket tags', exact: true })
  await review.click()
  await expect(page).toHaveURL(/#\/tools\/connect\/larkdesk$/)
  const dialog = page.locator('[data-connect-dialog]')
  await expect(dialog).toContainText('Review the 5 tools Larkdesk offers')
  await expect(dialog).toContainText('List ticket tags')
})

test('a Member sees the waiting tool but gets no Review button', async ({ page }) => {
  await start(page)
  await page.getByRole('button', { name: /^Demo switches:/ }).click()
  const panel = page.getByRole('dialog', { name: 'Demo switches' })
  await panel.getByRole('radio', { name: 'Member', exact: true }).click()
  await panel.getByRole('button', { name: 'Close demo switches' }).click()
  await permissions(page).click()
  await expect(page.getByText('List ticket tags')).toBeVisible()
  await expect(page.locator('[data-review-tool]')).toHaveCount(0)
})

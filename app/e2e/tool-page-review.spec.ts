// The tool page's Review button in the demo: Larkdesk has a tool nobody has reviewed yet, so an Admin's Permissions tab offers "Review" on it
// and the button opens the connect dialog at that connection (the demo's says connecting isn't part of the demo; the review
// view itself is the product's, e2e/real/tool-page-ui.spec.ts). The rules are src/screens/tools/page/levels.test.ts (`offersReview`). It would fail if:
//  - the unreviewed tool's row had no Review button for an Admin, or a Member got one;
//  - the button led anywhere but the connect dialog at that connection.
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
  const review = page.locator('[data-review-tool]')
  await expect(review).toHaveCount(1)
  await expect(review).toHaveAccessibleName('Review List ticket tags')
  await review.click()
  await expect(page).toHaveURL(/#\/tools\/connect\/larkdesk$/)
  await expect(page.locator('[data-connect-dialog]')).toContainText("Connecting a tool isn't part of this demo.")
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

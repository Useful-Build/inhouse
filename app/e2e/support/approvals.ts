// The Approvals page as a spec drives it: the list on the left, the one open request on the right. An answer opens the next
// request by itself, so a spec opens the one it means before it reads or answers it.
import { expect, type Locator, type Page } from '@playwright/test'

/** Every request in the list, top to bottom. */
export const requests = (page: Page) => page.locator('[data-request]')
/** The request open on the right. */
export const opened = (page: Page) => page.locator('[data-open-request]')
/** The line that says what the last answer did. */
export const said = (page: Page) => page.locator('[data-said]')
/** The demo's drafted fixes in the list. */
export const draftRows = (page: Page) => page.locator('[data-request^="draft:"]')

/** Opens the request `card` is drawn in, one row at a time as a person would look for it. */
export async function openRequest(page: Page, card: Locator) {
  await expect(async () => {
    for (let i = 0; !(await card.isVisible()); i++) {
      expect(i, 'a request in the list shows it').toBeLessThan(await requests(page).count())
      await requests(page).nth(i).click()
    }
  }).toPass()
}

/** Opens the draft that fixes `finding`; gives its card. */
export async function openDraft(page: Page, finding: string): Promise<Locator> {
  await draftRows(page).filter({ hasText: finding }).click()
  const card = page.locator('[data-draft-card]').filter({ hasText: `About: ${finding}` })
  await expect(card).toBeVisible()
  return card
}

// The Approvals page as a spec drives it: every request in full, two to a row, each answered where it is.
import { expect, type Locator, type Page } from '@playwright/test'

/** Every request on the page, in order. */
export const requests = (page: Page) => page.locator('[data-request]')
/** The line that says what the last answer did. */
export const said = (page: Page) => page.locator('[data-said]')
/** The demo's drafted fixes. */
export const draftRows = (page: Page) => page.locator('[data-request^="draft:"]')
/** The cards take an answer: for a moment after they move, a press does nothing. */
export const ready = (page: Page) => expect(page.locator('[data-requests][inert]')).toHaveCount(0)

/** The request `card` is drawn in, in view and ready for an answer. */
export async function openRequest(page: Page, card: Locator) {
  await expect(card).toBeVisible()
  await card.scrollIntoViewIfNeeded()
  await ready(page)
}

/** The draft that fixes `finding`, ready for an answer. */
export async function openDraft(page: Page, finding: string): Promise<Locator> {
  const card = page.locator('[data-draft-card]').filter({ hasText: `About: ${finding}` })
  await openRequest(page, card)
  return card
}

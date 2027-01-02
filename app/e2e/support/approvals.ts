// The Approvals page as a spec drives it: every card one height, two to a row, questions across the page. Most are answered where
// they are; one that moves money, reaches customers or can't be undone and has more to show is approved in its panel.
import { expect, type Locator, type Page } from '@playwright/test'

/** Every request on the page, in order. */
export const requests = (page: Page) => page.locator('[data-request]')
/** The line that says what the last answer did. */
export const said = (page: Page) => page.locator('[data-said]')
/** The demo's drafted fixes. */
export const draftRows = (page: Page) => page.locator('[data-request^="draft:"]')
/** The cards take an answer: for a moment after they move, a press does nothing. */
export const ready = (page: Page) => expect(page.locator('[data-request][inert]')).toHaveCount(0)

/** The request `card` is drawn in, in view and ready for an answer. */
export async function openRequest(page: Page, card: Locator) {
  await expect(card).toBeVisible()
  await card.scrollIntoViewIfNeeded()
  await ready(page)
}

/** A card's Show all panel, or a batch's full list. */
export const cardPanel = (page: Page) => page.locator('[data-card-sheet], [data-batch-sheet]')

/** Approves a risky card that has more to show than fits: the press on the card opens its panel, the one there approves. */
export async function approveInPanel(page: Page, card: Locator, name: string | RegExp) {
  await card.getByRole('button', { name, exact: true }).click()
  await cardPanel(page).locator('[data-sheet-footer]').getByRole('button', { name, exact: true }).click()
  await expect(cardPanel(page)).toHaveCount(0)
}

/** Approves a card that can't be taken back: in its panel when some of it is behind Show all, else where it is. */
export async function approveRisky(page: Page, card: Locator, name: string | RegExp) {
  if (await card.locator('[data-show-all]').count() > 0) await approveInPanel(page, card, name)
  else await card.getByRole('button', { name, exact: true }).click()
}

/** The draft that fixes `finding`, ready for an answer. */
export async function openDraft(page: Page, finding: string): Promise<Locator> {
  const card = page.locator('[data-draft-card]').filter({ hasText: `About: ${finding}` })
  await openRequest(page, card)
  return card
}

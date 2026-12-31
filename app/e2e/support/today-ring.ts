// Today's ring of finding cards on a computer, as a spec drives it: the front card (the only one a screen reader and the
// keyboard reach), every card in the ring, and setting one aside from the dock. The words are the app's, written out.
import { expect, type Page } from '@playwright/test'
import { settleAnimations } from './settle-animations.js'

/** Every card in the ring, the side ones (hidden from a screen reader) included. */
export const ringCards = (page: Page) => page.locator('main [data-finding]')
/** The card in front: the one exposed article. */
export const frontCard = (page: Page) => page.locator('main article[data-front]')
/** The dock's actions. */
export const dock = (page: Page) => page.getByRole('toolbar', { name: 'Card actions' })
/** The header's band dots: one button per card, named by its title. */
export const bandDots = (page: Page) => page.getByRole('group', { name: 'Cards by band' })

/**
 * Turns the ring until `title` is in front (by its band dot), and waits for the turn to end. The card is named as the
 * front one at once, while the ring is still turning: a pointer aimed at it then (a hover, a press on its button) can
 * be sent to where the card was. Playwright waits for a still element first, but on a machine too busy to start the
 * turn's first frame the card reads as still at its old place.
 */
export async function turnTo(page: Page, title: string) {
  if ((await frontCard(page).getAttribute('aria-label')) !== title) await bandDots(page).getByRole('button', { name: title, exact: true }).click()
  await expect(frontCard(page)).toHaveAttribute('aria-label', title)
  await settleAnimations(page.locator('main [data-ring-stage]'), { subtree: true })
}

/** Sets a card aside from the dock: brought to the front, then Tomorrow, Not a problem or Done. Waits for it to leave the ring. Not a problem asks why first: this answers "Just this once", which makes no rule. */
export async function setAsideOnToday(page: Page, title: string, action: 'Tomorrow' | 'Not a problem' | 'Done') {
  await turnTo(page, title)
  await dock(page).getByRole('button', { name: action, exact: true }).click()
  if (action === 'Not a problem') await frontCard(page).getByRole('button', { name: 'Just this once', exact: true }).click()
  await expect(page.locator('main article[aria-label]').filter({ hasText: title })).toHaveCount(0)
}

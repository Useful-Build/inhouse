// A long list draws its first page: a spec that counts it or picks a later item asks for the rest first, as a person would.
import { expect } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'

/** Presses the list's button until everything shows. `items` must have at least one item once the list is read. */
export async function showAll(scope: Page | Locator, items: Locator): Promise<void> {
  await expect(items.first()).toBeVisible()
  const more = scope.locator('[data-show-more]')
  while (await more.count() > 0) await more.first().click()
  // A press puts focus on the first new item, whose tooltip would sit over its neighbours.
  await items.first().evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
}

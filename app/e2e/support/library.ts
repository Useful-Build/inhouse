// The Library's title, and its header on a computer: its search opens from an icon, and its places and sorts are in menus.
import { expect } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'

/** The Library's title as it opens: "Library" on a computer, whatever place is picked, and the place's own name on a phone. */
export const libraryTitle = (page: Page): Locator => page.getByRole('heading', { level: 1, name: (page.viewportSize()?.width ?? 1440) <= 760 ? 'All files' : 'Library', exact: true })

/** The search box with the focus: opened from its icon when it's closed, else clicked into, as the focus may be elsewhere. */
export async function openSearch(page: Page): Promise<Locator> {
  const box = page.getByRole('searchbox', { name: 'Search library' })
  const icon = page.getByRole('button', { name: 'Search library', exact: true })
  await expect(box.or(icon)).toBeVisible()
  await (await icon.isVisible() ? icon : box).click()
  await expect(box).toBeFocused()
  return box
}

/** The folder icon: its name says the place it shows ("Where files came from: Everywhere"). */
export const placeButton = (page: Page): Locator => page.getByRole('button', { name: /^Where files came from: / })
/** A place in the open menu, by its name without the count. */
export const placeItem = (page: Page, name: string): Locator =>
  page.getByRole('menu', { name: 'Where files came from' }).getByRole('menuitemradio', { name: new RegExp(`^${name}( \\d+)?$`) })

export async function pickPlace(page: Page, name: string): Promise<void> {
  await placeButton(page).click()
  await placeItem(page, name).click()
  await expect(placeButton(page)).toHaveAccessibleName(`Where files came from: ${name}`)
  await expect(page.getByRole('menu')).toHaveCount(0)
}

/** Each place's count, read from the menu: "Everywhere" to "Recently deleted". */
export async function placeCounts(page: Page): Promise<Record<string, number>> {
  await placeButton(page).click()
  const items = page.getByRole('menu', { name: 'Where files came from' }).getByRole('menuitemradio')
  // The deleted files are counted by a read of their own.
  await expect(placeItem(page, 'Recently deleted')).toHaveAccessibleName(/\d+$/)
  const out: Record<string, number> = {}
  for (const item of await items.all()) {
    // The row's last two lines: the icon's name (the icon font's ligature) can come before them.
    const [name, count] = (await item.innerText()).split('\n').slice(-2)
    if (!name || !/^\d+$/.test(count ?? '')) throw new Error(`A Library place has no count: ${await item.innerText()}`)
    out[name] = Number(count)
  }
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)
  return out
}

export async function pickSort(page: Page, name: 'Newest' | 'Oldest' | 'Name' | 'Size'): Promise<void> {
  await page.getByRole('button', { name: /^Sort: / }).click()
  await page.getByRole('menu', { name: 'Sort' }).getByRole('menuitemradio', { name, exact: true }).click()
  await expect(page.getByRole('button', { name: `Sort: ${name}`, exact: true })).toBeVisible()
  await expect(page.getByRole('menu')).toHaveCount(0)
}

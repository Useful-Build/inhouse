// Library: the "Recently deleted" place lists deleted files, last deleted first, with Restore on each and together; a deleted
// file can't be opened, and a restored one is back in its own place. Demo build: the sample files are deleted from the page.
import { expect, fxFor, test } from './support/fx.js'
import { showAll } from './support/show-all.js'
import type { Page } from '@playwright/test'

async function start(page: Page) {
  await fxFor(page, undefined).seed({ demo: { ambient: 'Always' } })
  await page.goto('/?demo#/library')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('All files')
  await showAll(page, cards(page))
}

const places = (page: Page) => page.getByRole('navigation', { name: 'Library places' })
const place = (page: Page, name: string) => places(page).getByRole('button', { name: new RegExp(`^${name}( \\d+)?$`) })
const cards = (page: Page) => page.getByRole('list', { name: 'Files' }).getByRole('listitem')
const card = (page: Page, name: string) => cards(page).filter({ hasText: name })
const bar = (page: Page) => page.getByRole('toolbar', { name: 'Selected files' })
const FILES = ['restock-returns.py', 'amazon-payout-check.csv']

async function deleteFiles(page: Page, names: string[]) {
  await page.getByRole('button', { name: 'Select', exact: true }).click()
  for (const n of names) await card(page, n).click()
  await bar(page).getByRole('button', { name: 'Delete' }).click()
  await page.getByRole('dialog', { name: 'Delete files' }).getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: `Deleted ${names.length} files` })).toBeVisible()
}

test('Deleted files are in Recently deleted, can\'t be opened, and Restore brings one back to its own place', async ({ page }) => {
  await start(page)
  await expect(place(page, 'Recently deleted')).toHaveText(/Recently deleted\s*0$/)
  await deleteFiles(page, FILES)
  // A reload drops the delete toast: Restore must not depend on it.
  await page.reload()
  await showAll(page, cards(page))
  await expect(cards(page).filter({ hasText: FILES[0]! })).toHaveCount(0)

  await place(page, 'Recently deleted').click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Recently deleted')
  await expect(page.getByText('Deleted files stay here up to 30 days. A task\'s files can go sooner if the task expires.')).toBeVisible()
  await expect(place(page, 'Recently deleted')).toHaveText(/Recently deleted\s*2$/)
  await expect(cards(page)).toHaveCount(2)

  // No viewer: a click on a deleted file does nothing, and there is no Open or Download for it.
  const hash = new URL(page.url()).hash
  await card(page, FILES[0]!).locator('[data-tile]').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(new URL(page.url()).hash).toBe(hash)
  await expect(card(page, FILES[0]!).getByRole('button', { name: /^Actions for/ })).toHaveCount(0)

  await card(page, FILES[0]!).getByRole('button', { name: `Restore ${FILES[0]}` }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Restored 1 file' })).toBeVisible()
  await expect(cards(page)).toHaveCount(1)
  await expect(place(page, 'Recently deleted')).toHaveText(/Recently deleted\s*1$/)

  await place(page, 'All files').click()
  await showAll(page, cards(page))
  await expect(card(page, FILES[0]!)).toHaveCount(1)
  await expect(card(page, FILES[1]!)).toHaveCount(0)
})

test('Select in Recently deleted offers Restore for several files together, and the place is empty after', async ({ page }) => {
  await start(page)
  await deleteFiles(page, FILES)
  await place(page, 'Recently deleted').click()
  await page.getByRole('button', { name: 'Select', exact: true }).click()
  const actions = bar(page)
  await expect(actions).toContainText('Select files')
  await expect(actions.getByRole('button', { name: 'Restore' })).toBeDisabled()
  await expect(actions.getByRole('button', { name: 'Download' })).toHaveCount(0)
  await expect(actions.getByRole('button', { name: 'Delete' })).toHaveCount(0)
  // A click in Select mode picks, it doesn't open.
  await actions.getByRole('button', { name: 'Select all' }).click()
  await expect(actions).toContainText('2 selected')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await actions.getByRole('button', { name: 'Restore' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Restored 2 files' })).toBeVisible()
  await expect(actions).toHaveCount(0)
  await expect(page.getByText('Nothing deleted')).toBeVisible()

  await place(page, 'All files').click()
  await showAll(page, cards(page))
  for (const n of FILES) await expect(card(page, n)).toHaveCount(1)
})

for (const mode of ['Gallery', 'List'] as const) {
  test(`${mode}: after Restore with Enter the focus moves to the next file's Restore, the previous one for the last file, then the search box`, async ({ page }) => {
    await start(page)
    await page.getByRole('radiogroup', { name: 'View' }).getByRole('radio', { name: mode }).click()
    const three = [...FILES, 'reorder-rule.json']
    await deleteFiles(page, three)
    await place(page, 'Recently deleted').click()
    await expect(cards(page)).toHaveCount(3)
    const restores = () => cards(page).getByRole('button', { name: /^Restore / })
    const names = (await restores().evaluateAll(els => els.map(e => e.getAttribute('aria-label') ?? '')))
    expect(names).toHaveLength(3)
    const enter = async (label: string) => {
      await page.getByRole('button', { name: label, exact: true }).focus()
      await page.keyboard.press('Enter')
    }
    // The first of three: the next file's Restore.
    await enter(names[0]!)
    await expect(page.getByRole('button', { name: names[1]!, exact: true })).toBeFocused()
    // The last of the two left: the one before it.
    await enter(names[2]!)
    await expect(page.getByRole('button', { name: names[1]!, exact: true })).toBeFocused()
    // The only one left: the list is gone, so the search box.
    await page.keyboard.press('Enter')
    await expect(page.getByRole('searchbox', { name: 'Search library' })).toBeFocused()
  })
}

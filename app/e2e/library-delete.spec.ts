// Deleting Library files from a chat: the agent never deletes by itself. Asked to, it shows one card listing the files,
// and only the person's Delete removes them from the Library; Keep leaves them. The demo runs the product's flow on
// its sample price list.
import { expect, fxFor, test } from './support/fx.js'
import type { Page } from '@playwright/test'

const FILE = 'kestrel-price-list-nov.pdf'

async function askToDelete(page: Page) {
  await page.clock.install()
  await fxFor(page, undefined).seed({ scenario: 'Normal', demo: { ambient: 'Always' } })
  await page.goto('/?demo#/chats')
  await page.getByRole('textbox', { name: 'Message Inhouse' }).fill('Delete the price list from the Library.')
  await page.keyboard.press('Enter')
  await page.clock.runFor(30_000)
  const card = page.locator('[data-library-delete]')
  await expect(card.getByRole('list', { name: 'File to delete' }).getByRole('listitem')).toHaveText([/^kestrel-price-list-nov\.pdf\s*PDF · /])
  return card
}

/** The Library's cards for the sample price list, searched for by name. */
async function inLibrary(page: Page) {
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Library' }).click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('All files')
  await page.getByRole('searchbox', { name: 'Search library' }).fill('kestrel-price-list')
  return page.getByRole('list', { name: 'Files' }).getByRole('listitem').filter({ hasText: FILE })
}

test('Chat: asked to delete a Library file, the agent lists it on a card and Delete removes it from the Library', async ({ page }) => {
  const card = await askToDelete(page)
  await expect(page.getByText("I found the price list in the Library. Confirm below and I'll delete it.")).toBeVisible()
  await expect(card.getByRole('button', { name: 'Keep it' })).toBeVisible()
  await page.screenshot({ path: test.info().outputPath('library-delete-card.png') })
  await card.getByRole('button', { name: 'Delete file' }).click()
  await page.clock.runFor(30_000)
  await expect(page.getByText(`Done. I deleted ${FILE} from the Library.`)).toBeVisible()
  // The settled card still says which file it was, and offers nothing more to press.
  await expect(card.getByRole('listitem')).toHaveCount(1)
  await expect(card.getByRole('button')).toHaveCount(0)
  await expect(await inLibrary(page)).toHaveCount(0)
})

test('Chat: Keep on the delete card deletes nothing', async ({ page }) => {
  const card = await askToDelete(page)
  await card.getByRole('button', { name: 'Keep it' }).click()
  await page.clock.runFor(30_000)
  await expect(page.getByText(`Nothing was deleted. ${FILE} is still in the Library.`)).toBeVisible()
  await expect(card.getByRole('button')).toHaveCount(0)
  await expect(await inLibrary(page)).toHaveCount(1)
})

test('Chat: the delete card left unanswered deletes nothing', async ({ page }) => {
  await askToDelete(page)
  await expect(await inLibrary(page)).toHaveCount(1)
})

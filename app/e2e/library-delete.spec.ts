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

/**
 * Answered, the card leaves the thread, and with it the Delete and Keep the test saw on it, for its turn's closed steps
 * row: opened, its step names the file and the choice, and offers nothing to press.
 */
async function foldedStep(page: Page, said: string, outcome: string) {
  const log = page.getByRole('log', { name: 'Conversation' })
  await expect(log.locator('[data-question]')).toHaveCount(0)
  await expect(log.getByRole('button', { name: /^(Delete file|Keep it)$/ })).toHaveCount(0)
  // The turn's first words fold into the steps with the card, so the turn is found by its last: what it said after the answer.
  const row = log.locator('[data-answer]').filter({ hasText: said }).locator('[data-steps]')
  await expect(row).toHaveAttribute('data-folded', 'true')
  const trigger = row.getByRole('button', { name: /^Worked for/ })
  if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click()
  const step = row.locator('[data-fold-card]').filter({ hasText: 'Asked you: Delete this file from the Library?' })
  await expect(step.locator('[data-delete-file]')).toHaveText([/^kestrel-price-list-nov\.pdf\s*PDF · /])
  // The outcome line also holds its icon's name as text (the icon font's ligature).
  await expect(step.locator('[data-fold-outcome]')).toContainText(outcome)
  await expect(step.locator('[data-delete-file]')).toBeVisible()
  await expect(step.getByRole('button')).toHaveCount(0)
  return step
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
  const done = `Done. I deleted ${FILE} from the Library.`
  await expect(page.getByText(done)).toBeVisible()
  const step = await foldedStep(page, done, 'You chose to delete this file. Your Inhouse agent says in this task if it worked.')
  await step.screenshot({ path: test.info().outputPath('library-delete-folded.png') })
  await expect(await inLibrary(page)).toHaveCount(0)
})

test('Chat: Keep on the delete card deletes nothing', async ({ page }) => {
  const card = await askToDelete(page)
  await expect(card.getByRole('button', { name: 'Delete file' })).toBeVisible()
  await card.getByRole('button', { name: 'Keep it' }).click()
  await page.clock.runFor(30_000)
  const kept = `Nothing was deleted. ${FILE} is still in the Library.`
  await expect(page.getByText(kept)).toBeVisible()
  await foldedStep(page, kept, 'You kept this file.')
  await expect(await inLibrary(page)).toHaveCount(1)
})

test('Chat: answering the delete card from the keyboard keeps the keyboard in the task, not the page', async ({ page }) => {
  const card = await askToDelete(page)
  const del = card.getByRole('button', { name: 'Delete file' })
  await del.focus()
  await expect(del).toBeFocused()
  await page.keyboard.press('Enter')
  await page.clock.runFor(30_000)
  await expect(page.getByText(`Done. I deleted ${FILE} from the Library.`)).toBeVisible()
  // The card folded into its turn's steps as it settled: the keyboard lands on the composer, never the page.
  await expect(page.getByRole('textbox', { name: 'Message Inhouse' })).toBeFocused()
})

test('Chat: the delete card left unanswered deletes nothing', async ({ page }) => {
  await askToDelete(page)
  await expect(await inLibrary(page)).toHaveCount(1)
})

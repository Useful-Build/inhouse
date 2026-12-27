// End-to-end check that a workbook's sheet count and a PDF's page count reach the chat's file cards live and after a
// reload when the agent writes both files in the real runner container (openpyxl and reportlab). Runs on the per-PR
// sandbox deployment (E2E_TEST_BUILD_REMOTE) and skips on the local test build, which has no container.
import { expect, test } from '../support/test-build/index.js'
import { open, signInAs } from '../support/clients/real.js'
import { sendFromToday } from '../support/today-ask.js'
import { pickFast } from '../support/composer.js'

const ANSWER = 'Saved outputs/quarterly-numbers.xlsx and outputs/quarterly-summary.pdf.'

test('a three-sheet workbook and a two-page PDF made in the runner show their counts on the file cards live and after a reload', { tag: '@remote' }, async ({ page, context }) => {
  test.skip(!process.env.E2E_TEST_BUILD_REMOTE, 'a turn needs a container: this runs on the per-PR test deployment')
  test.setTimeout(240_000)

  await signInAs(context, 'dana')
  await open(page, 'dana', '#/today')
  await page.getByRole('textbox', { name: 'Ask Inhouse' }).fill('scenario:write-counted-files make a three-sheet workbook and a two-page PDF')
  await pickFast(page)
  await sendFromToday(page, () => page.getByRole('button', { name: 'Send', exact: true }).click())

  const log = page.getByRole('log', { name: 'Conversation' })
  const stored = log.getByText(ANSWER, { exact: true })
  const miss = page.getByText(/scripted model miss/)
  await expect(stored.or(miss).first()).toBeVisible({ timeout: 150_000 })
  expect(await miss.count()).toBe(0)

  const card = (name: string) => log.locator('[data-file-card]').filter({ hasText: name })
  await expect(card('quarterly-numbers.xlsx').locator('[data-file-line]')).toHaveText(/^Excel sheet · 3 sheets · \d+ KB$/, { timeout: 60_000 })
  await expect(card('quarterly-summary.pdf').locator('[data-file-line]')).toHaveText(/^PDF · 2 pages · \d+ KB$/, { timeout: 60_000 })

  // Wait for the turn to finish so the history projection lands in D1 before reloading.
  await expect(page.locator('[data-composer]').getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0, { timeout: 60_000 })
  await page.reload()

  await expect(stored).toBeVisible({ timeout: 60_000 })
  await expect(card('quarterly-numbers.xlsx').locator('[data-file-line]')).toHaveText(/^Excel sheet · 3 sheets · \d+ KB$/)
  await expect(card('quarterly-summary.pdf').locator('[data-file-line]')).toHaveText(/^PDF · 2 pages · \d+ KB$/)
})

// The change history's download on the test build, when the Worker can't serve it. It would fail if the click left the
// app for the raw error, said nothing, or saved the error as the file.
import { expect, test } from '../support/test-build/index.js'
import { open, signInAs } from '../support/clients/real.js'

test("A CSV download that fails says so and the page stays", async ({ page, context }) => {
  await signInAs(context, 'admin')
  await open(page, 'admin', '#/settings/team-audit')
  await page.route('**/api/audit/export.csv', route => route.fulfill({ status: 503, json: { error: { code: 'unavailable' } } }))
  let saved = 0
  page.on('download', () => { saved++ })
  await page.getByRole('button', { name: 'Download CSV' }).click()
  await expect(page.locator('[data-toast]').filter({ hasText: "The change history didn't download." })).toBeVisible()
  await expect(page.getByRole('heading', { level: 1, name: 'Change history' })).toBeVisible()
  expect(saved).toBe(0)
})

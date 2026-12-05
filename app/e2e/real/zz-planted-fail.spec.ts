// TEMPORARY (codebase health round, CH-09 and CH-11 negative proof): a planted failure in the real leg, after a page
// load, so the leg's artifact must hold its trace and failure screenshot. Removed in the next commit.
import { expect, test } from '../support/test-build/index.js'
import { open, signInAs } from '../support/clients/real.js'

test('planted failure, real leg', async ({ page, context }) => {
  await signInAs(context, 'admin')
  await open(page, 'admin', '#/settings/team-data')
  await expect(page.getByRole('heading', { name: 'A heading this page never has' })).toBeVisible({ timeout: 2_000 })
})

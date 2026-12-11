// Acceptance 4, Sign out: the account menu sends the browser to the Access logout path the client builds
// (src/agent/http/client.ts signOutUrl). The test build has no Access, so only the request is checked; the real
// Access logout is checked on the candidate deploy. It would fail if Sign out did nothing or went elsewhere, or left the
// saved session (drafts, view choices: src/state/store-session.ts) in this browser.
import type { Page } from '@playwright/test'
import { expect, test } from '../support/test-build/index.js'
import { open, signInAs, storedSession } from '../support/clients/real.js'
import { storedSignedInHint } from '../support/clients/signed-in-hint.js'

const LOGOUT = '/cdn-cgi/access/logout'

/** Opens the account menu and chooses Sign out. */
async function signOut(page: Page) {
  // On a phone the sidebar is a drawer behind the Menu button: wait for the button, then open it.
  if ((page.viewportSize()?.width ?? 1440) < 600) await page.getByRole('button', { name: 'Menu' }).click()
  await page.getByRole('complementary', { name: 'Sidebar' }).getByRole('button', { name: /account and settings/i }).click()
  await page.getByRole('menu', { name: 'Account' }).getByRole('menuitem', { name: 'Sign out', exact: true }).click()
}

test('Sign out goes to the Access logout path', async ({ page, context }) => {
  test.skip(!!process.env.E2E_TEST_BUILD_REMOTE, 'per-PR hosts have no Access, so the edge answers /cdn-cgi/access/logout without the app\'s CSP; proven by the local test-build suite, and the real logout on the candidate (behind Access)')
  await signInAs(context, 'admin')
  await open(page, 'admin', '#/today')
  const logout = page.waitForRequest(r => new URL(r.url()).pathname === LOGOUT && r.isNavigationRequest())
  await signOut(page)
  await logout
})

test('Sign out removes the saved session from this browser, the latest draft included, and the signed-in hint', async ({ page, context }) => {
  // The logout page is the test's own (same origin, so its storage can be read there); Access's own is the candidate's.
  await page.route(`**${LOGOUT}`, route => route.fulfill({
    status: 200, contentType: 'text/html', headers: { 'Content-Security-Policy': "default-src 'none'" },
    body: '<!DOCTYPE html><title>Signed out</title><p>Signed out</p>',
  }))
  await signInAs(context, 'admin')
  await open(page, 'admin', '#/today')
  const field = page.locator('[data-composer]').getByRole('textbox')
  await field.fill('a draft that stays with this person')
  const saved = () => storedSession(page)
  await expect.poll(saved, { message: 'the draft is saved' }).toContain('a draft that stays with this person')
  expect(await storedSignedInHint(page), 'the app left the signed-in hint').toBe('1')
  // A later draft (its save may or may not have run yet): leaving the page must not write it back. The case of a save
  // still waiting, and of another tab's, is src/state/session-product.test.ts.
  await field.fill('typed a moment before signing out')
  await signOut(page)
  await page.waitForURL(`**${LOGOUT}`)
  await expect(page.getByText('Signed out')).toBeVisible()
  expect(await saved(), 'the saved session is gone').toBeNull()
  // The next load shows the plain loading screen, not the shell's frame (src/shell/start-screen.ts).
  expect(await storedSignedInHint(page), 'the signed-in hint is gone').toBeNull()
})

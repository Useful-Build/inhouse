// The product has no stages (decision "Master plan: one agent", plan note N17). The seed still stores the
// technical `stage` setting as Watch; the product leaves it unread and pins its view to the Act view until M5. Replaces
// stage-from-server.spec.ts, which proved the product read that setting. Ways it can fail, written first:
//  1. a page, the Settings menu or the command palette shows a stage word ("Watch", "Act", "Run", "stage") or a stage tag
//     (a lock badge whose screen reader text says "included in a later stage");
//  2. Stage and plan is still in the Settings menu, or a link to it still opens it;
//  3. the view follows the stored Watch: Approvals shows the "In Act, ..." block, or Spending limits' Pause button is
//     locked (it works from Act), or a click on it doesn't pause and resume the brand;
//  4. a skill's page still shows the stage it works from.
// The audit log is not walked: it is history, and lines written before the retirement keep their words.
import type { Page } from '@playwright/test'
import { expect, test } from '../support/test-build/index.js'
import { open, signInAs } from '../support/clients/real.js'
import { actor, call } from '../api/kit.ts'

const phone = (page: Page) => (page.viewportSize()?.width ?? 1440) < 600
/** A stage word as the old screens wrote one. "Run now" (a routine's button) is an action, not the stage. */
const STAGE_NAME = /\b(Watch|Act|Run)\b(?! now)/
const STAGE_WORD = /\bstages?\b/i

/**
 * Every word on the page, hidden ones included (a tag's screen reader text, a closed drawer), once `ready` shows. `skip`:
 * parts that are someone's own words, not the app's (a skill's instructions to the agent say "Run `python3`").
 */
async function expectNoStageWords(page: Page, where: string, skip?: string) {
  const text = await page.locator('body').evaluate((b, sel) => {
    const copy = b.cloneNode(true) as HTMLElement
    if (sel) copy.querySelectorAll(sel).forEach(e => e.remove())
    return copy.textContent ?? ''
  }, skip)
  expect(text, `${where} names a stage`).not.toMatch(STAGE_NAME)
  expect(text, `${where} says "stage"`).not.toMatch(STAGE_WORD)
}

test('The view is pinned to Act whatever the stored stage: Approvals has no "In Act" block, and Pause pauses and resumes', async ({ page, context, request }) => {
  await signInAs(context, 'admin')
  await open(page, 'admin', '#/approvals')
  await expect(page.getByRole('heading', { level: 1, name: 'Approvals', exact: true })).toBeVisible()
  await expectNoStageWords(page, 'Approvals')

  // Pause is offered at Act (it was locked at the stored Watch): a click pauses the brand, the next resumes it, each
  // through its route (36, 37). The specs run one at a time; the brand is resumed whatever happens.
  const admin = actor('admin')
  try {
    await open(page, 'admin', '#/settings/team-spend')
    await expect(page.getByRole('heading', { level: 1, name: 'Spending limits', exact: true })).toBeVisible()
    const main = page.getByRole('main')
    const pause = main.getByRole('button', { name: 'Pause Inhouse agent', exact: true })
    await expect(pause).toBeEnabled()
    const posted = (path: string) => page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === path)
    const [paused] = await Promise.all([posted('/api/pause'), pause.click()])
    expect(paused.status()).toBe(200)
    await expect(page.locator('[data-toast]').filter({ hasText: 'Your Inhouse agent is paused.' })).toBeVisible()
    expect(((await call(request, admin, 'GET', '/api/pause')).json as { paused: boolean }).paused).toBe(true)
    const resume = main.getByRole('button', { name: 'Resume Inhouse agent', exact: true })
    const [resumed] = await Promise.all([posted('/api/resume'), resume.click()])
    expect(resumed.status()).toBe(200)
    await expect(main.getByRole('button', { name: 'Pause Inhouse agent', exact: true })).toBeVisible()
    expect(((await call(request, admin, 'GET', '/api/pause')).json as { paused: boolean }).paused).toBe(false)
  } finally {
    expect((await call(request, admin, 'POST', '/api/resume', { json: {} })).status).toBe(200)
  }
})

test("The account menu's Team settings opens the Inhouse agent page, not Stage and plan", async ({ page, context }) => {
  await signInAs(context, 'admin')
  await open(page, 'admin', '#/today')
  if (phone(page)) await page.getByRole('button', { name: 'Menu' }).click()
  await page.getByRole('complementary', { name: 'Sidebar' }).getByRole('button', { name: /account and settings/i }).click()
  await page.getByRole('menu', { name: 'Account' }).getByRole('menuitem', { name: 'Team settings', exact: true }).click()
  // A phone shows the Settings menu first; a computer the page itself.
  if (!phone(page)) await expect(page.getByRole('heading', { level: 1, name: 'Inhouse agent', exact: true })).toBeVisible()
  await expect(page).toHaveURL(/#\/settings(\/team-agent)?$/)
  await expect(page.locator('[data-toast]').filter({ hasText: "That page doesn't exist" })).toHaveCount(0)
})

// The demo catch-up's PR 3 on a phone (390px), in both themes: Approvals' "Questions for you", Shopify's actions, the
// batch that partly went out in its chat and its full list, and Approvals as a member. It would fail if a question, a
// ceiling row, a card or the sheet scrolled sideways or clipped, an answer didn't close its question, the full list didn't
// mark the items that didn't go out, or axe (WCAG 2.1 A and AA) found anything. Desktop: src/agent/mock.questions-ceiling.test.ts and e2e/real/ceiling-ui.spec.ts.
import type { Locator, Page } from '@playwright/test'
import { expect, test } from './support/fx.js'
import { checked, startDemo } from './support/checks.js'

const CHAT_Q = 'Should I post the Wholesale heads-up in #ops-alerts for every wholesale order, or only for orders over $1,000?'
const LOYALTY = 'Tag 450 orders as “Loyalty”'
const REFUND = 'Refund $238.00 (USD) on order 4838'

const go = (page: Page, hash: string) => page.evaluate(h => { location.hash = h }, hash)
const cardOf = (page: Page, title: string) => page.locator('[data-action-card]').filter({ has: page.getByRole('heading', { name: title, exact: true }) })
/** Every element the selector finds lies inside the screen's width. */
async function fits(page: Page, selector: string) {
  const width = page.viewportSize()!.width
  const boxes = await page.locator(selector).evaluateAll(els => els.map(e => { const r = e.getBoundingClientRect(); return [r.left, r.right] }))
  expect(boxes.length).toBeGreaterThan(0)
  for (const [left, right] of boxes) { expect(left).toBeGreaterThanOrEqual(0); expect(right).toBeLessThanOrEqual(width) }
}
/** Scrolls the full list to its end until every row is read (it reads 100 more each time its end shows). */
async function readAll(sheet: Locator, n: number) {
  const list = sheet.locator('[data-sheet-list]')
  await expect.poll(async () => { await list.evaluate(el => { el.scrollTop = el.scrollHeight }); return sheet.locator('[data-item]').count() }, { timeout: 30_000 }).toBe(n)
}

for (const theme of ['light', 'dark'] as const) {
  test(`Approvals on a phone: the two questions fit, and an answer closes its question (${theme})`, async ({ page }) => {
    await startDemo(page, '#/approvals', theme)
    const questions = page.locator('[data-question]')
    await expect(questions).toHaveCount(2)
    await fits(page, '[data-question]')
    await checked(page, `demo-questions-phone-${theme}`, { fullPage: true })
    await page.locator('[data-question]').filter({ has: page.getByRole('heading', { name: CHAT_Q, exact: true }) }).getByRole('button', { name: 'Every wholesale order', exact: true }).click()
    await expect(page.locator('[data-question="answered"]')).toContainText('You answered: Every wholesale order')
  })

  test(`Shopify actions fit a phone, and a change shows its limits (${theme})`, async ({ page }) => {
    await startDemo(page, '#/settings/team-ceiling', theme)
    // The page's old address opens Shopify's Permissions: six reads and twelve changes, whose limits open under each.
    await page.locator('main').getByRole('button', { name: 'Show all 12', exact: true }).click()
    await expect(page.locator('main [data-ability]')).toHaveCount(18)
    await page.locator('main').getByRole('button', { name: 'Show limits for Add tags to orders', exact: true }).click()
    await expect(page.locator('main').getByRole('button', { name: 'Edit limits: Add tags to orders', exact: true })).toBeVisible()
    await fits(page, 'main [data-ability]')
    await checked(page, `demo-ceiling-phone-${theme}`, { fullPage: true })
  })

  test(`the batch that partly went out fits a phone, and its full list marks the 3 that did not (${theme})`, async ({ page }) => {
    await startDemo(page, '#/chats/loyalty-tags', theme)
    const card = cardOf(page, LOYALTY)
    await expect(card).toContainText('Sent. 447 of 450 went out. 3 didn’t go out.')
    await fits(page, '[data-action-card]')
    await checked(page, `demo-batch-partly-sent-phone-${theme}`, { fullPage: true })
    await card.getByRole('button', { name: `See all 450: ${LOYALTY}` }).click()
    const sheet = page.getByRole('dialog', { name: LOYALTY })
    await readAll(sheet, 450)
    await expect(sheet.locator('[data-item-state="failed"]')).toHaveCount(3)
    await sheet.locator('[data-item-state="failed"]').first().scrollIntoViewIfNeeded()
    await checked(page, `demo-batch-partly-sent-list-phone-${theme}`, { fullPage: true })
  })

  test(`View as Member on a phone: the refund waits for an admin and can be withdrawn (${theme})`, async ({ page }) => {
    await startDemo(page, '#/approvals', theme)
    await expect(page.locator('[data-action-card]').first()).toBeVisible()
    await page.getByRole('button', { name: /^Demo switches:/ }).click()
    const panel = page.getByRole('dialog', { name: 'Demo switches' })
    await panel.getByRole('radio', { name: 'Member', exact: true }).click()
    await expect(panel.getByRole('radio', { name: 'Member', exact: true })).toBeChecked()
    await panel.getByRole('button', { name: 'Close demo switches' }).click()
    await expect(cardOf(page, REFUND)).toContainText('Waiting for an admin')
    await expect(cardOf(page, REFUND).locator('[data-card-actions] button')).toHaveText(['Withdraw'])
    await fits(page, '[data-action-card]')
    await checked(page, `demo-approvals-member-phone-${theme}`, { fullPage: true })
    await go(page, '#/settings/you-permissions')
    // Sam's own: Add stock, and the Monday reorder list's posts.
    await expect(page.locator('main [data-permission]')).toHaveCount(2)
  })
}

// Stage 1 M3-U in the demo, on a phone (390px): the batch card in its chat and its full list, a bottom sheet, in both
// themes. It would fail if the card or the sheet scrolled sideways or clipped, the sheet didn't list every change, its
// Approve didn't name and cover what it showed, or axe (WCAG 2.1 A and AA) found anything. Desktop: src/agent/mock-actions.test.ts and e2e/real/batch-ui.spec.ts.
import type { Locator, Page } from '@playwright/test'
import { expect, test } from './support/fx.js'
import { checked, startDemo } from './support/checks.js'

const BATCH = 'Tag 450 orders as “VIP”'
const APPROVE = 'Approve all 450'

/** Scrolls the full list to its end until every row is read (it reads 100 more each time its end shows). */
async function readAll(sheet: Locator, n: number) {
  const list = sheet.locator('[data-sheet-list]')
  await expect.poll(async () => { await list.evaluate(el => { el.scrollTop = el.scrollHeight }); return sheet.locator('[data-item]').count() }, { timeout: 30_000 }).toBe(n)
}
const batchCard = (page: Page) => page.locator('[data-action-card]').filter({ has: page.getByRole('heading', { name: BATCH }) })

for (const theme of ['light', 'dark'] as const) {
  test(`the batch card fits a phone in its chat, and its full list is a bottom sheet (${theme})`, async ({ page }) => {
    await startDemo(page, '#/chats/vip-tags', theme)
    const card = batchCard(page)
    await expect(card.locator('[data-card-more]')).toHaveText('and 448 moreSee all 450')
    await card.scrollIntoViewIfNeeded()
    const box = (await card.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width)
    await checked(page, `demo-batch-chat-phone-${theme}`)

    await card.getByRole('button', { name: `See all 450: ${BATCH}` }).click()
    const sheet = page.getByRole('dialog', { name: BATCH })
    await readAll(sheet, 450)
    await sheet.locator('[data-item]').nth(200).scrollIntoViewIfNeeded()
    await checked(page, `demo-batch-sheet-phone-${theme}`)
    await sheet.getByRole('button', { name: APPROVE }).click()
    // It goes out at once: no countdown and no Undo on the card.
    await expect(page.locator('[data-toast]').filter({ hasText: "Approved 450. They're going out now." })).toBeVisible()
    await expect(card.getByRole('timer')).toHaveCount(0)
    await expect(card.getByRole('button', { name: /^Undo/ })).toHaveCount(0)
  })
}

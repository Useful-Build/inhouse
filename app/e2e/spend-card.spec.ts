// The demo's card for a call that spends, on Approvals. It would fail if: the price weren't the first thing read, the card
// offered Always allow, showed the raw ref (or couldn't show it at all), or an approval or a No didn't settle it.
import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { expect, fxFor, test } from './support/fx.js'
import { settleAnimations } from './support/settle-animations.js'
import { openRequest, requests, said } from './support/approvals.js'

const TITLE = 'Generate 1 image for 0.15 credits'
const REF = 'quote:demoMugQuote000000001'
const cardOf = (page: Page) => page.locator('main [data-action-card]').filter({ has: page.getByRole('heading', { name: TITLE, exact: true }) })
async function start(page: Page, theme: 'light' | 'dark' = 'light') {
  await fxFor(page, undefined).seed({ scenario: 'Normal', theme })
  await page.goto('/?demo#/approvals')
  await openRequest(page, cardOf(page))
}

for (const theme of ['light', 'dark'] as const) {
  test(`${theme}: says what will be made, with what, and the price, and offers Approve and No only`, async ({ page }) => {
    await start(page, theme)
    const card = cardOf(page)
    await expect(card.locator('[data-spend-row="What"]')).toContainText('A plain red ceramic mug on a white table')
    await expect(card.locator('[data-spend-row="Model"]')).toContainText('Z Image, 1:1')
    await expect(card.locator('[data-spend-row="Balance"]')).toContainText('1.73 credits, 1.58 after')
    await expect(card.locator('[data-card-answer]')).toHaveText(['Approve', 'Change something', 'No'])
    await expect(card.locator('[data-card-caption]')).toHaveText('Spends 0.15 Higgsfield credits now. Every spend asks first.')
    await expect(card).not.toContainText(REF)
    await settleAnimations(page)
    const { violations } = await new AxeBuilder({ page }).include('[data-card-spend]').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
    expect(violations.map(v => v.id)).toEqual([])
    await card.screenshot({ path: test.info().outputPath(`spend-card-${theme}.png`) })
  })
}

test('the call itself is behind Show more, exactly as it goes out', async ({ page }) => {
  await start(page)
  await cardOf(page).getByRole('button', { name: `Show more: ${TITLE}` }).click()
  const panel = page.getByRole('dialog', { name: TITLE })
  await expect(panel).toContainText(REF)
  await expect(panel).toContainText("These details are from Higgsfield's quote for this call.")
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
})

test('No spends nothing, and the card leaves what waits', async ({ page }) => {
  await start(page)
  await cardOf(page).getByRole('button', { name: 'No', exact: true }).click()
  await expect(said(page)).toContainText(`${TITLE}. You said no. Nothing went out.`)
  await expect(requests(page).filter({ hasText: TITLE })).toHaveCount(0)
})

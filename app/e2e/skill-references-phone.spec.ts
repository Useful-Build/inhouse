// A skill's reference files on a phone (the desktop flows are skill-references.spec.ts): the Pages list comes under the
// instructions, each page opens in place of them, and nothing scrolls sideways.
import type { Page } from '@playwright/test'
import { expect, test, type Fx } from './support/fx.js'

async function start(page: Page, fx: Fx) {
  await fx.seed({})
  await page.goto('/?demo#/skills/reorder-check')
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
}
const pages = (page: Page) => page.locator('[data-skill-file]')
const sideways = (page: Page) => page.evaluate(() => Math.max(...[document.documentElement, document.querySelector('main')!].map(e => e.scrollWidth - e.clientWidth)))

test('Reference pages on a phone: each one is listed, and one open fits the screen', async ({ fx, page }) => {
  await start(page, fx)
  await expect(pages(page)).toHaveText([/Instructions$/, /Supplier terms$/, /Seasonal demand$/, /Stock alerts$/])
  await expect.poll(() => sideways(page)).toBeLessThanOrEqual(1)
  await pages(page).nth(2).click()
  await expect(page.getByRole('heading', { name: 'Outdoor packs' })).toBeVisible()
  await expect.poll(() => sideways(page)).toBeLessThanOrEqual(1)
})

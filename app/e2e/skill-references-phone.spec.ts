// A skill's reference files on a phone (U-09; the desktop flows are skill-references.spec.ts): each trigger is at least 44px
// tall, the path wraps under the title, an open section's text fits, and nothing scrolls sideways.
import type { Page } from '@playwright/test'
import { expect, test, type Fx } from './support/fx.js'

async function start(page: Page, fx: Fx) {
  await fx.seed({})
  await page.goto('/?demo#/skills/reorder-check')
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
}
const triggers = (page: Page) => page.getByRole('group', { name: 'References' }).getByRole('button')
const sideways = (page: Page) => page.evaluate(() => Math.max(...[document.documentElement, document.querySelector('main')!].map(e => e.scrollWidth - e.clientWidth)))

test('References on a phone: closed rows are 44px or taller and the path sits under the title; one open fits the screen', async ({ fx, page }) => {
  await start(page, fx)
  await expect(triggers(page)).toHaveCount(3)
  for (const t of await triggers(page).all()) {
    expect((await t.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    await expect(t).toHaveAttribute('aria-expanded', 'false')
  }
  // The title and the path are on two lines (the path's top is below the title's bottom).
  const title = (await triggers(page).nth(1).getByText('Seasonal demand', { exact: true }).boundingBox())!
  const path = (await triggers(page).nth(1).getByText('references/seasonal-demand.md', { exact: true }).boundingBox())!
  expect(path.y).toBeGreaterThanOrEqual(title.y + title.height - 1)
  await expect.poll(() => sideways(page)).toBeLessThanOrEqual(1)
  await triggers(page).nth(1).click()
  await expect(page.getByRole('heading', { name: 'Outdoor packs' })).toBeVisible()
  await expect.poll(() => sideways(page)).toBeLessThanOrEqual(1)
})

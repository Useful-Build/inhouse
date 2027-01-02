// A skill's reference files, in the demo (desktop; the phone is skill-references-phone.spec.ts). The sample Reorder check, a person's skill, has
// three, listed under Pages beside the instructions. Ways it could fail, written first:
//  1. the page starts on a reference, or a reference's text is in the page while another one shows (the markdown is built
//     only for the one that's open);
//  2. opening one leaves the instructions or another reference beside it, or shows its words as plain lines instead of headings;
//  3. a reload keeps a reference open (nothing is saved);
//  4. the pages can't be opened from the keyboard alone;
//  5. axe finds a problem in either state, light or dark;
//  6. a skill with no reference files shows a Pages list.
import AxeBuilder from '@axe-core/playwright'
import type { Locator, Page } from '@playwright/test'
import { routeReady } from './support/clients/mock.js'
import { expect, test, type Fx, type Theme } from './support/fx.js'
import { settleAnimations } from './support/settle-animations.js'

async function start(page: Page, fx: Fx, hash: string, theme: Theme = 'light') {
  await fx.seed({ theme })
  await page.goto('/?demo' + hash)
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
  // The instructions are read after the page draws, and their formatted view loads its code lazily: wait for the page
  // shell's lazy chunks before a test reads or clicks.
  await expect(page.getByRole('article', { name: 'Instructions' })).toBeVisible()
  await routeReady(page)
}
/** The Pages list's rows: the instructions first, then each reference. */
const pages = (page: Page) => page.locator('[data-skill-file]')
const open = (page: Page, name: string) => pages(page).filter({ hasText: name }).click()
/** The one row marked as the page that shows. */
const expectShown = async (page: Page, name: string) => {
  await expect(page.locator('[data-skill-file][aria-current="true"]')).toHaveText([new RegExp(`${name}$`)])
  await expect(page.getByRole('heading', { level: 2, name, exact: true })).toBeVisible()
}
/** Text only one of the reference files holds (none is in the skill's instructions). */
const SEASONAL = 'Sales climb from March and peak in June.'
const SUPPLIER = 'Closed for the first week of February.'
const ALERTS = 'Lead with the number'
const pageText = (page: Page) => page.locator('body').evaluate(b => b.textContent ?? '')

test('Reorder check: its three reference pages are listed, and none of their text is in the page', async ({ fx, page }) => {
  await start(page, fx, '#/skills/reorder-check')
  await expect(page.getByRole('article', { name: 'Instructions' }).getByRole('heading', { level: 2, name: 'Ground rules' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Pages', exact: true })).toBeVisible()
  await expect(pages(page)).toHaveText([/Instructions$/, /Supplier terms$/, /Seasonal demand$/, /Stock alerts$/])
  await expectShown(page, 'Instructions')
  const text = await pageText(page)
  for (const t of [SEASONAL, SUPPLIER, ALERTS]) expect(text, t).not.toContain(t)
})

test('opening one shows its text as headings in place of the instructions; a reload is back at the instructions', async ({ fx, page }) => {
  await start(page, fx, '#/skills/reorder-check')
  await open(page, 'Seasonal demand')
  await expectShown(page, 'Seasonal demand')
  const shown = page.getByRole('article', { name: 'Seasonal demand' })
  await expect(shown.getByRole('heading', { name: 'Outdoor packs' })).toBeVisible()
  await expect(shown.getByRole('heading', { name: 'After a sale' })).toBeVisible()
  await expect(shown).toContainText(SEASONAL)
  // One at a time: the instructions and the other references are out of the page.
  await expect(page.getByRole('article')).toHaveCount(1)
  const text = await pageText(page)
  expect(text).not.toContain(SUPPLIER)
  expect(text).not.toContain(ALERTS)
  // Another one takes its place, and a table in a reference reads as a table.
  await open(page, 'Stock alerts')
  await expectShown(page, 'Stock alerts')
  await expect(page.getByRole('article', { name: 'Stock alerts' }).getByRole('table')).toBeVisible()
  expect(await pageText(page)).not.toContain(SEASONAL)
  // Nothing is saved: a reload is back at the instructions.
  await page.reload()
  await expect(pages(page)).toHaveCount(4)
  await expectShown(page, 'Instructions')
  expect(await pageText(page)).not.toContain(ALERTS)
})

test('the keyboard alone opens a page, goes to the next one and back to the instructions', async ({ fx, page }) => {
  await start(page, fx, '#/skills/reorder-check')
  await expect(pages(page)).toHaveCount(4)
  await pages(page).nth(1).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('article', { name: 'Supplier terms' })).toContainText(SUPPLIER)
  // The row keeps the focus, so Tab goes on to the next page.
  await expect(pages(page).nth(1)).toBeFocused()
  await settleAnimations(page)
  const before = await pages(page).nth(2).boundingBox()
  await page.keyboard.press('Tab')
  await expect(pages(page).nth(2)).toBeFocused()
  await page.keyboard.press('Space')
  await expect(page.getByRole('article', { name: 'Seasonal demand' })).toContainText(SEASONAL)
  // Opening a page never moves its list.
  await settleAnimations(page)
  await expect.poll(async () => (await pages(page).nth(2).boundingBox())?.y).toBe(before!.y)
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Shift+Tab')
  await expect(pages(page).nth(0)).toBeFocused()
  await page.keyboard.press('Enter')
  await expectShown(page, 'Instructions')
})

test('a skill with no reference files has no Pages list', async ({ fx, page }) => {
  await start(page, fx, '#/skills/stuck-order-nudge')
  await expect(page.getByRole('article', { name: 'Instructions' })).toContainText('When to use')
  await expect(page.getByRole('heading', { name: 'Pages', exact: true })).toHaveCount(0)
  await expect(pages(page)).toHaveCount(0)
})

test("a brand skill's instructions stay open, with no How it works fold", async ({ fx, page }) => {
  await fx.seed({})
  await page.goto('/?demo#/skills/return-reason-summary')
  await expect(page.getByRole('heading', { level: 1, name: 'Return reason summary' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'How it works' })).toHaveCount(0)
  await expect(page.getByRole('article', { name: 'Instructions' })).toContainText('When to use')
})

for (const theme of ['light', 'dark'] as const) {
  test(`axe finds nothing on the page with the references closed, or with one open (${theme})`, async ({ fx, page }) => {
    await start(page, fx, '#/skills/reorder-check', theme)
    const scan = async (what: string, ready: Locator) => {
      await expect(ready).toBeVisible()
      await settleAnimations(page)
      const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
      expect(violations.map(v => `${v.id}: ${v.nodes.map(n => n.target.join(' ')).join(', ')}`), what).toEqual([])
    }
    await scan('closed', pages(page).nth(2))
    await open(page, 'Seasonal demand')
    await scan('one open', page.getByRole('heading', { name: 'Outdoor packs' }))
  })
}

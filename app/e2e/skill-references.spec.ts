// A skill's reference files (U-09), in the demo (desktop; the phone is skill-references-phone.spec.ts). The sample Reorder
// check has three. Ways it could fail, written first:
//  1. a section starts open, or its text is in the page before it is opened or after it is closed (the markdown is built only while open);
//  2. opening one opens or closes another, or shows its words as plain lines instead of headings;
//  3. a reload keeps a section open (nothing is saved);
//  4. the sections can't be used from the keyboard alone (Enter, Space, the arrows between triggers);
//  5. axe finds a problem in either state, light or dark;
//  6. a skill with no reference files shows an empty "References" heading.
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
  await expect(page.getByRole('button', { name: 'How it works' })).toBeVisible()
  await routeReady(page)
}
const references = (page: Page) => page.getByRole('group', { name: 'References' })
const triggers = (page: Page) => references(page).getByRole('button')
/** Text only the second reference file holds (not in the skill's instructions). */
const SEASONAL = 'Sales climb from March and peak in June.'
const SUPPLIER = 'Closed for the first week of February.'
const ALERTS = 'Lead with the number'
const pageText = (page: Page) => page.locator('body').evaluate(b => b.textContent ?? '')
const expectAllClosed = async (page: Page) => {
  for (const t of await triggers(page).all()) await expect(t).toHaveAttribute('aria-expanded', 'false')
}

test('Reorder check: three references, all closed, none of their text in the page', async ({ fx, page }) => {
  await start(page, fx, '#/skills/reorder-check')
  // A built-in starts with its instructions folded: no code shows until How it works is opened.
  const how = page.getByRole('button', { name: 'How it works' })
  await expect(how).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByRole('article')).toHaveCount(0)
  expect(await pageText(page)).not.toContain('Ground rules')
  await how.click()
  // The instructions are there first, then the references under them.
  await expect(page.getByRole('article', { name: 'How it works' }).getByRole('heading', { level: 2, name: 'Ground rules' })).toBeVisible()
  await expect(page.getByRole('heading', { name: /^References\s*·\s*3$/ })).toBeVisible()
  await expect(triggers(page)).toHaveCount(3)
  await expect(triggers(page).nth(0)).toContainText('Supplier terms')
  await expect(triggers(page).nth(0)).toContainText('references/supplier-terms.md')
  await expect(triggers(page).nth(1)).toContainText('Seasonal demand')
  await expect(triggers(page).nth(2)).toContainText('Stock alerts')
  await expectAllClosed(page)
  const text = await pageText(page)
  for (const t of [SEASONAL, SUPPLIER, ALERTS]) expect(text, t).not.toContain(t)
})

test('opening one shows its text as headings and leaves the others closed; reload closes it again', async ({ fx, page }) => {
  await start(page, fx, '#/skills/reorder-check')
  await expect(triggers(page)).toHaveCount(3)
  await triggers(page).nth(1).click()
  await expect(triggers(page).nth(1)).toHaveAttribute('aria-expanded', 'true')
  const open = page.getByRole('region', { name: /Seasonal demand/ })
  await expect(open.getByRole('heading', { name: 'Outdoor packs' })).toBeVisible()
  await expect(open.getByRole('heading', { name: 'After a sale' })).toBeVisible()
  await expect(open).toContainText(SEASONAL)
  await expect(triggers(page).nth(0)).toHaveAttribute('aria-expanded', 'false')
  await expect(triggers(page).nth(2)).toHaveAttribute('aria-expanded', 'false')
  const text = await pageText(page)
  expect(text).not.toContain(SUPPLIER)
  expect(text).not.toContain(ALERTS)
  // Several can be open at once, and a table in a reference reads as a table.
  await triggers(page).nth(2).click()
  await expect(page.getByRole('region', { name: /Stock alerts/ }).getByRole('table')).toBeVisible()
  await expect(triggers(page).nth(1)).toHaveAttribute('aria-expanded', 'true')
  // Closing takes its text out of the page; opening it again brings it back.
  await triggers(page).nth(1).click()
  await expect(open).toHaveCount(0)
  expect(await pageText(page)).not.toContain(SEASONAL)
  await triggers(page).nth(1).click()
  await expect(open.getByRole('heading', { name: 'Outdoor packs' })).toBeVisible()
  // Nothing is saved: a reload closes them all.
  await page.reload()
  await expect(triggers(page)).toHaveCount(3)
  await expectAllClosed(page)
  expect(await pageText(page)).not.toContain(SEASONAL)
})

test('the keyboard alone opens, moves between and closes the sections', async ({ fx, page }) => {
  await start(page, fx, '#/skills/reorder-check')
  await expect(triggers(page)).toHaveCount(3)
  await triggers(page).first().focus()
  await page.keyboard.press('Enter')
  await expect(triggers(page).nth(0)).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByRole('region', { name: /Supplier terms/ })).toContainText(SUPPLIER)
  await page.keyboard.press('ArrowDown')
  await expect(triggers(page).nth(1)).toBeFocused()
  await page.keyboard.press('Space')
  await expect(triggers(page).nth(1)).toHaveAttribute('aria-expanded', 'true')
  await page.keyboard.press('ArrowDown')
  await expect(triggers(page).nth(2)).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('ArrowUp')
  await expect(triggers(page).nth(0)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(triggers(page).nth(0)).toHaveAttribute('aria-expanded', 'false')
  // Opening a section never moves the page: the trigger stays where it was.
  await settleAnimations(page)
  await triggers(page).nth(2).focus()
  const before = await triggers(page).nth(2).boundingBox()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('region', { name: /Stock alerts/ })).toBeVisible()
  await settleAnimations(page)
  await expect.poll(async () => (await triggers(page).nth(2).boundingBox())?.y).toBe(before!.y)
})

test('a skill with no reference files has no References section', async ({ fx, page }) => {
  await start(page, fx, '#/skills/morning-check')
  await page.getByRole('button', { name: 'How it works' }).click()
  await expect(page.getByRole('article', { name: 'How it works' })).toContainText('When to use')
  await expect(page.getByRole('heading', { name: /References/ })).toHaveCount(0)
  await expect(references(page)).toHaveCount(0)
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
      // The try-it button's name is longer than its visible words (a known mismatch, a11y.spec.ts excludes it on the other skill pages): left out here too, everything else is scanned.
      const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).exclude('[data-skill-try]').analyze()
      expect(violations.map(v => `${v.id}: ${v.nodes.map(n => n.target.join(' ')).join(', ')}`), what).toEqual([])
    }
    await scan('closed', triggers(page).nth(1))
    await triggers(page).nth(1).click()
    await scan('one open', page.getByRole('heading', { name: 'Outdoor packs' }))
  })
}

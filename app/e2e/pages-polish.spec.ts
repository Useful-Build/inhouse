// PR 7, Pages and windows, at 1440: pause a tool and see its Read and Draft change; every page on First day and while
// Loading shows a real state; a Run now lands in a routine's Last runs with its result. The phone twin is
// pages-polish-phone.spec.ts, and the checks are in pages-polish-checks.ts.
import { expect, test } from './support/fx.js'
import { pagesPolish } from './pages-polish-checks.js'

pagesPolish(test, 'desktop')

const LATER_WRITES = [['product.stop_overselling', 'Stop overselling'], ['product.allow_overselling', 'Allow overselling'], ['product.pause_selling', 'Pause selling'], ['product.resume_selling', 'Resume selling'], ['order.hold', 'Hold orders'], ['order.release_hold', 'Release order holds']] as const

for (const width of [1440, 1024]) {
  test(`Models (desktop ${width}): one "Thinking effort" caption, over the first picker`, async ({ page, fx }) => {
    await page.setViewportSize({ width, height: 900 })
    await fx.seed({ once: false })
    await page.goto('/?demo#/settings/team-modes')
    // One caption shows: above the picker column on a wide card, above the first picker when rows wrap.
    const visible = page.getByText('Thinking effort', { exact: true }).filter({ visible: true })
    await expect(visible).toHaveCount(1)
    const cap = (await visible.boundingBox())!
    const picker = (await page.getByRole('combobox', { name: /^Thinking effort: / }).first().boundingBox())!
    expect(cap.x < picker.x + picker.width && picker.x < cap.x + cap.width).toBe(true)
    expect(cap.y + cap.height).toBeLessThanOrEqual(picker.y)
  })
}

test("Shopify's tool page (desktop): every read and write is listed with its state; an admin switches a write and opens its limits; a member reads it with nothing to press", async ({ page, fx }) => {
  await fx.seed({ scenario: 'Normal' })
  await page.goto('/?demo#/tools/shopify')
  const main = page.getByRole('main')
  const rows = main.locator('[data-ability]')
  await expect(rows).toHaveCount(18)
  for (const [key, title] of [['orders_search', 'Find orders'], ['order_get', 'Open an order'], ['products_search', 'Find products'], ['inventory_levels_get', 'Check stock'], ['refunds_search', 'Find refunds'], ['returns_search', 'Find returns']]) {
    await expect(main.locator(`[data-ability="${key}"]`)).toContainText(title)
    await expect(main.locator(`[data-ability="${key}"]`)).toContainText('On')
    await expect(main.locator(`[data-ability="${key}"]`).getByRole('switch')).toHaveCount(0)
  }
  // An admin: a switch on each write, which asks before it turns one off, and a way to its limits.
  const tag = main.locator('[data-ability="shopify.order.tag_add"]')
  await expect(tag).toContainText('Add tags to orders')
  await expect(main.getByRole('switch')).toHaveCount(12)
  for (const [key, title] of LATER_WRITES) await expect(main.locator(`[data-ability="shopify.${key}"]`).getByRole('switch', { name: title, exact: true })).toBeChecked()
  await expect(tag.getByRole('switch', { name: 'Add tags to orders' })).toBeChecked()
  await tag.getByRole('switch', { name: 'Add tags to orders' }).click()
  await page.getByRole('dialog', { name: 'Turn off “Add tags to orders”?' }).or(page.getByRole('alertdialog', { name: 'Turn off “Add tags to orders”?' })).getByRole('button', { name: 'Turn off' }).click()
  await expect(page.locator('[data-toast]').filter({ hasText: 'Add tags to orders is off.' })).toBeVisible()
  await expect(tag.getByRole('switch', { name: 'Add tags to orders' })).not.toBeChecked()
  await tag.getByRole('switch', { name: 'Add tags to orders' }).click()
  await expect(tag.getByRole('switch', { name: 'Add tags to orders' })).toBeChecked()
  await tag.getByRole('button', { name: 'Edit limits: Add tags to orders' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Actions and limits', exact: true })).toBeVisible()
  // A member: the same rows and states, read only.
  await page.evaluate(() => { location.hash = '#/tools/shopify' })
  await page.getByRole('button', { name: /^Demo switches:/ }).click()
  const panel = page.getByRole('dialog', { name: 'Demo switches' })
  await panel.getByRole('radio', { name: 'Member', exact: true }).click()
  await panel.getByRole('button', { name: 'Close demo switches' }).click()
  await expect(rows).toHaveCount(18)
  await expect(main.getByRole('switch')).toHaveCount(0)
  await expect(main.getByRole('button', { name: /^Edit limits/ })).toHaveCount(0)
  await expect(main.locator('[data-ability="shopify.order.tag_add"]')).toContainText('On')
  for (const [key, title] of LATER_WRITES) {
    await expect(main.locator(`[data-ability="shopify.${key}"]`)).toContainText(title)
    await expect(main.locator(`[data-ability="shopify.${key}"]`)).toContainText('On')
  }
})

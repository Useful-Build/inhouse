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
  // The same two tabs as a tool connected by address, Overview first.
  await expect(main.getByRole('tab')).toHaveText(['Overview', 'Permissions'])
  await expect(main.getByRole('heading', { name: 'Connection', exact: true })).toBeVisible()
  await main.getByRole('tab', { name: 'Permissions' }).click()
  const rows = main.locator('[data-ability]')
  await expect(rows).toHaveCount(18)
  await expect(main.getByRole('heading', { name: 'Read-only tools · 6' })).toBeVisible()
  await expect(main.getByRole('heading', { name: 'Write/delete tools · 12' })).toBeVisible()
  for (const [key, title] of [['orders_search', 'Find orders'], ['order_get', 'Open an order'], ['products_search', 'Find products'], ['inventory_levels_get', 'Check stock'], ['refunds_search', 'Find refunds'], ['returns_search', 'Find returns']]) {
    await expect(main.locator(`[data-ability="${key}"]`)).toContainText(title)
    await expect(main.locator(`[data-ability="${key}"]`)).toContainText('Always allow')
    await expect(main.locator(`[data-ability="${key}"]`).getByRole('button')).toHaveCount(0)
  }
  // An admin: a level on each write, which asks before it blocks one, and a way to its limits.
  const level = (title: string, value: string) => main.getByRole('button', { name: `Permission for ${title}: ${value}`, exact: true })
  // The menu is gone before the next step: pressed again while it fades out, it closes instead of opening.
  const pick = async (value: string) => {
    await page.getByRole('menuitemradio', { name: new RegExp(`^${value}`) }).click()
    await expect(page.getByRole('menuitemradio')).toHaveCount(0)
  }
  // The question is gone too: as it finishes closing it hands focus back, which shuts a menu opened before that.
  const answer = async (title: string) => {
    const ask = page.getByRole('dialog', { name: title }).or(page.getByRole('alertdialog', { name: title }))
    await ask.getByRole('button', { name: 'Block', exact: true }).click()
    await expect(ask).toHaveCount(0)
  }
  const tag = main.locator('[data-ability="shopify.order.tag_add"]')
  await expect(tag).toContainText('Add tags to orders')
  await expect(rows.getByRole('button', { name: /^Permission for / })).toHaveCount(12)
  for (const [, title] of LATER_WRITES) await expect(level(title, 'Needs approval')).toBeVisible()
  await level('Add tags to orders', 'Needs approval').click()
  // Always allow is given from an approval card, never here: the menu says so.
  const always = page.getByRole('menuitemradio', { name: /^Always allow/ })
  await expect(always).toBeDisabled()
  await expect(always).toContainText('Turned on from an approval card')
  await expect(page.getByRole('menuitemradio', { name: /^Needs approval/ })).toContainText("unless someone's auto-approval covers it")
  await pick('Blocked')
  await answer('Block “Add tags to orders”?')
  await expect(page.locator('[data-toast]').filter({ hasText: 'Add tags to orders is blocked.' })).toBeVisible()
  await expect(level('Add tags to orders', 'Blocked')).toBeVisible()
  // One differs, so the group reads Mixed; its menu sets only what isn't there yet.
  const every = (value: string) => level('every write/delete tool', value)
  await every('Mixed').click()
  await pick('Needs approval')
  await expect(level('Add tags to orders', 'Needs approval')).toBeVisible()
  await every('Needs approval').click()
  await pick('Blocked')
  await answer('Block 12 tools?')
  await expect(page.locator('[data-toast]').filter({ hasText: '12 tools are blocked.' })).toBeVisible()
  await expect(rows.getByRole('button', { name: /^Permission for .*: Blocked$/ })).toHaveCount(12)
  await every('Blocked').click()
  await pick('Needs approval')
  await expect(rows.getByRole('button', { name: /^Permission for .*: Needs approval$/ })).toHaveCount(12)
  await tag.getByRole('button', { name: 'Edit limits: Add tags to orders' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Actions and limits', exact: true })).toBeVisible()
  // A member: the same rows and states, read only.
  await page.evaluate(() => { location.hash = '#/tools/shopify' })
  await page.getByRole('button', { name: /^Demo switches:/ }).click()
  const panel = page.getByRole('dialog', { name: 'Demo switches' })
  await panel.getByRole('radio', { name: 'Member', exact: true }).click()
  await panel.getByRole('button', { name: 'Close demo switches' }).click()
  await main.getByRole('tab', { name: 'Permissions' }).click()
  await expect(rows).toHaveCount(18)
  await expect(main.getByRole('button', { name: /^Permission for / })).toHaveCount(0)
  await expect(main.getByRole('button', { name: /^Edit limits/ })).toHaveCount(0)
  await expect(main.locator('[data-ability="shopify.order.tag_add"]')).toContainText('Needs approval')
  for (const [key, title] of LATER_WRITES) {
    await expect(main.locator(`[data-ability="shopify.${key}"]`)).toContainText(title)
    await expect(main.locator(`[data-ability="shopify.${key}"]`)).toContainText('Needs approval')
  }
})

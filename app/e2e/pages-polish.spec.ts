// PR 7, Pages and windows, at 1440: pause a tool and see its Read and Draft change; every page on First day and while
// Loading shows a real state; a Run now lands in a routine's Last runs with its result. The phone twin is
// pages-polish-phone.spec.ts, and the checks are in pages-polish-checks.ts.
import { expect, test } from './support/fx.js'
import { pagesPolish } from './pages-polish-checks.js'

pagesPolish(test, 'desktop')

const LATER_WRITES = [['product.stop_overselling', 'Stop overselling'], ['product.allow_overselling', 'Allow overselling'], ['product.pause_selling', 'Pause selling'], ['product.resume_selling', 'Resume selling'], ['order.hold', 'Hold orders'], ['order.release_hold', 'Release order holds'], ['order.cancel', 'Cancel orders'], ['discount.create', 'Create discount codes'], ['discount.end', 'End discount codes'], ['product.change_prices', 'Change prices'], ['product.edit_text', 'Change product text'], ['collection.add_products', 'Add products to collections'], ['collection.remove_products', 'Remove products from collections'], ['return.approve', 'Approve return requests'], ['return.decline', 'Decline return requests'], ['return.process', 'Process returns and restock'], ['fulfillment.create', 'Mark orders shipped'], ['fulfillment.update_tracking', 'Add or fix tracking']] as const

for (const width of [1440, 1024]) {
  test(`Models (desktop ${width}): one "Thinking" caption, over the first picker`, async ({ page, fx }) => {
    await page.setViewportSize({ width, height: 900 })
    await fx.seed({ once: false })
    await page.goto('/?demo#/settings/team-modes')
    // One caption shows, in the open menu, at the head of its five bars.
    await page.getByRole('button', { name: /^Model and thinking for / }).first().click()
    const visible = page.getByText('Thinking', { exact: true }).filter({ visible: true })
    await expect(visible).toHaveCount(1)
    const cap = (await visible.boundingBox())!
    const picker = (await page.getByRole('group', { name: 'Thinking', exact: true }).getByRole('menuitemradio').first().boundingBox())!
    expect(cap.x < picker.x + picker.width && picker.x < cap.x + cap.width).toBe(true)
    expect(cap.y + cap.height).toBeLessThanOrEqual(picker.y)
  })
}

test("Shopify's tool page (desktop): every read and write is listed with its state; an admin switches a write and opens its limits; a member reads it with nothing to press", async ({ page, fx }) => {
  await fx.seed({ scenario: 'Normal' })
  await page.goto('/?demo#/tools/shopify')
  const main = page.getByRole('main')
  // The same two tabs as a tool connected by address, Overview first.
  await expect(main.getByRole('tab')).toHaveText(['Overview', /^Permissions/])
  await expect(main.getByRole('heading', { name: 'Connection', exact: true })).toBeVisible()
  await main.getByRole('tab', { name: 'Permissions' }).click()
  const rows = main.locator('[data-ability]')
  const showAll = main.getByRole('button', { name: 'Show all 24', exact: true })
  await showAll.click()
  await expect(rows).toHaveCount(38)
  await expect(main.getByRole('heading', { name: 'Reads 14' })).toBeVisible()
  await expect(main.getByRole('heading', { name: 'Changes 24' })).toBeVisible()
  /** A level's switch, by its row's or its group's name, and one of its three choices. */
  const choice = (name: string, value: string) => main.getByRole('radiogroup', { name: `Permission for ${name}`, exact: true }).getByRole('radio', { name: value, exact: true })
  for (const [key, title] of [['orders_search', 'Find orders'], ['order_get', 'Open an order'], ['order_tracking_get', 'Track an order'], ['products_search', 'Find products'], ['inventory_levels_get', 'Check stock'], ['product_get', 'Open a product'], ['collections_search', 'Find collections'], ['collection_get', 'Open a collection'], ['discounts_search', 'Find discount codes'], ['refunds_search', 'Find refunds'], ['returns_search', 'Find returns'], ['disputes_search', 'Find chargebacks'], ['analytics_query', 'Read store analytics']]) {
    await expect(main.locator(`[data-ability="${key}"]`)).toContainText(title)
    // A read is always allowed: the other two can't be picked.
    await expect(choice(title, 'Always allow')).toBeChecked()
    await expect(choice(title, 'Block')).toBeDisabled()
  }
  // The one read an Admin can block: it answers a customer's name and email. A read has no Ask first.
  await expect(main.locator('[data-ability="customer_lookup"]')).toContainText('Look up a customer')
  await expect(choice('Look up a customer', 'Always allow')).toBeChecked()
  await expect(choice('Look up a customer', 'Ask first')).toBeDisabled()
  await choice('Look up a customer', 'Block').click()
  await expect(choice('Look up a customer', 'Block')).toBeChecked()
  await expect(main.locator('[data-permission-group="read"]')).toHaveAttribute('data-level', 'mixed')
  await choice('Look up a customer', 'Always allow').click()
  await expect(choice('Look up a customer', 'Always allow')).toBeChecked()
  // The question is gone before the next step.
  const answer = async (title: string) => {
    const ask = page.getByRole('dialog', { name: title }).or(page.getByRole('alertdialog', { name: title }))
    await ask.getByRole('button', { name: 'Block', exact: true }).click()
    await expect(ask).toHaveCount(0)
  }
  const tag = main.locator('[data-ability="shopify.order.tag_add"]')
  await expect(tag).toContainText('Add tags to orders')
  for (const [, title] of LATER_WRITES) await expect(choice(title, 'Ask first')).toBeChecked()
  // Always allow, as on a tool server's page: asked about once, then the level holds. What always asks holds it back and says why.
  const allow = async (title: string) => {
    const ask = page.getByRole('dialog', { name: title }).or(page.getByRole('alertdialog', { name: title }))
    await ask.getByRole('button', { name: 'Always allow', exact: true }).click()
    await expect(ask).toHaveCount(0)
  }
  await choice('Add tags to orders', 'Always allow').click()
  await allow('Always allow "Add tags to orders"?')
  await expect(choice('Add tags to orders', 'Always allow')).toBeChecked()
  const said = page.locator('[data-toast]').filter({ hasText: 'Add tags to orders is always allowed.' })
  await said.getByRole('button', { name: 'Undo' }).click()
  await expect(choice('Add tags to orders', 'Ask first')).toBeChecked()
  await choice('all changes', 'Always allow').click()
  await allow('Always allow 6 actions?')
  await expect(main.locator('[data-permission-group="write"] [data-ability]').getByRole('radio', { name: 'Always allow', checked: true })).toHaveCount(6)
  await choice('all changes', 'Ask first').click()
  await expect(choice('Add tags to orders', 'Ask first')).toBeChecked()
  await expect(choice('Refund orders', 'Always allow')).toBeDisabled()
  await choice('Refund orders', 'Always allow').hover()
  await expect(page.getByRole('tooltip')).toContainText('It moves money and it reaches a customer, so it always asks')
  // Off the switch first: a tooltip stays while the pointer could be on its way to it.
  await page.mouse.move(0, 0)
  await expect(page.getByRole('tooltip')).toHaveCount(0)
  await choice('Add tags to orders', 'Ask first').hover()
  await expect(page.getByRole('tooltip')).toContainText("unless someone's auto-approval covers it")
  // The arrow keys move between the three and change nothing; Enter picks.
  await choice('Add tags to orders', 'Ask first').focus()
  await page.keyboard.press('ArrowRight')
  await expect(choice('Add tags to orders', 'Block')).toBeFocused()
  await expect(choice('Add tags to orders', 'Ask first')).toBeChecked()
  await page.keyboard.press('Enter')
  await answer('Block "Add tags to orders"?')
  await expect(page.locator('[data-toast]').filter({ hasText: 'Add tags to orders is blocked.' })).toBeVisible()
  await expect(choice('Add tags to orders', 'Block')).toBeChecked()
  // One differs, so the group reads Mixed; its switch sets only what isn't there yet.
  const changes = main.locator('[data-permission-group="write"]')
  await expect(changes).toHaveAttribute('data-level', 'mixed')
  await choice('all changes', 'Ask first').click()
  await expect(choice('Add tags to orders', 'Ask first')).toBeChecked()
  await expect(changes).toHaveAttribute('data-level', 'approve')
  await choice('all changes', 'Block').click()
  await answer('Block 24 actions?')
  await expect(page.locator('[data-toast]').filter({ hasText: '24 actions are blocked.' })).toBeVisible()
  await expect(changes.locator('[data-ability]').getByRole('radio', { name: 'Block', checked: true })).toHaveCount(24)
  await choice('all changes', 'Ask first').click()
  await expect(changes.locator('[data-ability]').getByRole('radio', { name: 'Ask first', checked: true })).toHaveCount(24)
  await tag.getByRole('button', { name: 'Show limits for Add tags to orders' }).click()
  await tag.getByRole('button', { name: 'Edit limits: Add tags to orders' }).click()
  // The limits are edited where they're read: Escape closes the form and gives the focus back, Save shows the new limit.
  const form = tag.locator('form[data-limits-form]')
  await expect(form.getByRole('textbox', { name: 'Daily auto-approval limit (orders, whole team)', exact: true })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(form).toHaveCount(0)
  await expect(tag.getByRole('button', { name: 'Edit limits: Add tags to orders' })).toBeFocused()
  await expect(tag).toContainText('Up to 100 orders at a time')
  await tag.getByRole('button', { name: 'Edit limits: Add tags to orders' }).click()
  await form.getByRole('textbox', { name: 'Max orders per action', exact: true }).fill('80')
  await form.getByRole('button', { name: 'Save limits', exact: true }).click()
  await expect(page.locator('[data-toast]').filter({ hasText: 'Saved the limits for Add tags to orders.' })).toBeVisible()
  await expect(form).toHaveCount(0)
  await expect(tag.locator('[data-limits]')).toContainText('Up to 80 orders')
  await expect(tag).toContainText('Up to 80 orders at a time')
  // A member: the same rows and states, read only. Out and back first, so the page opens as it does for anyone.
  await page.evaluate(() => { location.hash = '#/tools' })
  await expect(page.getByRole('radio', { name: 'Connectors', exact: true, checked: true })).toBeVisible()
  await page.evaluate(() => { location.hash = '#/tools/shopify' })
  await expect(main.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true')
  await page.getByRole('button', { name: /^Demo switches:/ }).click()
  const panel = page.getByRole('dialog', { name: 'Demo switches' })
  await panel.getByRole('radio', { name: 'Member', exact: true }).click()
  await panel.getByRole('button', { name: 'Close demo switches' }).click()
  await main.getByRole('tab', { name: 'Permissions' }).click()
  await showAll.click()
  await expect(rows).toHaveCount(38)
  await expect(main.getByRole('radiogroup')).toHaveCount(0)
  await tag.getByRole('button', { name: 'Show limits for Add tags to orders' }).click()
  await expect(tag.locator('[data-limits]')).toBeVisible()
  await expect(main.getByRole('button', { name: /^Edit limits/ })).toHaveCount(0)
  await expect(main.locator('[data-ability="shopify.order.tag_add"]')).toContainText('Ask first')
  for (const [key, title] of LATER_WRITES) {
    await expect(main.locator(`[data-ability="shopify.${key}"]`)).toContainText(title)
    await expect(main.locator(`[data-ability="shopify.${key}"]`)).toContainText('Ask first')
  }
})

// The phone smoke (390 px): the one phone check that runs by default. Phone support is frozen
// (docs/decisions/0031-desktop-first-phone-frozen.md), kept working only to this level: the app opens on Today with no
// sideways scroll, the sidebar drawer opens and closes, and New chat opens. No screenshots. The `phone-smoke` project runs it.
import { expect, test } from './support/fx.js'

test('Phone smoke: opens on Today with no sideways scroll, the drawer opens and closes, New chat opens', async ({ fx, page }) => {
  await fx.seed({ demo: { ambient: 'Always', animateMark: true } })
  await page.goto('/?demo#/today')
  await expect(page.getByRole('heading', { level: 1 })).toContainText('3 left to approve today.')
  // Polled: right after load the layout may not have settled yet. A real overflow still fails.
  await expect.poll(() => page.evaluate(() => Math.max(...[document.documentElement, document.querySelector('main')!].map(e => e.scrollWidth - e.clientWidth))),
    { message: 'horizontal overflow in px (page or main)' }).toBeLessThanOrEqual(1)

  const menu = page.getByRole('button', { name: 'Menu' })
  const nav = page.getByRole('navigation', { name: 'Main' })
  await expect(nav).toHaveCount(0)
  await menu.click()
  await expect(nav).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(nav).toHaveCount(0)

  await menu.click()
  await page.getByRole('complementary', { name: 'Sidebar' }).getByRole('button', { name: 'New chat' }).click()
  await expect.poll(() => page.evaluate(() => location.hash)).toBe('#/chats/new')
  await expect(page.getByRole('textbox', { name: /^(Ask|Message) Inhouse$/ })).toBeVisible()
})

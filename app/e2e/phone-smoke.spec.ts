// The phone smoke (390 px): the one phone check that runs by default. Phone support is frozen
// (docs/decisions/0031-desktop-first-phone-frozen.md), kept working only to this level: the app opens on Today with no
// sideways scroll, the sidebar drawer opens and closes, and New chat opens. No screenshots. The `phone-smoke` project runs it.
import { expect, test } from './support/fx.js'

test('Phone smoke: opens on Today with no sideways scroll, the drawer opens and closes, New chat opens', async ({ fx, page }) => {
  await fx.seed({ demo: { ambient: 'Always', animateMark: true } })
  await page.goto('/?demo#/today')
  await expect(page.getByRole('heading', { level: 1 })).toContainText('3 things need you today.')
  // Polled: right after load the layout may not have settled yet. A real overflow still fails.
  await expect.poll(() => page.evaluate(() => Math.max(...[document.documentElement, document.querySelector('main')!].map(e => e.scrollWidth - e.clientWidth))),
    { message: 'horizontal overflow in px (page or main)' }).toBeLessThanOrEqual(1)

  const menu = page.getByRole('button', { name: 'Menu' })
  const drawer = page.getByRole('complementary', { name: 'Sidebar' })
  const nav = page.getByRole('navigation', { name: 'Main' })
  await expect(drawer).toHaveCount(0)

  // Open, on screen, then close by tapping the backdrop on the strip the drawer doesn't cover (not Escape).
  await menu.click()
  await expect(drawer).toBeInViewport()
  await expect(nav).toBeVisible()
  await page.locator('[data-slot="sheet-overlay"]').click({ position: { x: 380, y: 400 } })
  await expect(drawer).toHaveCount(0)
  await expect(nav).toHaveCount(0)

  // Reopen, tap New chat: the drawer closes and the new chat's composer shows.
  await menu.click()
  await drawer.getByRole('button', { name: 'New chat' }).click()
  await expect.poll(() => page.evaluate(() => location.hash)).toBe('#/chats/new')
  await expect(drawer).toHaveCount(0)
  await expect(nav).toHaveCount(0)
  await expect(page.getByRole('textbox', { name: 'Message Inhouse', exact: true })).toBeVisible()
})

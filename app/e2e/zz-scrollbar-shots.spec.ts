// TEMPORARY (removed before review): before/after shots of the sidebar's and the notifications pop-up's scrollbar.
import { test, fxFor } from './support/fx.js'
import { mkdirSync } from 'node:fs'
import { atRest } from './states.js'

const OUT = process.env.VERIFY_DIR ?? 'e2e-artifacts'
test.use({ viewport: { width: 1440, height: 560 }, launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'], args: ['--disable-features=OverlayScrollbar,FluentOverlayScrollbar'] } })
for (const theme of ['light', 'dark'] as const) {
  test(`shots ${theme}`, async ({ page }) => {
    await fxFor(page, undefined).seed({ demo: { ambient: 'Always' }, theme })
    await page.goto('/?demo#/today')
    const side = page.getByRole('complementary', { name: 'Sidebar' })
    await side.getByText('See all').waitFor()
    mkdirSync(OUT, { recursive: true })
    await atRest(page)
    await page.screenshot({ path: `${OUT}/shot-sidebar-${theme}.png`, clip: { x: 0, y: 0, width: 320, height: 560 } })
    await side.hover({ position: { x: 100, y: 300 } })
    await atRest(page)
    await page.screenshot({ path: `${OUT}/shot-sidebar-${theme}-hover.png`, clip: { x: 0, y: 0, width: 320, height: 560 } })
    await page.getByRole('button', { name: 'Notifications' }).click()
    await page.getByRole('dialog', { name: 'Notifications' }).getByText('Mark all as read').waitFor()
    await atRest(page)
    await page.screenshot({ path: `${OUT}/shot-notifications-${theme}.png` })
  })
}

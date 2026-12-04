// Stage 2 UI at 390 wide: the skills tags and the sharing switch, the websites list (an admin adds and removes there too,
// Wasim's pick 2B) and the spend bar all fit without sideways scroll. The desktop flows are in stage2-ui-demo.spec.ts.
import { expect, test, type Fx } from './support/fx.js'
import type { Page } from '@playwright/test'

async function start(page: Page, fx: Fx, hash: string, settings?: Record<string, string>) {
  if (settings) await fx.seedSaved({ scenario: 'Normal' }, { settings })
  else await fx.seed({})
  await page.goto('/?demo' + hash)
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
}
const main = (page: Page) => page.getByRole('main')
async function noSidewaysScroll(page: Page) {
  await expect.poll(() => page.evaluate(() => Math.max(...[document.documentElement, document.querySelector('main')!].map(e => e.scrollWidth - e.clientWidth))),
    { message: 'horizontal overflow in px (page or main)' }).toBeLessThanOrEqual(1)
}

test('Skills on a phone: the tags and the sharing switch fit', async ({ fx, page }) => {
  await start(page, fx, '#/skills')
  await expect(page.locator('[data-sharing-tag]').filter({ hasText: 'Only Priya' })).toBeVisible()
  await expect(page.locator('[data-sharing-tag]').filter({ hasText: 'Whole team' })).toBeVisible()
  await noSidewaysScroll(page)
  await page.evaluate(() => { location.hash = '#/skills/return-reason-summary' })
  const share = main(page).getByRole('switch', { name: 'Share Return reason summary with the whole team', exact: true })
  await expect(share).toBeVisible()
  await share.click()
  const ask = page.getByRole('dialog', { name: 'Share with the whole team?' })
  await expect(ask).toBeVisible()
  await noSidewaysScroll(page)
  await ask.getByRole('button', { name: 'Share with team', exact: true }).click()
  await expect(main(page).locator('[data-sharing-label]')).toHaveText('Whole team')
})

test('Websites on a phone: an admin adds and removes sites, and it fits', async ({ fx, page }) => {
  await start(page, fx, '#/settings/team-agent')
  const sites = main(page).getByRole('region', { name: 'Websites it may read', exact: true })
  await expect(sites).toContainText('northlineoutdoor.com')
  await noSidewaysScroll(page)
  await sites.getByRole('textbox', { name: 'Add a website', exact: true }).fill('https://kestrelsupply.com/wholesale')
  // Add one, see two (S-27): the bare site and its www pair, each its own row.
  await expect(sites).toContainText('Adds kestrelsupply.com and www.kestrelsupply.com')
  await sites.getByRole('button', { name: 'Add website', exact: true }).click()
  await expect(sites.getByRole('button', { name: 'Remove kestrelsupply.com', exact: true })).toBeVisible()
  await expect(sites.getByRole('button', { name: 'Remove www.kestrelsupply.com', exact: true })).toBeVisible()
  await sites.getByRole('button', { name: 'Remove ups.com', exact: true }).click()
  await expect(sites.getByRole('button', { name: 'Remove ups.com', exact: true })).toHaveCount(0)
  await noSidewaysScroll(page)
})

test('Spending cap on a phone: the bar shows the cap and the plan limit', async ({ fx, page }) => {
  await start(page, fx, '#/settings/team-spend', { 's:cap': '$250', 's:cap_ceiling': '$500' })
  const bar = main(page).locator('[data-spend-bar]')
  await expect(bar).toContainText(/Your cap\s*\$250/)
  await expect(bar).toContainText(/Plan allows\s*\$500/)
  await noSidewaysScroll(page)
})

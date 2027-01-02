// Charts kept as files: the Library's Charts tab, a chart's tile and its window, and its row under a routine's report.
import { expect, fxFor, test } from './support/fx.js'
import type { Page } from '@playwright/test'

const open = async (page: Page, hash: string) => {
  await fxFor(page, undefined).seed({ demo: { ambient: 'Always' } })
  await page.goto('/?demo' + hash)
}
const tiles = (page: Page) => page.getByRole('list', { name: 'Files' }).getByRole('listitem')

test('The Charts tab shows each chart on its tile, and the list calls it a Chart', async ({ page }) => {
  await open(page, '#/library')
  await page.getByRole('radiogroup', { name: 'File type' }).getByRole('radio', { name: 'Charts 2' }).click()
  await expect(tiles(page)).toHaveCount(2)
  const revenue = tiles(page).filter({ hasText: 'Revenue by day' })
  await expect(revenue.locator('[data-chart-bar]')).toHaveCount(14)
  await expect(revenue.getByRole('button', { name: /Revenue by day/ }).first()).toHaveAccessibleName(/Every day beat last week\. Bar chart: Last week, This week/)
  await expect(tiles(page).filter({ hasText: 'Canvas Day Pack stock' }).locator('[data-chart-area]')).toHaveCount(1)
  // The chart fills its sheet and its foot is the tile's: the bars stand on it, and none starts under the title.
  await expect.poll(() => revenue.locator('[data-tile]').evaluate(tile => {
    const t = tile.getBoundingClientRect()
    const bars = [...tile.querySelectorAll('[data-chart-bar]')].map(b => b.getBoundingClientRect())
    return Math.abs(Math.max(...bars.map(b => b.bottom)) - t.bottom) <= 8 && bars.every(b => b.left >= t.left && b.right <= t.right)
  })).toBe(true)
  await page.getByRole('radiogroup', { name: 'View' }).getByRole('radio', { name: 'List' }).click()
  await expect(tiles(page).filter({ hasText: 'Revenue by day' })).toContainText('Chart')
})

test('A chart opens as its card beside its facts: the table, the numbers and the picture', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await open(page, '#/library/r-revenue-chart')
  const viewer = page.getByRole('dialog', { name: 'File: Revenue by day' })
  await expect(viewer.getByRole('figure', { name: 'Every day beat last week' }).locator('[data-chart="bar"] svg')).toBeVisible()
  await viewer.getByRole('button', { name: 'Copy the numbers' }).click()
  await expect(page.getByText('Numbers copied')).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('day,Last week,This week\nSat,7600,7900')
  const [download] = await Promise.all([page.waitForEvent('download'), viewer.getByRole('button', { name: 'Save as PNG' }).click()])
  expect(download.suggestedFilename()).toBe('Every day beat last week.png')
  await viewer.getByRole('radio', { name: 'Table' }).click()
  await expect(viewer.getByRole('region', { name: 'Every day beat last week, table' })).toContainText('$9,840')
})

test("A report's chart is a row under its saved files, and opens beside the report", async ({ page }) => {
  await open(page, '#/routines/routine-weekly-numbers-report/runs/rc_weekly-numbers-report-0')
  const sheet = page.getByRole('dialog', { name: 'Weekly numbers report' })
  await expect(sheet.locator('[data-run-file]').filter({ hasText: 'Revenue by day' })).toContainText('Chart, from this report')
  await sheet.getByRole('button', { name: 'Open Revenue by day' }).click()
  await expect(sheet.locator('[data-run-preview] [data-md-chart]')).toHaveAttribute('data-state', 'ready')
})

// A routine run's saved files, each a row with one Open: a picture opens in its own window above the routine sheet, never in
// the preview column; a document opens the preview column and widens the sheet. Ways it could break: the image
// window opens under the sheet, so its right half is covered; a landscape picture fits tiny, or stretched off its
// shape; neither window has Download; Escape, Close or a scrim click closes the sheet too or drops focus;
// a document's Open doesn't widen the sheet with its preview.
import { expect, test, type Fx } from './support/fx.js'
import type { Page } from '@playwright/test'

async function start(page: Page, fx: Fx) {
  await fx.seed({ demo: { ambient: 'Always' } })
  await page.goto('/?demo#/routines')
}

async function openWeeklyRun(page: Page) {
  await page.getByRole('button', { name: 'Weekly numbers report', exact: true }).click()
  const sheet = page.getByRole('dialog', { name: 'Weekly numbers report' })
  await expect(sheet).toBeVisible()
  await sheet.getByRole('list', { name: 'Last runs' }).getByRole('button', { name: /Saved 3 files/ }).click()
  await expect(sheet.locator('[data-run-report]')).toBeVisible()
  return sheet
}

test('a saved picture enlarges above the routine sheet, with no Open; Escape closes only the picture and focus returns', async ({ fx, page }) => {
  await start(page, fx)
  const sheet = await openWeeklyRun(page)
  const opener = sheet.getByRole('button', { name: 'Open refunds-by-product.svg' })
  await expect(opener).toBeVisible()
  await expect(sheet.locator('[data-run-file] img')).toHaveCount(0)
  await expect(sheet.getByText('In Library', { exact: true })).toBeVisible()

  await opener.click()
  const viewer = page.getByRole('dialog', { name: 'Image: refunds-by-product.svg' })
  await expect(viewer.getByRole('img', { name: 'refunds-by-product.svg' })).toBeVisible()
  await expect(viewer.getByRole('button', { name: 'Download refunds-by-product.svg' })).toBeVisible()
  const box = (await viewer.boundingBox())!
  const ownerAt = (x: number, y: number) => page.evaluate(([px, py]) => {
    const el = document.elementFromPoint(px, py)
    return el?.closest('[role="dialog"]')?.getAttribute('aria-label') ?? null
  }, [x, y])
  expect(await ownerAt(box.x + box.width / 2, box.y + box.height / 2), 'the image window centre is above the sheet').toBe('Image: refunds-by-product.svg')
  expect(await ownerAt(box.x + box.width - 4, box.y + box.height / 2), 'the image window right edge is above the sheet').toBe('Image: refunds-by-product.svg')

  // Fit view: the landscape SVG (a 640 by 400 viewBox, no pixel size of its own) fills the window at its own shape,
  // at least 80% of its width and never past it, instead of the browser's small stand-in size for a viewBox-only SVG.
  const picture = viewer.getByRole('img', { name: 'refunds-by-product.svg' })
  const view = page.viewportSize()!
  await expect.poll(async () => { const b = (await picture.boundingBox())!; return Math.round((b.width / b.height) * 100) / 100 }).toBe(1.6)
  const fitted = (await picture.boundingBox())!
  expect(fitted.width / view.width, 'the fitted picture fills at least 80% of the window width').toBeGreaterThanOrEqual(0.8)
  expect(fitted.width, 'the fitted picture stays inside the window width').toBeLessThanOrEqual(view.width)
  expect(fitted.height, 'the fitted picture stays inside the window height').toBeLessThanOrEqual(view.height)

  await page.keyboard.press('Escape')
  await expect(viewer).toHaveCount(0)
  await expect(sheet).toBeVisible()
  await expect(opener).toBeFocused()
})

test('Close on the viewer opened from the sheet closes only the viewer, and focus returns to Enlarge', async ({ fx, page }) => {
  await start(page, fx)
  const sheet = await openWeeklyRun(page)
  const opener = sheet.getByRole('button', { name: 'Open refunds-by-product.svg' })
  await opener.click()
  const viewer = page.getByRole('dialog', { name: 'Image: refunds-by-product.svg' })
  await expect(viewer.getByRole('img', { name: 'refunds-by-product.svg' })).toBeVisible()
  await viewer.getByRole('button', { name: 'Close' }).click()
  await expect(viewer).toHaveCount(0)
  await expect(sheet).toBeVisible()
  await expect(opener).toBeFocused()
})

test('a click on the viewer scrim opened from the sheet closes only the viewer, and focus returns to Enlarge', async ({ fx, page }) => {
  await start(page, fx)
  const sheet = await openWeeklyRun(page)
  const opener = sheet.getByRole('button', { name: 'Open refunds-by-product.svg' })
  await opener.click()
  const viewer = page.getByRole('dialog', { name: 'Image: refunds-by-product.svg' })
  await expect(viewer.getByRole('img', { name: 'refunds-by-product.svg' })).toBeVisible()
  await page.mouse.click(8, 8)
  await expect(viewer).toHaveCount(0)
  await expect(sheet).toBeVisible()
  await expect(opener).toBeFocused()
})

test('a saved document still opens the preview column and widens the sheet', async ({ fx, page }) => {
  await start(page, fx)
  const sheet = await openWeeklyRun(page)
  await sheet.getByRole('button', { name: 'Open weekly-numbers.xlsx' }).click()
  await expect(sheet.locator('[data-run-preview]')).toBeVisible()
  await expect(sheet.locator('[data-run-preview]').getByRole('button', { name: 'Download', exact: true })).toBeVisible()
  await expect(sheet).toHaveAttribute('data-wide', 'true')
})

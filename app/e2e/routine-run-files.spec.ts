// A routine run's saved files: a picture enlarges in its own window above the routine sheet, with no Open into the
// preview column; a document still opens the preview column and widens the sheet. Ways it could break: the image
// window opens under the sheet, so its right half is covered; picture files keep an Open button; Escape closes the
// sheet too or drops focus; a document's Open doesn't widen the sheet with its preview.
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
  const enlarge = sheet.getByRole('button', { name: 'Enlarge refunds-by-product.svg' })
  await expect(enlarge).toBeVisible()
  await expect(sheet.getByRole('button', { name: 'Open refunds-by-product.svg' })).toHaveCount(0)
  await expect(sheet.getByText('Open one to preview it')).toBeVisible()

  await enlarge.click()
  const viewer = page.getByRole('dialog', { name: 'Image: refunds-by-product.svg' })
  await expect(viewer.getByRole('img', { name: 'refunds-by-product.svg' })).toBeVisible()
  const box = (await viewer.boundingBox())!
  const ownerAt = (x: number, y: number) => page.evaluate(([px, py]) => {
    const el = document.elementFromPoint(px, py)
    return el?.closest('[role="dialog"]')?.getAttribute('aria-label') ?? null
  }, [x, y])
  expect(await ownerAt(box.x + box.width / 2, box.y + box.height / 2), 'the image window centre is above the sheet').toBe('Image: refunds-by-product.svg')
  expect(await ownerAt(box.x + box.width - 4, box.y + box.height / 2), 'the image window right edge is above the sheet').toBe('Image: refunds-by-product.svg')

  await page.keyboard.press('Escape')
  await expect(viewer).toHaveCount(0)
  await expect(sheet).toBeVisible()
  await expect(enlarge).toBeFocused()
})

test('a saved document still opens the preview column and widens the sheet', async ({ fx, page }) => {
  await start(page, fx)
  const sheet = await openWeeklyRun(page)
  await sheet.getByRole('button', { name: 'Open weekly-numbers.xlsx' }).click()
  await expect(sheet.locator('[data-run-preview]')).toBeVisible()
  await expect(sheet).toHaveAttribute('data-wide', 'true')
})

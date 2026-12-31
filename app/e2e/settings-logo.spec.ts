// The brand's logo (Settings > General): an upload shows whole, in its own shape, in the row and over the workspace's part
// of the menu; a reload keeps it; a file it can't use is refused beside the button; Remove brings the letter back.
import { expect, test } from './support/fx.js'
import path from 'node:path'
import { atRest } from './states.js'

const FIXTURE = path.join(import.meta.dirname, 'fixtures', 'photo.png') // 400x240

test('An Admin uploads the logo, sees a bad file refused, and removes it', async ({ fx, page }) => {
  await fx.seed({})
  await page.goto('/?demo#/settings/team-general')
  await expect(page.getByRole('heading', { level: 1, name: 'General' })).toBeVisible()
  const row = page.locator('[data-setting="Logo"]')
  const tiles = page.locator('[data-brand-tile]')
  const file = row.locator('input[type=file]')
  await expect(tiles).toHaveText(['N', 'N'])
  await expect(row.getByRole('button')).toHaveText(['Upload logo'])

  await file.setInputFiles(FIXTURE)
  await expect(tiles.locator('img')).toHaveCount(2)
  await expect(row.getByRole('button')).toHaveText(['Change logo', 'Remove'])
  const shown = await row.locator('img').evaluate(async (img: HTMLImageElement) => { await img.decode(); return [img.naturalWidth, img.naturalHeight, getComputedStyle(img).objectFit] })
  expect(shown).toEqual([256, 154, 'contain'])
  await atRest(page)
  await page.screenshot({ path: test.info().outputPath('logo-uploaded.png') })

  await file.setInputFiles({ name: 'logo.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>') })
  await expect(row.getByRole('alert')).toHaveText('Use a PNG, JPG or WebP image.')
  await expect(tiles.locator('img')).toHaveCount(2)

  await page.reload()
  await expect(tiles.locator('img')).toHaveCount(2)
  await row.getByRole('button', { name: 'Remove logo' }).click()
  await expect(tiles).toHaveText(['N', 'N'])
  await expect(row.getByRole('button', { name: 'Upload logo' })).toBeFocused()
})

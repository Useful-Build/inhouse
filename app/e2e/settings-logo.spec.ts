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

  // The narrowest case: a half-screen window with the sidebar open. The buttons go under the words, and nothing is cut.
  const wide = page.viewportSize()!
  await page.setViewportSize({ width: 864, height: 900 })
  const toggle = page.getByRole('button', { name: 'Sidebar', exact: true })
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await atRest(page)
  await expect.poll(() => page.locator('[data-settings-content]').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await expect.poll(() => row.evaluate(el => {
    const box = el.getBoundingClientRect()
    return [...el.querySelectorAll('button, [data-brand-tile]')].every(b => { const r = b.getBoundingClientRect(); return r.left >= box.left && r.right <= box.right })
  }), { message: 'the tile and both buttons stay inside the row' }).toBe(true)
  await expect.poll(() => row.getByText('PNG, JPG or WebP, up to 5 MB.').evaluate(el => el.getBoundingClientRect().width), { message: 'the room its words have' }).toBeGreaterThan(140)
  await page.screenshot({ path: test.info().outputPath('logo-narrow.png') })
  await toggle.click()
  await page.setViewportSize(wide)

  await file.setInputFiles({ name: 'logo.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>') })
  await expect(row.getByRole('alert')).toHaveText('Use a PNG, JPG or WebP image.')
  await expect(tiles.locator('img')).toHaveCount(2)

  await page.reload()
  await expect(tiles.locator('img')).toHaveCount(2)
  await row.getByRole('button', { name: 'Remove logo' }).click()
  await expect(tiles).toHaveText(['N', 'N'])
  await expect(row.getByRole('button', { name: 'Upload logo' })).toBeFocused()
})

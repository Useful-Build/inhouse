// A saved PDF's Library card shows its first page under the app's CSP (img-src 'self' data:): the card draws the page
// onto a canvas and hands the picture a data: URL. It would fail if the card handed out a blob: URL (blocked by the CSP)
// or the page stopped drawing. The upload is deleted after the test so the gallery isn't left with a file.
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { expect, test } from '../support/test-build/index.js'
import { open, originFor, signInAs } from '../support/clients/real.js'

const uploaded: { id: string; rev: number }[] = []
const keepUpload = (page: Page) => page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/library/uploads')
  .then(async r => { const { id, rev } = await r.json() as { id: string; rev: number }; uploaded.push({ id, rev }) })
test.afterEach(async ({ page }) => {
  const items = uploaded.splice(0).map(u => ({ id: u.id, ifRev: u.rev }))
  if (items.length === 0) return
  const origin = originFor('dana')
  const r = await page.request.post(`${origin}/api/library/delete`, { headers: { Origin: origin }, data: { items } })
  expect(r.status(), await r.text()).toBe(200)
})

const PDF = readFileSync(new URL('../../public-demo/library/weekly-summary.pdf', import.meta.url))

test('a saved PDF\'s Library card shows its first page under the app CSP', async ({ page, context }) => {
  await signInAs(context, 'dana')
  await open(page, 'dana', '#/library')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('All files')
  await page.evaluate(() => {
    const w = window as unknown as { appViolations: string[] }
    w.appViolations = []
    document.addEventListener('securitypolicyviolation', e => { w.appViolations.push(`${e.violatedDirective} ${e.blockedURI}`) })
  })
  const name = `E2E report ${randomBytes(4).toString('hex')}.pdf`
  const kept = keepUpload(page)
  await page.getByLabel('Files to upload').setInputFiles({ name, mimeType: 'application/pdf', buffer: PDF })
  await kept
  const card = page.getByRole('list', { name: 'Files' }).getByRole('listitem').filter({ hasText: name }).first()
  const img = card.locator('[data-tile] img')
  await expect(img).toBeVisible()
  await expect(img).toHaveAttribute('src', /^data:image\/png/)
  await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth)).toBeGreaterThan(0)
  await expect(card.locator('[data-tile]')).toContainText('2 pages')
  // Opening the card shows the same PDF in the viewer, its pages drawn from its bytes.
  await card.locator('[data-file]').click()
  const viewer = page.getByRole('dialog', { name: `File: ${name}` })
  await expect(viewer.getByRole('group', { name: `Page 1 of ${name}` })).toContainText('Weekly numbers')
  await expect(viewer.locator('[data-pdf-page="1"] canvas')).toBeVisible()
  await expect(viewer.locator('[data-pdf-page]')).toHaveCount(2)
  await expect(viewer.getByRole('group', { name: 'Pages', exact: true })).toContainText('Page 1 of 2')
  expect(await page.evaluate(() => (window as unknown as { appViolations: string[] }).appViolations), 'no CSP violation on the Library page').toEqual([])
})

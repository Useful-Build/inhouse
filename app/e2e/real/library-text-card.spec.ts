// A saved text file's Library card draws the file's own words, which the list no longer carries: the card reads them
// through the download, one byte range. It would fail if the list or the card stopped asking the way the Worker answers.
// The upload is deleted after the test so the gallery isn't left with a file.
import { randomBytes } from 'node:crypto'
import { expect, test } from '../support/test-build/index.js'
import { open, originFor, signInAs } from '../support/clients/real.js'
import { libraryTitle } from '../support/library.js'

let uploaded: { id: string; rev: number } | null = null
test.afterEach(async ({ page }) => {
  if (!uploaded) return
  const origin = originFor('dana')
  const r = await page.request.post(`${origin}/api/library/delete`, { headers: { Origin: origin }, data: { items: [{ id: uploaded.id, ifRev: uploaded.rev }] } })
  uploaded = null
  expect(r.status(), await r.text()).toBe(200)
})

test("a saved note's Library card reads its own words, in a tile the same size before and after", async ({ page, context }) => {
  await signInAs(context, 'dana')
  await open(page, 'dana', '#/library')
  await expect(libraryTitle(page)).toBeVisible()
  const name = `E2E note ${randomBytes(4).toString('hex')}.md`
  const kept = page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/library/uploads')
  await page.getByLabel('Files to upload').setInputFiles({ name, mimeType: 'text/markdown', buffer: Buffer.from('# Friday stock note\n\nCount the mugs.\n') })
  const { id, rev } = await (await kept).json() as { id: string; rev: number }
  uploaded = { id, rev }
  // The upload's own answer carries the words, so a fresh page is what makes the card read them. Its read is held.
  let release = () => {}
  const held = new Promise<void>(r => { release = r })
  await page.route(`**/api/library/${id}/download`, async route => { await held; await route.continue() })
  const read = page.waitForResponse(r => new URL(r.url()).pathname === `/api/library/${id}/download`)
  await page.reload()
  const tile = page.getByRole('list', { name: 'Files' }).getByRole('listitem').filter({ hasText: name }).first().locator('[data-tile]')
  await expect(tile).toBeVisible()
  const blank = (await tile.boundingBox())!
  release()
  expect((await read).status()).toBe(206)
  await expect(tile.locator('[data-sheet="drawn"]')).toContainText('Friday stock note')
  await expect(tile).not.toContainText('#')
  const drawn = (await tile.boundingBox())!
  expect([drawn.width, drawn.height]).toEqual([blank.width, blank.height])
})

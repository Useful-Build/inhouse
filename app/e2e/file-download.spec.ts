// A file in the conversation has a Download button: Download <file name>, which fetches it through the client and saves it.
// The demo serves a small sample file, so the whole path (chip, click, saved file) runs without a server. On the real client
// an attachment's download answers 404 until the composer's upload is wired to route 39 (the upload PR).
// A page or a sheet the agent saves opens in the side panel beside the chat; a picture it saves shows under the answer
// and enlarges. The demo's answers save the sample files in public-demo/library/ (src/agent/demo-files.ts).
import { readFileSync } from 'node:fs'
import { test as plainTest } from '@playwright/test'
import type { Page } from '@playwright/test'
import { expect, fxFor, test } from './support/fx.js'

test('Download: a sent attachment has a Download button that saves a file named like the chip', async ({ page }) => {
  await fxFor(page, undefined).seed({ demo: { ambient: 'Always' } })
  await page.goto('/?demo#/chats/stuck')
  const field = page.getByRole('textbox', { name: 'Message Inhouse' })
  await expect(field).toBeFocused()
  await field.evaluate(el => {
    const dt = new DataTransfer()
    dt.items.add(new File([new Uint8Array(4_200)], 'returns-week-46.csv', { type: 'text/csv' }))
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  })
  await field.fill('What is in this file?')
  await page.locator('[data-composer]').getByRole('button', { name: 'Send' }).click()

  // The chip in the sent message, not the composer's (that one has Remove and no Download).
  const log = page.getByRole('log', { name: 'Conversation' })
  const download = log.getByRole('button', { name: 'Download returns-week-46.csv' })
  await expect(download).toBeVisible()
  await expect(download).toBeEnabled()

  const [saved] = await Promise.all([page.waitForEvent('download'), download.click()])
  expect(saved.suggestedFilename()).toBe('returns-week-46.csv')
  expect(readFileSync(await saved.path(), 'utf8')).toContain('A sample file from the demo.')
  // Back to ready once saved.
  await expect(download).toBeEnabled()
})

/** Asks the demo agent in the seeded chat, from the composer. */
async function ask(page: Page, question: string) {
  await fxFor(page, undefined).seed({ demo: { ambient: 'Always' } })
  await page.goto('/?demo#/chats/stuck')
  const field = page.getByRole('textbox', { name: 'Message Inhouse' })
  await expect(field).toBeFocused()
  await field.fill(question)
  await page.locator('[data-composer]').getByRole('button', { name: 'Send' }).click()
}

test('Side panel: a page the agent saves opens beside the chat by itself, in its sandbox; closed, its chip opens it again; a sheet shows as a table; a picture enlarges', async ({ page }) => {
  await ask(page, "Make a dashboard of this week's numbers")
  const log = page.getByRole('log', { name: 'Conversation' })
  const panel = page.getByRole('region', { name: 'File: weekly-numbers-dashboard.html' })
  await expect(panel).toBeVisible()
  // The Library's frame, unchanged: only its own script runs, with no origin of its own.
  await expect(panel.locator('iframe')).toHaveAttribute('sandbox', 'allow-scripts')
  await expect(panel.frameLocator('iframe').getByRole('heading', { name: 'Weekly numbers' })).toBeVisible()
  await expect(panel.getByRole('note')).toHaveCount(0)
  // The answer ends with the page still beside it; the sheet saved with it didn't take its place.
  await expect(log.getByRole('button', { name: 'Open weekly-numbers.csv' })).toBeVisible()
  await expect(page.locator('[data-side-panel]')).toHaveCount(1)
  await expect(panel).toBeVisible()

  await panel.getByRole('button', { name: 'Close' }).click()
  await expect(page.locator('[data-side-panel]')).toHaveCount(0)
  await log.getByRole('button', { name: 'Open weekly-numbers-dashboard.html' }).click()
  await expect(panel).toBeVisible()

  // A sheet is the app's own table: a quoted comma and a doubled quote stay inside their cells.
  await log.getByRole('button', { name: 'Open weekly-numbers.csv' }).click()
  const sheet = page.getByRole('region', { name: 'File: weekly-numbers.csv' })
  await expect(sheet.getByRole('columnheader')).toHaveText(['Day', 'Orders', 'Revenue', 'Refund requests', 'Note'])
  await expect(sheet.getByRole('row').nth(3).getByRole('cell')).toHaveText(['Mon', '166', '$8,010', '5', 'Trail Shell Jacket, size M: 3 returns'])
  await expect(sheet.getByRole('row').nth(5).getByRole('cell').last()).toHaveText('Ad push "Fall layers" started')
  await expect(sheet).toContainText('7 rows')
  await expect(sheet.locator('iframe')).toHaveCount(0)
  await page.screenshot({ path: test.info().outputPath('side-panel-sheet.png') })

  // A picture shows under the answer and opens large in a window.
  await log.getByRole('button', { name: 'Enlarge refunds-by-product.svg' }).click()
  const large = page.getByRole('dialog', { name: 'Image: refunds-by-product.svg' })
  await expect(large.getByRole('img', { name: 'refunds-by-product.svg' })).toBeVisible()
  await large.getByRole('button', { name: 'Close' }).click()
  await expect(large).toHaveCount(0)
})

// Plain Playwright `test`, not the CSP guard: the page in the frame loads a CDN script on purpose, and the frame's
// policy stopping it is what this checks. The app's own page is checked for violations below.
plainTest('Side panel: a page that loads something from the internet says Inhouse blocks it, and nothing leaves', async ({ page }) => {
  const left: string[] = []
  // The CDN the page names: a request the browser let leave would reach this route.
  await page.route('https://cdn.jsdelivr.net/**', r => { left.push(r.request().url()); return r.abort() })
  await ask(page, 'Make a refunds page that uses a CDN library')
  await page.evaluate(() => {
    const w = window as unknown as { appViolations: string[] }
    w.appViolations = []
    document.addEventListener('securitypolicyviolation', e => { w.appViolations.push(`${e.violatedDirective} ${e.blockedURI}`) })
  })
  const panel = page.getByRole('region', { name: 'File: refunds-chart.html' })
  // The note's icon is a font ligature, so its name is in the note's text too: the words are checked, not the whole text.
  await expect(panel.getByRole('note')).toContainText('This page tried to load something from the internet, which Inhouse blocks.')
  // The rest of the page still shows: only the outside script was stopped.
  await expect(panel.frameLocator('iframe').getByRole('heading', { name: 'Refund requests by day' })).toBeVisible()
  await page.screenshot({ path: plainTest.info().outputPath('side-panel-outside-note.png') })
  expect(left).toEqual([])
  expect(await page.evaluate(() => (window as unknown as { appViolations: string[] }).appViolations)).toEqual([])
})

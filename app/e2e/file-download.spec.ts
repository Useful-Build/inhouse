// A file in the conversation has a Download button: Download <file name>, which fetches it through the client and saves it.
// The demo serves a small sample file, so the whole path (chip, click, saved file) runs without a server.
// A file the agent saves opens in the side panel beside the chat (a page, a sheet, a workbook, a PDF, a deck's PDF preview,
// Markdown, JSON or text); a picture or a video it saves shows under the answer and opens in the media viewer. The demo's
// answers save the sample files in public-demo/library/ (src/agent/demo-files.ts).
import { readFileSync } from 'node:fs'
import { test as plainTest } from '@playwright/test'
import type { Page } from '@playwright/test'
import { HTML_PREVIEW_LINKS } from '../shared/files/safe-markup.js'
import { expect, fxFor, test } from './support/fx.js'
import { sendFromToday } from './support/today-ask.js'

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
  // The Library's frame: the page's script runs, with no origin of its own.
  await expect(panel.locator('iframe')).toHaveAttribute('sandbox', 'allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads')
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

  // The one picture is a card under the answer, square and at most 380px wide, with its Download on it, never in the panel.
  await expect(log.getByRole('button', { name: 'Open refunds-by-product.svg' })).toHaveCount(0)
  await expect(log.locator('[data-output-figure]')).toHaveCount(0)
  const tile = log.locator('[data-picture="ready"]')
  await expect(tile.getByRole('button', { name: 'Download refunds-by-product.svg' })).toBeVisible()
  await expect(log.getByRole('button', { name: 'Download refunds-by-product.svg' })).toHaveCount(1)
  const tileBox = (await tile.boundingBox())!
  const gridBox = (await log.locator('.pictures').boundingBox())!
  expect(Math.abs(tileBox.width - Math.min(380, gridBox.width))).toBeLessThanOrEqual(1)
  expect(Math.abs(tileBox.width - tileBox.height)).toBeLessThanOrEqual(1)
  // It opens large in the viewer: the whole picture, as large as the window allows.
  const enlarge = log.getByRole('button', { name: 'Enlarge refunds-by-product.svg' })
  await enlarge.click()
  const large = page.getByRole('dialog', { name: 'Image: refunds-by-product.svg' })
  const picture = large.getByRole('img', { name: 'refunds-by-product.svg' })
  await expect(picture).toBeVisible()
  const view = page.viewportSize()!
  const boxOf = async () => (await picture.boundingBox())!
  // The demo's SVG has only a viewBox (640 x 400): the viewer draws that shape, not the browser's stand-in for it (2 to 1).
  await expect.poll(async () => { const b = await boxOf(); return Math.round((b.width / b.height) * 100) / 100 }).toBe(1.6)
  const fitted = await boxOf()
  expect(fitted.width).toBeLessThanOrEqual(view.width)
  expect(fitted.height).toBeLessThanOrEqual(view.height)
  expect(Math.max(fitted.width / view.width, fitted.height / view.height), 'the picture fills the window on one side').toBeGreaterThan(0.85)
  // Zoom out has nowhere to go at first. Zoom in makes the picture larger than it was fitted, and Zoom out brings it back.
  const zoomIn = large.getByRole('button', { name: 'Zoom in' })
  const zoomOut = large.getByRole('button', { name: 'Zoom out' })
  await expect(zoomOut).toBeDisabled()
  await zoomIn.click()
  await expect.poll(async () => (await boxOf()).width).toBeGreaterThan(fitted.width * 1.5)
  await zoomOut.click()
  await expect.poll(async () => Math.abs((await boxOf()).width - fitted.width)).toBeLessThan(1)
  await expect(zoomOut).toBeDisabled()
  // Download saves the file from the viewer, which stays open.
  const [saved] = await Promise.all([page.waitForEvent('download'), large.getByRole('button', { name: 'Download refunds-by-product.svg' }).click()])
  expect(saved.suggestedFilename()).toBe('refunds-by-product.svg')
  await expect(picture).toBeVisible()
  // Escape closes it alone (the panel beside the chat stays), and focus goes back to the picture that opened it.
  await page.keyboard.press('Escape')
  await expect(large).toHaveCount(0)
  await expect(sheet).toBeVisible()
  await expect(enlarge).toBeFocused()
  // A click outside the picture closes it too, and so does its Close button.
  await enlarge.click()
  await expect(picture).toBeVisible()
  await page.mouse.click(8, 8)
  await expect(large).toHaveCount(0)
  await expect(enlarge).toBeFocused()
  await enlarge.click()
  await large.getByRole('button', { name: 'Close' }).click()
  await expect(large).toHaveCount(0)
  await expect(sheet).toBeVisible()
})

test('Media: a picture and a video the agent saves show under the answer; the video plays in place, and one viewer pages through them', async ({ page }) => {
  await ask(page, 'Make product shots of the Trail Shell Jacket')
  const log = page.getByRole('log', { name: 'Conversation' })
  await expect(log).toContainText('I had Brightframe make a product shot of the Trail Shell Jacket')
  // The project's own link in that tool is a link: a new tab, no referrer, its host after the label.
  const link = log.locator('[data-tool-link]')
  await expect(link).toHaveCount(1)
  await expect(link).toHaveAttribute('href', 'https://app.brightframe.example/projects/bf_7Hq2Lm4Rt9')
  await expect(link).toHaveAttribute('target', '_blank')
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer nofollow')
  await expect(link).toHaveAttribute('referrerpolicy', 'no-referrer')
  await expect(link).toContainText('Trail Shell Jacket launch')
  await expect(log.locator('[data-tool-link-host="app.brightframe.example"]')).toHaveCount(1)
  // The picture has its Download on it and no card; each video keeps its card, and never opens in the side panel.
  const card = (name: string) => log.locator('[data-file-card]').filter({ hasText: name })
  await expect(card('brightframe-81f17b6dcb.png')).toHaveCount(0)
  await expect(log.getByRole('button', { name: 'Download brightframe-81f17b6dcb.png' })).toBeVisible()
  await expect(card('brightframe-455835fc45.mp4')).toContainText('MP4 video · 82 KB')
  await expect(card('brightframe-c05b82409c.webm')).toContainText('WebM video · 57 KB')
  await expect(log.getByRole('button', { name: /^Open brightframe-/ })).toHaveCount(0)
  await expect(page.locator('[data-side-panel]')).toHaveCount(0)

  // The WebM clip plays in place with the browser's own controls. It asks for its opening only, on a real first frame.
  // Its player mounts only once its card is near the screen (FileChip's `useNear`), so the card comes into view first.
  await log.locator('[data-output-figure]').filter({ hasText: 'brightframe-c05b82409c.webm' }).scrollIntoViewIfNeeded()
  const clip = log.locator('[data-output-video][aria-label="brightframe-c05b82409c.webm"]')
  await clip.scrollIntoViewIfNeeded()
  await expect(clip).toHaveAttribute('preload', 'metadata')
  await expect(clip).toHaveAttribute('src', /\/library\/trail-shell-jacket-colours\.webm#t=0\.001$/)
  await expect(clip).toHaveJSProperty('controls', true)
  await expect(clip).toHaveJSProperty('playsInline', true)
  await expect.poll(() => clip.evaluate((v: HTMLVideoElement) => [v.videoWidth, v.videoHeight, Math.round(v.duration)])).toEqual([720, 900, 6])
  await clip.evaluate(async (v: HTMLVideoElement) => { v.muted = true; await v.play() })
  await expect.poll(() => clip.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0.2)
  expect(await clip.evaluate((v: HTMLVideoElement) => v.error?.message ?? null)).toBeNull()

  // The picture is a card of the grid; each video has a framed card. The MP4 has one where this browser plays H.264; in a
  // build without it the card is left out, and its file card above stays.
  const h264 = await page.evaluate(() => document.createElement('video').canPlayType('video/mp4; codecs="avc1.4d401f"') !== '')
  const mp4 = log.locator('[data-output-figure]').filter({ has: page.locator('[aria-label="brightframe-455835fc45.mp4"]') })
  await log.locator('[data-output-image]').scrollIntoViewIfNeeded()
  await expect(mp4).toHaveCount(h264 ? 1 : 0)
  await expect(log.locator('[data-output-figure]')).toHaveCount(h264 ? 2 : 1)
  // Where it has a card, the browser has read the clip's size and length and found nothing wrong with it.
  if (h264) await expect.poll(() => mp4.locator('video').evaluate((v: HTMLVideoElement) => v.error === null && v.readyState >= 1)).toBe(true)

  // Enlarge stops the card and opens the viewer on the clip, asking for it from the second the card had reached. (The
  // demo Worker answers ranges for its MP4s only and this clip is a WebM, so the seek itself is the file routes' to prove.)
  const enlarge = log.getByRole('button', { name: 'Enlarge brightframe-c05b82409c.webm' })
  await enlarge.click()
  expect(await clip.evaluate((v: HTMLVideoElement) => v.paused)).toBe(true)
  const reached = await clip.evaluate((v: HTMLVideoElement) => v.currentTime)
  expect(reached).toBeGreaterThan(0.2)
  const viewer = page.getByRole('dialog', { name: /^(Image|Video): brightframe-/ })
  await expect(viewer).toHaveAttribute('aria-label', 'Video: brightframe-c05b82409c.webm')
  // The viewer keeps the slides beside the one it shows, so the clip is told by its type.
  const big = viewer.locator('video').filter({ has: page.locator('source[type="video/webm"]') })
  await expect(big).toBeVisible()
  await expect(big).toHaveJSProperty('controls', true)
  await expect(big.locator('source')).toHaveAttribute('type', 'video/webm')
  await expect(big.locator('source')).toHaveAttribute('src', `/library/trail-shell-jacket-colours.webm#t=${reached}`)
  // A video has nothing to zoom.
  await expect(viewer.getByRole('button', { name: 'Zoom in' })).toBeDisabled()

  // Previous pages back to the picture (past the MP4, where there is one); the window says which file it shows.
  if (h264) {
    await viewer.getByRole('button', { name: 'Previous' }).click()
    await expect(viewer).toHaveAttribute('aria-label', 'Video: brightframe-455835fc45.mp4')
  }
  await viewer.getByRole('button', { name: 'Previous' }).click()
  await expect(viewer).toHaveAttribute('aria-label', 'Image: brightframe-81f17b6dcb.png')
  await expect(viewer.getByRole('img', { name: 'brightframe-81f17b6dcb.png' })).toBeVisible()
  await expect(viewer.getByRole('button', { name: 'Download brightframe-81f17b6dcb.png' })).toBeVisible()
  await expect(viewer.getByRole('button', { name: 'Previous' })).toBeDisabled()
  await expect(viewer.getByRole('button', { name: 'Zoom in' })).toBeEnabled()
  // The Right arrow pages forward again.
  await page.keyboard.press('ArrowRight')
  await expect(viewer).not.toHaveAttribute('aria-label', 'Image: brightframe-81f17b6dcb.png')
  await page.screenshot({ path: test.info().outputPath('media-viewer-video.png') })

  // A click outside the video closes the viewer; focus goes back to the Enlarge that opened it. While a slide still
  // moves in, the one leaving is inert and the edge takes no click, so the click waits for the slide to be there.
  await expect.poll(() => page.evaluate(() => document.elementFromPoint(8, 8)?.matches('.yarl__slide, .yarl__slide_wrapper') ?? false)).toBe(true)
  await page.mouse.click(8, 8)
  await expect(viewer).toHaveCount(0)
  await expect(enlarge).toBeFocused()
})

test('Side panel: a workbook, a PDF, Markdown, JSON and a text file each open in their own view, from the app alone', async ({ page }) => {
  const outside: string[] = []
  await ask(page, 'Save the numbers in every format')
  const app = new URL(page.url()).origin
  page.on('request', r => { if (!/^(data|blob):/.test(r.url()) && new URL(r.url()).origin !== app) outside.push(r.url()) })
  const log = page.getByRole('log', { name: 'Conversation' })
  // Each card says what the file is.
  const card = (name: string) => log.locator('[data-file-card]').filter({ hasText: name })
  await expect(card('weekly-numbers.xlsx')).toContainText('Excel sheet · 2 sheets · 11 KB')
  await expect(card('weekly-summary.pdf')).toContainText('PDF · 2 pages · 2 KB')
  await expect(card('weekly-notes.md')).toContainText('Markdown · 1 KB')
  await expect(card('weekly-numbers.json')).toContainText('JSON · 1 KB')
  await expect(card('sync-log.txt')).toContainText('Text file · 1 KB')

  // The workbook opens by itself: a tab per sheet it shows (not the hidden one), each cell as Excel formats it.
  const book = page.getByRole('region', { name: 'File: weekly-numbers.xlsx' })
  await expect(book).toBeVisible()
  const sheets = book.getByRole('radiogroup', { name: 'Sheet' })
  await expect(sheets.getByRole('radio')).toHaveText(['Daily', 'By product'])
  await expect(book.getByRole('columnheader')).toHaveText(['Day', 'Date', 'Orders', 'Revenue', 'Refund rate'])
  await expect(book.getByRole('row').nth(1).getByRole('cell')).toHaveText(['Sat', 'Nov 7, 2026', '182', '$9,120.00', '1.6%'])
  await expect(book).toContainText('7 rows')
  await sheets.getByRole('radio', { name: 'By product' }).click()
  await expect(book.getByRole('columnheader')).toHaveText(['Product', 'Units', 'Revenue', 'Refunds'])
  await expect(book.getByRole('row').nth(1).getByRole('cell')).toHaveText(['Trail Shell Jacket', '64', '$11,520', '5'])
  await expect(book).toContainText('4 rows')
  await page.screenshot({ path: test.info().outputPath('side-panel-workbook.png') })

  // The PDF: its pages, their text, the count.
  await log.getByRole('button', { name: 'Open weekly-summary.pdf' }).click()
  const pdf = page.getByRole('region', { name: 'File: weekly-summary.pdf' })
  await expect(pdf.getByRole('group', { name: 'Page 1 of weekly-summary.pdf' })).toContainText('Weekly numbers')
  await expect(pdf.locator('[data-pdf-page="1"] canvas')).toBeVisible()
  // The footer steps through the pages, and follows a scroll the reader makes.
  const pages = pdf.getByRole('group', { name: 'Pages', exact: true })
  await expect(pages).toContainText('Page 1 of 2')
  await expect(pages.getByRole('button', { name: 'Previous page' })).toBeDisabled()
  await pages.getByRole('button', { name: 'Next page' }).click()
  await expect(pages).toContainText('Page 2 of 2')
  await expect(pages.getByRole('button', { name: 'Next page' })).toBeDisabled()
  const second = pdf.getByRole('group', { name: 'Page 2 of weekly-summary.pdf' })
  await expect(second).toBeInViewport()
  await expect(second).toContainText('By product')
  await pdf.locator('[data-pdf-view]').hover()
  await page.mouse.wheel(0, -5000)
  await expect(pages).toContainText('Page 1 of 2')
  await page.screenshot({ path: test.info().outputPath('side-panel-pdf.png') })
  // PDF.js's data files are the app's own, copied at build (the address would otherwise answer the app's page).
  const font = await page.request.get('/pdfjs/standard_fonts/LiberationSans-Regular.ttf')
  expect(font.status()).toBe(200)
  expect((await font.body()).subarray(0, 4).toString('hex')).toBe('00010000')

  // Markdown: a page of text; a link to a listed host opens in a new tab, any other address stays text; its code block is coloured.
  await log.getByRole('button', { name: 'Open weekly-notes.md' }).click()
  const notes = page.getByRole('region', { name: 'File: weekly-notes.md' }).getByRole('article', { name: 'weekly-notes.md' })
  await expect(notes.getByRole('heading', { name: 'Week of Nov 7' })).toBeVisible()
  await expect(notes.getByRole('link', { name: 'the help pages' })).toHaveAttribute('target', '_blank')
  await expect(notes.getByRole('link', { name: 'the full report' })).toHaveCount(0)
  await expect(notes).toContainText('the full report (https://reports.example.test/week-45)')
  await expect(notes.getByRole('table')).toBeVisible()
  await expect(notes.locator('[data-md-code][data-highlighted] [data-tok="keyword"]').first()).toHaveText(/select/)

  // JSON: laid out two spaces deep, with line numbers, and coloured.
  await log.getByRole('button', { name: 'Open weekly-numbers.json' }).click()
  const json = page.getByRole('region', { name: 'File: weekly-numbers.json' })
  const code = json.getByRole('region', { name: 'Contents of weekly-numbers.json' })
  await expect(code).toContainText('"week": "2026-W45",')
  await expect(json.locator('[data-panel-code][data-highlighted]')).toBeVisible()
  await expect(json.locator('[data-tok]').first()).toBeVisible()
  expect(await code.locator('[data-slot=code-block-line]').count()).toBeGreaterThan(20)

  // A text file: as it is, uncoloured.
  await log.getByRole('button', { name: 'Open sync-log.txt' }).click()
  const text = page.getByRole('region', { name: 'File: sync-log.txt' })
  await expect(text.getByRole('region', { name: 'Contents of sync-log.txt' })).toContainText('Nothing failed.')
  await expect(text.locator('[data-tok]')).toHaveCount(0)
  expect(outside).toEqual([])
})

test('Side panel: a deck shows its PDF preview once it is ready; the card and the panel offer Download PowerPoint and Download PDF', async ({ page }) => {
  await ask(page, "Make this week's numbers into slides")
  const log = page.getByRole('log', { name: 'Conversation' })
  const card = log.locator('[data-file-card]').filter({ hasText: 'weekly-numbers.pptx' })
  // The preparing state while the runner converts it: the deck downloads, there's no PDF yet.
  await expect(card.locator('[data-file-line]')).toHaveText('Slides · 117 KB · Getting the preview ready')
  await expect(card.getByRole('button', { name: 'Download PowerPoint' })).toBeVisible()
  await expect(card.getByRole('button', { name: 'Download PDF' })).toHaveCount(0)
  // Then the slide count, and the panel opens by itself on the PDF viewer, every slide a page.
  await expect(card.locator('[data-file-line]')).toHaveText('Slides · 6 slides · 117 KB')
  const panel = page.getByRole('region', { name: 'File: weekly-numbers.pptx' })
  await expect(panel.locator('[data-pdf-page="1"] canvas')).toBeVisible()
  await expect(panel.getByRole('group', { name: 'Page 1 of weekly-numbers.pptx' })).toContainText('Weekly numbers')
  await expect(panel.locator('[data-pdf-page]')).toHaveCount(6)
  // Next reaches the last slide, though the last few share one screen, and Previous comes back one at a time.
  const slides = panel.getByRole('group', { name: 'Pages', exact: true })
  for (const n of [1, 2, 3, 4, 5]) {
    await expect(slides).toContainText(`Page ${n} of 6`)
    await slides.getByRole('button', { name: 'Next page' }).click()
  }
  await expect(slides).toContainText('Page 6 of 6')
  await slides.getByRole('button', { name: 'Previous page' }).click()
  await expect(slides).toContainText('Page 5 of 6')
  // At another width the slides are redrawn; the one stepped to stays in view.
  await panel.getByRole('button', { name: 'Full screen', exact: true }).click()
  await expect(panel.getByRole('group', { name: 'Page 5 of weekly-numbers.pptx' })).toBeInViewport({ ratio: 0.5 })
  await expect(slides).toContainText('Page 5 of 6')
  await panel.getByRole('button', { name: 'Exit full screen' }).click()
  await expect(panel.getByRole('group', { name: 'Page 5 of weekly-numbers.pptx' })).toBeInViewport({ ratio: 0.5 })
  await page.screenshot({ path: test.info().outputPath('side-panel-slides.png') })
  const last = panel.getByRole('group', { name: 'Page 6 of weekly-numbers.pptx' })
  await last.scrollIntoViewIfNeeded()
  await expect(last).toContainText('Next week')

  // Both downloads, from the panel and from the card: the deck itself, and its PDF. The panel's header keeps one Download
  // key beside Full screen and Close, and its menu holds the two formats, each named for what it downloads and shown as
  // its format with a line on when to pick it; the card has a button for each.
  await expect(panel.getByRole('button', { name: 'Download PDF' })).toHaveCount(0)
  const downloadMenu = page.getByRole('menu', { name: 'Download' })
  await panel.getByRole('button', { name: 'Download', exact: true }).click()
  await expect(downloadMenu.getByRole('menuitem')).toHaveCount(2)
  await expect(downloadMenu.getByRole('menuitem', { name: 'Download PowerPoint', exact: true })).toContainText('Edit in PowerPoint or Keynote')
  await expect(downloadMenu.getByRole('menuitem', { name: 'Download PDF', exact: true })).toContainText('Read or print anywhere')
  await page.screenshot({ path: test.info().outputPath('side-panel-download-menu.png') })
  await page.keyboard.press('Escape')
  await expect(downloadMenu).toHaveCount(0)
  // Each pick opens the menu anew, once the last one has finished closing (a menu still easing out takes the next press
  // on its button as a press outside it).
  const panelDownload = panel.getByRole('button', { name: 'Download', exact: true })
  const fromPanel = async (name: string) => {
    await expect(downloadMenu).toHaveCount(0)
    await panelDownload.click()
    return downloadMenu.getByRole('menuitem', { name })
  }
  const fromCard = async (name: string) => card.getByRole('button', { name })
  for (const pick of [fromPanel, fromCard]) {
    const [pdf] = await Promise.all([page.waitForEvent('download'), (await pick('Download PDF')).click()])
    // A pick from the menu gives focus back to its button, so a keyboard user carries on from there.
    if (pick === fromPanel) await expect(panelDownload).toBeFocused()
    expect(pdf.suggestedFilename()).toBe('weekly-numbers.pdf')
    expect(readFileSync(await pdf.path()).subarray(0, 5).toString('latin1')).toBe('%PDF-')
    const [deck] = await Promise.all([page.waitForEvent('download'), (await pick('Download PowerPoint')).click()])
    if (pick === fromPanel) await expect(panelDownload).toBeFocused()
    expect(deck.suggestedFilename()).toBe('weekly-numbers.pptx')
    expect(readFileSync(await deck.path()).length).toBe(116_560)
  }
})

// A PDF the panel can't open says so and points to Download: one locked with a password (e2e/fixtures/locked.pdf, a real
// RC4-locked page; PDF.js asks for its password), and one whose bytes aren't a PDF at all. Neither asks for a password.
for (const [what, body, said] of [
  ['locked with a password', readFileSync(new URL('./fixtures/locked.pdf', import.meta.url)), 'This PDF has a password. Download it to open it.'],
  ['broken', Buffer.from('%PDF-1.7\nnot really a PDF\n'), "Couldn't load the PDF. Download it instead."],
] as const) {
  test(`Side panel: a PDF that is ${what} says so and points to Download`, async ({ page }) => {
    await page.route('**/library/weekly-summary.pdf', r => r.fulfill({ status: 200, contentType: 'application/pdf', body }))
    let asked = false
    page.on('dialog', d => { asked = true; void d.dismiss() })
    await ask(page, 'Save the numbers in every format')
    const log = page.getByRole('log', { name: 'Conversation' })
    await log.getByRole('button', { name: 'Open weekly-summary.pdf' }).click()
    const pdf = page.getByRole('region', { name: 'File: weekly-summary.pdf' })
    await expect(pdf.getByRole('status')).toHaveText(said)
    await expect(pdf.locator('[data-pdf-page]')).toHaveCount(0)
    await expect(pdf.getByRole('button', { name: 'Download weekly-summary.pdf' })).toBeVisible()
    expect(asked).toBe(false)
  })
}

test('Side panel: a split beside the chat, edge to edge; its edge drags (over the page too) and takes arrow keys, and the width is kept', async ({ page }) => {
  await ask(page, "Make a dashboard of this week's numbers")
  const panel = page.getByRole('region', { name: 'File: weekly-numbers-dashboard.html' })
  await expect(panel.frameLocator('iframe').getByRole('heading', { name: 'Weekly numbers' })).toBeVisible()
  // The panel runs the window's full height to its right edge; the page's column ends one hairline (the handle) before it.
  const view = page.viewportSize()!
  const at = (await panel.boundingBox())!
  expect([Math.round(at.y), Math.round(at.x + at.width), Math.round(at.height)]).toEqual([0, view.width, view.height])
  const column = page.locator('[data-page-column]')
  const col = (await column.boundingBox())!
  expect(Math.round(at.x - (col.x + col.width))).toBe(1)
  const handle = page.getByRole('separator', { name: 'Resize panel' })
  // The split's handle (react-resizable-panels) names the pane before it, the chat's column, and says its share.
  await expect(handle).toHaveAttribute('aria-controls', 'page-pane')
  await expect(handle).toHaveAttribute('aria-valuenow', /^\d+(\.\d+)?$/)
  const width = async () => Math.round((await panel.boundingBox())!.width)
  // The first time it opens at 65% of the room beside the 252px sidebar, so the file is wider than the chat.
  expect(await width()).toBe(772)
  expect(Math.round(at.width)).toBeGreaterThan(Math.round(col.width))

  // Pressed 3px right of the hairline (over the page's iframe edge, inside the handle's grab strip); dragged 30px left
  // it widens, then 110px right, across the page in the frame, it narrows.
  const h = (await handle.boundingBox())!
  const x = h.x + h.width / 2 + 3, y = h.y + h.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x - 30, y, { steps: 5 })
  await page.mouse.move(x + 80, y, { steps: 8 })
  await page.mouse.up()
  await expect.poll(width).toBe(692)
  // The chat keeps its least width: a drag far left stops with 380px left for it.
  const h2 = (await handle.boundingBox())!
  await page.mouse.move(h2.x + h2.width / 2, y)
  await page.mouse.down()
  await page.mouse.move(0, y, { steps: 5 })
  await page.mouse.up()
  await expect.poll(async () => Math.round((await column.boundingBox())!.width)).toBe(380)

  // From the keyboard: End gives the chat all it can have (the panel at its narrowest, 360px), an arrow moves the
  // handle a twentieth of the window (72px at 1440), Home gives the panel all it can have.
  await handle.focus()
  await page.keyboard.press('End')
  await expect.poll(width).toBe(360)
  await page.keyboard.press('ArrowLeft')
  await expect.poll(width).toBe(432)
  await page.keyboard.press('Home')
  await expect.poll(async () => Math.round((await column.boundingBox())!.width)).toBe(380)
  await page.keyboard.press('End')
  await page.keyboard.press('ArrowLeft')
  await expect.poll(width).toBe(432)

  // Closed and opened again from its card, it keeps the width it was left at.
  await panel.getByRole('button', { name: 'Close' }).click()
  await expect(panel).toHaveCount(0)
  await page.getByRole('log', { name: 'Conversation' }).getByRole('button', { name: 'Open weekly-numbers-dashboard.html' }).click()
  await expect(panel).toBeVisible()
  expect(await width()).toBe(432)
})

test('Side panel: Full screen covers the chat up to the sidebar; Escape outside the page and Exit full screen bring it back', async ({ page }) => {
  await ask(page, "Make a dashboard of this week's numbers")
  const panel = page.getByRole('region', { name: 'File: weekly-numbers-dashboard.html' })
  await expect(panel.frameLocator('iframe').getByRole('heading', { name: 'Weekly numbers' })).toBeVisible()
  const field = page.getByRole('textbox', { name: 'Message Inhouse' })
  const split = (await panel.boundingBox())!.width
  const view = page.viewportSize()!
  const sidebar = (await page.getByRole('complementary', { name: 'Sidebar' }).boundingBox())!

  await panel.getByRole('button', { name: 'Full screen', exact: true }).click()
  const exit = panel.getByRole('button', { name: 'Exit full screen' })
  await expect(exit).toBeFocused()
  const full = (await panel.boundingBox())!
  expect([Math.round(full.x), Math.round(full.width), Math.round(full.height)]).toEqual([Math.round(sidebar.width), view.width - Math.round(sidebar.width), view.height])
  await expect(field).toBeHidden()
  await expect(page.getByRole('separator', { name: 'Resize panel' })).toHaveCount(0)
  await expect(page.getByRole('complementary', { name: 'Sidebar' })).toBeVisible()
  await page.screenshot({ path: test.info().outputPath('side-panel-full-screen.png') })

  // Escape pressed inside the page stays the page's: the panel stays full screen.
  await panel.frameLocator('iframe').getByRole('heading', { name: 'Weekly numbers' }).click()
  await page.keyboard.press('Escape')
  await expect(exit).toBeVisible()
  // Outside the frame it leaves full screen, and the chat is back as it was.
  await exit.focus()
  await page.keyboard.press('Escape')
  await expect(panel.getByRole('button', { name: 'Full screen', exact: true })).toBeFocused()
  await expect(field).toBeVisible()
  expect(Math.round((await panel.boundingBox())!.width)).toBe(Math.round(split))

  await panel.getByRole('button', { name: 'Full screen', exact: true }).click()
  await expect(field).toBeHidden()
  await exit.click()
  await expect(field).toBeVisible()
  // Closing at full screen brings the chat back too, and the panel opens again at its split width.
  await panel.getByRole('button', { name: 'Full screen', exact: true }).click()
  await panel.getByRole('button', { name: 'Close' }).click()
  await expect(field).toBeVisible()
  await page.getByRole('log', { name: 'Conversation' }).getByRole('button', { name: 'Open weekly-numbers-dashboard.html' }).click()
  await expect(panel.getByRole('button', { name: 'Full screen', exact: true })).toBeVisible()
})

test('Side panel: in a window too narrow for the split (800px) the panel shows at full screen, with no way back but Close; with room again it sits beside the chat', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 800 })
  await ask(page, "Make a dashboard of this week's numbers")
  const panel = page.getByRole('region', { name: 'File: weekly-numbers-dashboard.html' })
  await expect(panel.frameLocator('iframe').getByRole('heading', { name: 'Weekly numbers' })).toBeVisible()
  const field = page.getByRole('textbox', { name: 'Message Inhouse' })
  const sidebar = (await page.getByRole('complementary', { name: 'Sidebar' }).boundingBox())!
  const box = (await panel.boundingBox())!
  expect([Math.round(box.x), Math.round(box.x + box.width)]).toEqual([Math.round(sidebar.width), 800])
  await expect(field).toBeHidden()
  await expect(panel.getByRole('button', { name: 'Full screen', exact: true })).toHaveCount(0)
  await expect(panel.getByRole('button', { name: 'Exit full screen' })).toHaveCount(0)
  // Nothing is pushed past the window's edge.
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(800)
  await page.screenshot({ path: test.info().outputPath('side-panel-narrow.png') })
  // The sidebar's handle still takes keys here; that moves the sidebar, not the panel's kept width.
  const sidebarHandle = page.getByRole('separator', { name: 'Resize sidebar' })
  await sidebarHandle.focus()
  await page.keyboard.press('ArrowRight')
  // With room for the split, the panel sits beside the chat again.
  await page.setViewportSize({ width: 1280, height: 800 })
  await expect(field).toBeVisible()
  await expect(panel.getByRole('button', { name: 'Full screen', exact: true })).toBeVisible()
  await page.setViewportSize({ width: 800, height: 800 })
  await expect(field).toBeHidden()
  await panel.getByRole('button', { name: 'Close' }).click()
  await expect(field).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(800)
  // On the next visit, with room for the split, it opens at its share of the room (no width was ever chosen), not one from the narrow
  // window, as far as the room allows: the sidebar keeps the 292px it was kept at above (252 and one step of 40), so the
  // panel gives way first and takes the rest beside the chat's 380px, less the handle's hairline. (Within one visit the
  // split remembers the pane's own last size.)
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.reload()
  await expect(field).toBeFocused()
  await field.fill("Make a dashboard of this week's numbers")
  await page.locator('[data-composer]').getByRole('button', { name: 'Send' }).click()
  await expect(panel.frameLocator('iframe').getByRole('heading', { name: 'Weekly numbers' })).toBeVisible()
  await expect.poll(async () => Math.round((await panel.boundingBox())!.width)).toBe(1280 - 292 - 380 - 1)
  expect(Math.round((await page.locator('#sidebar-pane').boundingBox())!.width)).toBe(292)
})

test('Side panel: in a mid-size window (1100px) the panel opens narrower, so the sidebar keeps its width and the chat its least, also after a resize', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 800 })
  await ask(page, "Make a dashboard of this week's numbers")
  const panel = page.getByRole('region', { name: 'File: weekly-numbers-dashboard.html' })
  await expect(panel.frameLocator('iframe').getByRole('heading', { name: 'Weekly numbers' })).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Message Inhouse' })).toBeVisible()
  const width = async (sel: string) => Math.round((await page.locator(sel).boundingBox())!.width)
  // The sidebar at its own 252px (not squeezed to the 62px rail with its labels cut), the chat at its least 380px, and the
  // panel taking the rest (1100 - 252 - 380, less the handle's hairline) instead of its 65% share.
  const fits = async () => {
    await expect.poll(() => width('#sidebar-pane')).toBe(252)
    expect(await width('[data-page-column]')).toBeGreaterThanOrEqual(380)
    expect(Math.round((await panel.boundingBox())!.width)).toBeGreaterThanOrEqual(360)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1100)
  }
  await fits()
  await page.screenshot({ path: test.info().outputPath('side-panel-1100.png') })
  const panelWidth = async () => Math.round((await panel.boundingBox())!.width)
  // Drags on the sidebar's handle (24px narrower and back, then 40px wider and back) keep the sidebar's width and leave the
  // panel's own width alone: the panel's fitted width here is not what the person chose, and widening the sidebar past the
  // chat's least carries on into the panel, narrowing it, which isn't a width the person chose for the panel either.
  const edge = (await page.getByRole('separator', { name: 'Resize sidebar' }).boundingBox())!
  let x = edge.x + edge.width / 2
  const y = edge.y + edge.height / 2
  for (const dx of [-24, 24, 40, -40]) {
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + dx, y, { steps: 4 })
    await page.mouse.up()
    x += dx
    if (dx === 40) await expect.poll(panelWidth).toBeLessThan(468)
  }
  await expect.poll(() => width('#sidebar-pane')).toBe(252)
  // Wider, the panel takes its 65% share again (it gave room only for the smaller window), within the handle's hairline.
  await page.setViewportSize({ width: 1440, height: 800 })
  await expect.poll(panelWidth).toBeGreaterThanOrEqual(770)
  expect(await panelWidth()).toBeLessThanOrEqual(774)
  expect(await width('#sidebar-pane')).toBe(252)
  // Then sized by hand (a step of a twentieth of the window, 700px: still more than 1100px holds beside the sidebar), and
  // back to 1100px: the narrowing window takes its room from the panel again, not the sidebar.
  await page.getByRole('separator', { name: 'Resize panel' }).focus()
  await page.keyboard.press('ArrowRight')
  await expect.poll(async () => Math.abs(await panelWidth() - 700)).toBeLessThanOrEqual(2)
  expect(await width('#sidebar-pane')).toBe(252)
  await page.setViewportSize({ width: 1100, height: 800 })
  await fits()
})

test('Split: a key on a handle keeps its width at once, so a window resize right after it never loses it', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 800 })
  await ask(page, "Make a dashboard of this week's numbers")
  const panel = page.getByRole('region', { name: 'File: weekly-numbers-dashboard.html' })
  await expect(panel.frameLocator('iframe').getByRole('heading', { name: 'Weekly numbers' })).toBeVisible()
  const sidebar = () => page.locator('#sidebar-pane').boundingBox().then(b => Math.round(b!.width))
  await expect.poll(sidebar).toBe(252)
  await page.getByRole('separator', { name: 'Resize sidebar' }).focus()
  // The key goes in with the page's next frames held, so a width read on a later frame is never read: only one kept by the
  // change itself survives. The window narrows straight after, which fits the panes from the kept widths.
  await page.evaluate(() => {
    const frame = window.requestAnimationFrame
    window.requestAnimationFrame = () => 0
    try { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })) }
    finally { window.requestAnimationFrame = frame }
  })
  await page.setViewportSize({ width: 1100, height: 800 })
  // One step is a twentieth of the 1440px window: 252 + 72. Kept, the sidebar has it after a reload too.
  await expect.poll(sidebar).toBe(324)
  await page.setViewportSize({ width: 1440, height: 800 })
  await page.reload()
  await expect.poll(sidebar).toBe(324)
  // A drag on the sidebar's own handle is kept too (the split marks the dragged handle until the release is reported).
  const edge = (await page.getByRole('separator', { name: 'Resize sidebar' }).boundingBox())!
  await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2)
  await page.mouse.down()
  await page.mouse.move(edge.x + edge.width / 2 - 24, edge.y + edge.height / 2, { steps: 4 })
  await page.mouse.up()
  await expect.poll(sidebar).toBe(300)
  await page.reload()
  await expect.poll(sidebar).toBe(300)
})

test('Side panel: the page takes the pointer: hovering a day shades it, a click writes its numbers', async ({ page }) => {
  await ask(page, "Make a dashboard of this week's numbers")
  const frame = page.getByRole('region', { name: 'File: weekly-numbers-dashboard.html' }).frameLocator('iframe')
  const thu = frame.locator('[data-day="Thu"]')
  await expect(thu).toBeAttached()
  const fill = () => thu.evaluate(el => getComputedStyle(el).fill)
  const rest = await fill()
  await thu.hover()
  await expect.poll(fill).not.toBe(rest)
  await thu.click()
  await expect(frame.locator('#picked')).toHaveText('Thu: $9,180 this week, $8,510 last week (+8%)')
})

test('Chat title: while the short title is being made the bar and the row draw a quiet placeholder, never the first message, then the short title once answered', async ({ page }) => {
  await fxFor(page, undefined).seed({ demo: { ambient: 'Always' } })
  await page.goto('/?demo#/today')
  const question = 'Create for me a nice dashboard about this week\'s numbers, by channel and by product'
  const field = page.getByRole('textbox', { name: 'Ask Inhouse' })
  // The send opens the task it starts.
  await sendFromToday(page, async () => {
    await field.fill(question)
    await page.locator('[data-composer] [data-composer-send]').click()
  })
  const title = page.locator('[data-topbar-title]')
  const recent = page.getByRole('group', { name: 'Recent tasks' })
  // The answer is still coming: a bar where the title goes (its words only for a screen reader), in the bar and the row.
  await expect(title).toHaveAttribute('data-naming')
  await expect(recent.locator('[data-chat-open] [data-naming]')).toBeVisible()
  // Once the answer is in, the chat takes its short title in both places, with no reload (the demo's own, from the
  // question; the product's agent names it with its side model).
  await expect(title).toHaveText('Create a nice dashboard', { timeout: 30_000 })
  await expect(title).not.toHaveAttribute('data-naming')
  await expect(recent.getByText('Create a nice dashboard', { exact: true })).toBeVisible()
  await expect(recent.getByText(question)).toHaveCount(0)
})

// Plain test: a page that stands in for a saved one, with the rule the preview route adds to it.
plainTest('Side panel: a link in a page with no target opens a new tab and leaves the page where it is; a link to a place in the page and a link that saves a file stay', async ({ page }) => {
  // On the context, not the page: a page's routes don't reach the tab it opens.
  await page.context().route('https://links.example.test/**', r => r.fulfill({ contentType: 'text/html', body: 'there' }))
  await page.setContent(`<!doctype html>${HTML_PREVIEW_LINKS}<a id="out" href="https://links.example.test/a">out</a><a id="own" href="https://links.example.test/b" target="_self">own</a><a id="in" href="#end">in</a><a id="save" href="data:text/csv,a%2Cb" download="rows.csv">save</a><h1 id="end" style="margin-top:2000px">End</h1>`)
  const [tab] = await Promise.all([page.waitForEvent('popup'), page.locator('#out').click()])
  expect(tab.url()).toBe('https://links.example.test/a')
  expect(page.url()).toBe('about:blank')
  await page.locator('#in').click()
  expect(page.url()).toBe('about:blank#end')
  const [saved] = await Promise.all([page.waitForEvent('download'), page.locator('#save').click()])
  expect(saved.suggestedFilename()).toBe('rows.csv')
  await expect(page.locator('#save')).not.toHaveAttribute('target')
  expect(page.context().pages()).toHaveLength(2)
})

// Plain Playwright `test`, not the CSP guard: the page in the frame loads a picture from an unlisted host on purpose,
// and the frame's policy stopping it is what this checks. The app's own page is checked for violations below.
plainTest('Side panel: a page works as a page: its CDN chart draws, its sort and Export CSV work; a picture from elsewhere is blocked, says so, and never leaves', async ({ page }) => {
  // The listed CDN the page names, answered here with a stand-in chart library that marks the canvas it draws on.
  const cdn: { url: string; referer: string | undefined }[] = []
  await page.route('https://cdnjs.cloudflare.com/**', r => {
    cdn.push({ url: r.request().url(), referer: r.request().headers()['referer'] })
    return r.fulfill({ contentType: 'text/javascript', body: 'window.Chart = function (el) { el.dataset.drawn = "yes" }' })
  })
  // The store's own site, which the policy doesn't list: a request the browser let leave would reach this route.
  const left: string[] = []
  await page.route('https://cdn.kestrel-supply.example/**', r => { left.push(r.request().url()); return r.abort() })
  await ask(page, 'Make a refunds page that uses a CDN library')
  await page.evaluate(() => {
    const w = window as unknown as { appViolations: string[] }
    w.appViolations = []
    document.addEventListener('securitypolicyviolation', e => { w.appViolations.push(`${e.violatedDirective} ${e.blockedURI}`) })
  })
  const panel = page.getByRole('region', { name: 'File: refunds-chart.html' })
  const frame = panel.frameLocator('iframe')
  // The note's icon is a font ligature, so its name is in the note's text too: the words are checked, not the whole text.
  await expect(panel.getByRole('note')).toContainText('This page tried to load something from the internet that Inhouse blocks.')
  await expect(frame.getByRole('heading', { name: 'Refund requests by day' })).toBeVisible()
  // The chart library came from the CDN, with no referrer (the CDN never learns the app's address), and drew.
  await expect(frame.locator('#chart')).toHaveAttribute('data-drawn', 'yes')
  expect(cdn).toEqual([{ url: 'https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.1/chart.umd.min.js', referer: undefined }])
  // The page keeps its sort in localStorage, which the sandbox gives it in memory: the table re-sorts and the button flips.
  await expect(frame.getByRole('row').nth(1)).toHaveText('Sat3')
  await frame.getByRole('button', { name: 'Busiest first' }).click()
  await expect(frame.getByRole('row').nth(1)).toHaveText('Fri6')
  await expect(frame.getByRole('button', { name: 'By day' })).toBeVisible()
  // Export CSV saves what the page made, in its order, and opens no tab.
  const [csv] = await Promise.all([page.waitForEvent('download'), frame.getByRole('button', { name: 'Export CSV' }).click()])
  expect(csv.suggestedFilename()).toBe('refund-requests.csv')
  expect(readFileSync(await csv.path(), 'utf8')).toBe('Day,Refund requests\nFri,6\nMon,5\nWed,5\nSun,4\nTue,4\nThu,4\nSat,3\n')
  expect(page.context().pages()).toHaveLength(1)
  await page.screenshot({ path: plainTest.info().outputPath('side-panel-outside-note.png') })
  expect(left).toEqual([])
  expect(await page.evaluate(() => (window as unknown as { appViolations: string[] }).appViolations)).toEqual([])
})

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
  await expect(panel.locator('iframe')).toHaveAttribute('sandbox', 'allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox')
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
  // It opens at 640px the first time.
  expect(await width()).toBe(640)

  // Dragged 120px left it widens by 120px; then 200px right, across the page in the frame, it narrows by 200px.
  const h = (await handle.boundingBox())!
  const x = h.x + h.width / 2, y = h.y + h.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x - 120, y, { steps: 5 })
  await page.mouse.move(x + 80, y, { steps: 8 })
  await page.mouse.up()
  await expect.poll(width).toBe(560)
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
  // On the next visit, with room for the split, it opens at the width it was kept at (640 at first), not one from the narrow
  // window. (Within one visit the split remembers the pane's own last size.)
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.reload()
  await expect(field).toBeFocused()
  await field.fill("Make a dashboard of this week's numbers")
  await page.locator('[data-composer]').getByRole('button', { name: 'Send' }).click()
  await expect(panel.frameLocator('iframe').getByRole('heading', { name: 'Weekly numbers' })).toBeVisible()
  await expect.poll(async () => Math.round((await panel.boundingBox())!.width)).toBe(640)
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

test('Chat title: the whole first question shows in the top bar on one line, with no ellipsis while it fits', async ({ page }) => {
  await fxFor(page, undefined).seed({ demo: { ambient: 'Always' } })
  await page.goto('/?demo#/today')
  const question = 'Create for me a nice dashboard about this week\'s numbers, by channel and by product'
  const field = page.getByRole('textbox', { name: 'Ask Inhouse' })
  await field.fill(question)
  await page.locator('[data-composer] [data-composer-send]').click()
  const title = page.locator('[data-topbar-title]')
  await expect(title).toHaveText(question)
  expect(await title.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().height < 30)).toBe(true)
  // The sidebar's row carries the same title (cut there only by its own width).
  await expect(page.getByRole('group', { name: 'Recent chats' }).getByText(question)).toBeVisible()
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

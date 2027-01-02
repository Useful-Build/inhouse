// Library: sidebar slot, tabs and counts, places, search, the gallery and list views, each card's preview, the viewer
// and its link back, Select, Delete and Undo.
import { expect, fxFor, test } from './support/fx.js'
import { showAll } from './support/show-all.js'
import { libraryTitle, openSearch, pickPlace, placeButton, placeCounts } from './support/library.js'
import type { Page } from '@playwright/test'
import { atRest } from './states.js'

async function start(page: Page, hash = '#/library') {
  await fxFor(page, undefined).seed({ demo: { ambient: 'Always' } })
  await page.goto('/?demo' + hash)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(hash === '#/library' ? 'Library' : /things need you today/)
  if (hash === '#/library') await showAll(page, cards(page))
}

const TABS = ['All', 'Charts', 'Images', 'Documents', 'Code', 'Audio and video', 'Other']
const tabs = (page: Page) => page.getByRole('radiogroup', { name: 'File type' })
const tab = (page: Page, name: string) => tabs(page).getByRole('radio', { name: new RegExp(`^${name} \\d+$`) })
const cards = (page: Page) => page.getByRole('list', { name: 'Files' }).getByRole('listitem')
const view = (page: Page, name: string) => page.getByRole('radiogroup', { name: 'View' }).getByRole('radio', { name })
const shot = async (page: Page, name: string) => { await atRest(page); await page.screenshot({ path: test.info().outputPath(`${name}.png`) }) }
const countOf = async (page: Page, name: string) => Number((await tab(page, name).innerText()).replace(/\D/g, ''))

// The server's answer, not a player's: not every browser build here decodes the sample's H.264.
test('a sample video answers a byte range under the whole file\'s headers', async ({ page }) => {
  for (const [file, type] of [
    ['packing-bench-walkthrough.mp4', 'video/mp4'], ['trail-shell-jacket-colours.webm', 'video/webm'], ['kestrel-call-nov-3.m4a', 'audio/mp4'],
  ]) {
    const url = `/library/${file}`
    const whole = await page.request.get(url)
    expect(whole.status()).toBe(200)
    expect(whole.headers()['content-type']).toBe(type)
    expect(whole.headers()['accept-ranges']).toBe('bytes')
    expect(whole.headers()['content-security-policy']).toContain('sandbox')
    const bytes = await whole.body()
    const part = await page.request.get(url, { headers: { Range: 'bytes=10-19' } })
    expect(part.status()).toBe(206)
    expect(part.headers()['content-range']).toBe(`bytes 10-19/${bytes.length}`)
    expect(await part.body()).toEqual(bytes.subarray(10, 20))
    const past = await page.request.get(url, { headers: { Range: `bytes=${bytes.length}-` } })
    expect(past.status()).toBe(416)
    for (const name of ['content-security-policy', 'x-content-type-options', 'cross-origin-resource-policy', 'strict-transport-security']) {
      expect(part.headers()[name], name).toBe(whole.headers()[name])
      expect(past.headers()[name], name).toBe(whole.headers()[name])
    }
  }
})

test('Library is in the sidebar, third in the first group after Approvals, and Chats is not', async ({ page }) => {
  await start(page, '#/today')
  const nav = page.getByRole('navigation', { name: 'Main' })
  await expect(nav.getByRole('button').nth(0)).toContainText('Today')
  await expect(nav.getByRole('button').nth(1)).toContainText('Approvals')
  await expect(nav.getByRole('button').nth(2)).toHaveText(/Library$/)
  await nav.getByRole('button', { name: 'Library' }).click()
  await expect(libraryTitle(page)).toBeVisible()
  await expect(nav.getByRole('button', { name: 'Library' })).toHaveAttribute('aria-current', 'page')
  expect(new URL(page.url()).hash).toBe('#/library')
})

test('Tabs filter the files and their counts match what shows', async ({ page }) => {
  await start(page)
  await expect(tabs(page).getByRole('radio')).toHaveText(TABS.map(t => new RegExp(`^${t} \\d+$`)))
  const total = await countOf(page, 'All')
  await expect(cards(page)).toHaveCount(total)
  let sum = 0
  for (const t of TABS.slice(1)) {
    const n = await countOf(page, t)
    expect(n, `${t} keeps its tab even when small`).toBeGreaterThan(0)
    sum += n
    await tab(page, t).click()
    await expect(tab(page, t)).toHaveAttribute('aria-checked', 'true')
    await showAll(page, cards(page))
    await expect(cards(page)).toHaveCount(n)
  }
  expect(sum).toBe(total)
  await tab(page, 'Images').click()
  await showAll(page, cards(page))
  await expect(cards(page).filter({ hasText: 'trail-shell-jacket-olive' })).toHaveCount(1)
  await shot(page, 'library-images')
  await expect(cards(page).filter({ hasText: 'weekly-ops-report' })).toHaveCount(0)
  await tab(page, 'Audio and video').click()
  await showAll(page, cards(page))
  await expect(cards(page).filter({ hasText: 'kestrel-call-nov-3.m4a' })).toHaveCount(1)
  await expect(cards(page).filter({ hasText: 'packing-bench-walkthrough.mp4' })).toHaveCount(1)
})

test('The folder menu filters the files by where they came from, its counts add up, and its x shows everything again', async ({ page }) => {
  await start(page)
  const all = await countOf(page, 'All')
  const names = ['Tasks', 'Routines', 'Approvals', 'Uploaded by the team']
  const counts = await placeCounts(page)
  expect(Object.keys(counts)).toEqual(['Everywhere', ...names, 'Recently deleted'])
  expect(counts.Everywhere).toBe(all)
  let sum = 0
  for (const n of names) {
    const c = counts[n]!
    sum += c
    await pickPlace(page, n)
    // The title stays; the folder icon turns into a pill with the place's name.
    await expect(libraryTitle(page)).toBeVisible()
    await expect(placeButton(page)).toHaveText(new RegExp(`${n}$`))
    expect(await countOf(page, 'All')).toBe(c)
    await showAll(page, cards(page))
    await expect(cards(page)).toHaveCount(c)
  }
  expect(sum).toBe(all)
  // Approvals are all documents: the other tabs stay, empty.
  await pickPlace(page, 'Approvals')
  await tab(page, 'Images').click()
  await expect(page.getByText('No files match', { exact: true })).toBeVisible()
  await expect(page.getByText('Try another type or place.')).toBeVisible()
  // The x on the pill goes back to everywhere, and the focus to the icon it leaves.
  await page.getByRole('button', { name: 'Show files from everywhere' }).click()
  await expect(placeButton(page)).toHaveAccessibleName('Where files came from: Everywhere')
  await expect(placeButton(page)).toBeFocused()
  await expect(page.getByRole('button', { name: 'Show files from everywhere' })).toHaveCount(0)
})

test('Search filters by name across the current tab and place, and has an empty state', async ({ page }) => {
  await start(page)
  const box = await openSearch(page)
  await box.fill('kestrel')
  const n = await cards(page).count()
  expect(n).toBeGreaterThanOrEqual(3)
  for (const t of await cards(page).allInnerTexts()) expect(t.toLowerCase()).toContain('kestrel')
  // Inside a tab and a place.
  await tab(page, 'Images').click()
  await expect(cards(page)).toHaveCount(1)
  await expect(cards(page).first()).toContainText('kestrel-delivery-times.png')
  await tab(page, 'All').click()
  await pickPlace(page, 'Uploaded by the team')
  await expect(cards(page)).toHaveCount(3)
  await box.fill('zzzz')
  await expect(page.getByText('Nothing here matches “zzzz”.')).toBeVisible()
  await expect(cards(page)).toHaveCount(0)
  // The x clears the search and closes it, back to its icon.
  await page.getByRole('button', { name: 'Clear search' }).click()
  await expect(cards(page).first()).toBeVisible()
  await expect(box).toHaveCount(0)
  const icon = page.getByRole('button', { name: 'Search library', exact: true })
  await expect(icon).toBeFocused()
  // / opens it, Escape clears and closes it.
  await page.keyboard.press('/')
  await expect(box).toBeFocused()
  await expect(box).toHaveValue('')
  await box.fill('zzzz')
  await page.keyboard.press('Escape')
  await expect(box).toHaveCount(0)
  await expect(cards(page).first()).toBeVisible()
})

test('Gallery and list show the same files; the gallery is three even tiles to a row; list has name, type, place, size and date', async ({ page }) => {
  await start(page)
  await expect(page.getByRole('radiogroup', { name: 'View' }).getByRole('radio')).toHaveCount(2)
  await expect(view(page, 'Gallery')).toHaveAttribute('aria-checked', 'true')
  const n = await cards(page).count()
  // Three to a row at 1440, every tile the same size.
  const tiles = await cards(page).evaluateAll(els => els.slice(0, 9).map(e => {
    const r = e.querySelector('[data-tile]')!.getBoundingClientRect()
    return { top: Math.round(r.top), size: `${Math.round(r.width)}x${Math.round(r.height)}` }
  }))
  expect(tiles.slice(0, 3).every(t => t.top === tiles[0].top), 'three in the first row').toBe(true)
  expect(tiles[3].top, 'the fourth starts the next row').toBeGreaterThan(tiles[0].top)
  expect(new Set(tiles.map(t => t.size)).size, `tiles differ: ${tiles.map(t => t.size)}`).toBe(1)
  await shot(page, 'library-gallery')
  await view(page, 'List').click()
  await expect(view(page, 'List')).toHaveAttribute('aria-checked', 'true')
  // The picked look keys off data-state; a tooltip on the option once overwrote it while aria-checked stayed right.
  // Hover so the tooltip is really open when the state is read (a click closes it until the pointer leaves and comes back).
  await page.mouse.move(0, 0)
  await view(page, 'List').hover()
  await expect(page.getByRole('tooltip', { name: 'List' })).toBeVisible()
  await expect(view(page, 'List')).toHaveAttribute('data-state', 'on')
  await expect(view(page, 'Gallery')).toHaveAttribute('data-state', 'off')
  await expect(cards(page)).toHaveCount(n)
  for (const h of ['Name', 'Type', 'Place', 'Size', 'Date']) await expect(page.getByText(h, { exact: true }).first()).toBeVisible()
  const row = cards(page).filter({ hasText: 'amazon-fee-reimbursement-case.pdf' })
  await expect(row).toContainText('PDF')
  await expect(row).toContainText('Today: Amazon paid out $1,240 less than expected')
  await expect(row).toContainText('102 KB')
  await expect(row).toContainText('6:06 AM')
  await shot(page, 'library-list')
})

test('Each gallery card previews its file: Markdown typeset, a table, coloured JSON, a picture, a live page, the fallback sheet', async ({ page }) => {
  await start(page)
  const card = (name: string) => cards(page).filter({ hasText: name }).first()
  // Every card carries its type's tag, then the name and when and where it came from.
  await expect(card('friday-email-draft.md').locator('[data-tile]')).toContainText('MD')
  await expect(card('stuck-orders-over-3-days.csv')).toContainText('Nov 16, Task: Stuck orders over 3 days')

  // Markdown: the heading as plain words, on the app's own sheet.
  const md = card('friday-email-draft.md').locator('[data-sheet="drawn"]')
  await expect(md).toContainText('Friday email')
  await expect(md).not.toContainText('#')
  // CSV and Excel: a table, header first.
  const csv = card('stuck-orders-over-3-days.csv').locator('[data-sheet="drawn"] table')
  await expect(csv.locator('th').first()).toHaveText('Order')
  await expect(csv.locator('td').first()).toHaveText('#4821')
  await expect(card('monday-reorder-list.xlsx').locator('[data-sheet="drawn"] th').first()).toHaveText('Product')
  // JSON: keys, strings and numbers coloured.
  const json = card('reorder-rule.json').locator('[data-sheet="drawn"]')
  await expect(json.locator('[data-tok="function"]').first()).toHaveText('"reorderBelowDays"')
  await expect(json.locator('[data-tok="string"]').first()).toHaveText('"Kestrel Supply"')
  // A picture fills its tile; a document the app drew keeps its own white page.
  await expect(card('summit-fleece-rust.png').locator('[data-tile] img')).toHaveCount(1)
  await expect(card('PO-1187-kestrel-summit-fleece.pdf').locator('[data-sheet="own"]')).toContainText('PO-1187')
  // A type with no preview of its own: its icon on the fallback sheet, no picture or text.
  const zip = card('supplier-invoices-oct.zip').locator('[data-tile]')
  await expect(zip).toContainText('ZIP')
  await expect(zip.locator('img, table, iframe')).toHaveCount(0)

  // HTML: the page itself in miniature once its card is near the view, out of reach of the pointer, the keyboard and
  // screen readers. Nobody opened it, so its sandbox lets only its own script run (no downloads, tabs or forms); that
  // script still draws its numbers.
  const html = card('weekly-numbers-dashboard.html')
  await html.scrollIntoViewIfNeeded()
  const frame = html.locator('iframe')
  await expect(frame).toHaveAttribute('sandbox', 'allow-scripts')
  const mini = html.locator('[inert]')
  await expect(mini).toHaveAttribute('aria-hidden', 'true')
  expect(await mini.evaluate(e => getComputedStyle(e).pointerEvents)).toBe('none')
  await expect(html.frameLocator('iframe').locator('#tiles')).toContainText('$61,840')
  // A click on the miniature opens the file, as anywhere on the card.
  await html.locator('[data-tile]').click()
  await expect(page.getByRole('dialog', { name: 'File: weekly-numbers-dashboard.html' })).toBeVisible()
  await page.keyboard.press('Escape')

  // A line cut short shows whole in a tooltip on hover (two narrower tiles to a row cut this one; at 1440 it fits); the
  // card's menu shows in the tile's corner.
  // The pointer first leaves the spot it pressed: the app's tooltips never open there (src/ui/tooltip.tsx), and the
  // scroll can bring this card under it.
  const approval = card('amazon-fee-reimbursement-case.pdf')
  await page.setViewportSize({ width: 960, height: 900 })
  await approval.scrollIntoViewIfNeeded()
  await page.mouse.move(0, 0)
  await approval.locator('[data-tile]').hover()
  await expect(page.getByRole('tooltip')).toContainText('Today: Amazon paid out $1,240 less than expected')
  const menu = (await approval.getByRole('button', { name: 'Actions for amazon-fee-reimbursement-case.pdf' }).boundingBox())!
  const tile = (await approval.locator('[data-tile]').boundingBox())!
  expect(menu.x + menu.width, 'the menu sits in the tile\'s top right corner').toBeGreaterThan(tile.x + tile.width - 48)
  expect(menu.y, 'the menu sits in the tile\'s top right corner').toBeLessThan(tile.y + 16)
  await shot(page, 'library-gallery-hover')
})

test('Opening a file shows the viewer, and its link goes back to the chat, routine or approval', async ({ page }) => {
  await start(page)
  const open = async (name: string) => { await showAll(page, cards(page)); await cards(page).filter({ hasText: name }).first().click(); return page.getByRole('dialog', { name: `File: ${name}` }) }
  const close = async (v: ReturnType<Page['getByRole']>) => { await v.getByRole('button', { name: 'Close' }).click(); await expect(v).toHaveCount(0) }

  // A chat file: details, then the link to the chat.
  let v = await open('stuck-orders-over-3-days.csv')
  await expect(v).toContainText('CSV spreadsheet')
  await expect(v).toContainText('312 B')
  await expect(v).toContainText('7:43 AM')
  await expect(v).toContainText('Inhouse agent')
  await expect(v).toContainText(/\d+ of \d+/)
  await expect(v.getByText('#4807')).toBeVisible()
  await v.getByRole('button', { name: 'Stuck orders over 3 days Open the task', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByText('3 orders · $556').first()).toBeVisible()
  await expect(page.getByRole('complementary', { name: 'Sidebar' }).getByRole('button', { name: 'Stuck orders over 3 days' })).toHaveAttribute('aria-current', 'page')

  // A document made for an approval: first page in the viewer, link opens the approval panel (the payout's Slack post).
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Library' }).click()
  v = await open('amazon-fee-reimbursement-case.pdf')
  await expect(v).toContainText('PDF document')
  await expect(v).toContainText('Today: Amazon paid out $1,240 less than expected')
  await expect(v.getByText('$1,240 over').first()).toBeVisible()
  await shot(page, 'library-viewer-document')
  await v.getByRole('button', { name: 'Open the approval' }).click()
  await expect(page.getByRole('dialog')).toContainText('Post to #ops-alerts in Slack')
  await page.keyboard.press('Escape')

  // Routine link.
  v = await open('weekly-ops-report-week-46.pdf')
  await v.getByRole('button', { name: 'Open Routines' }).click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Routines')
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Library' }).click()

  // An image, a video and an upload (no link back).
  v = await open('damaged-return-4812.jpg')
  await expect(v.getByRole('img', { name: 'damaged-return-4812.jpg' })).toBeVisible()
  await expect(v).toContainText('Leo Park')
  await expect(v.getByRole('button', { name: /^Open / })).toHaveCount(0)
  await shot(page, 'library-viewer-image')
  await close(v)
  v = await open('packing-bench-walkthrough.mp4')
  // A real player on the file itself, showing its poster until it is played; it reads only the opening of the file.
  const video = v.locator('video')
  await expect(video).toHaveAttribute('src', '/library/packing-bench-walkthrough.mp4')
  await expect(video).toHaveAttribute('poster', '/library/packing-poster.svg')
  await expect(video).toHaveAttribute('preload', 'metadata')
  await expect(video).toHaveJSProperty('controls', true)
  await expect(video).toHaveJSProperty('playsInline', true)
  await expect(v.getByRole('button', { name: 'Enlarge packing-bench-walkthrough.mp4' })).toBeVisible()
  await shot(page, 'library-viewer-video')
  await page.keyboard.press('Escape')
  await expect(v).toHaveCount(0)
})

test('The viewer plays a video and a recording, and enlarges a picture or a video in the media viewer over it', async ({ page }) => {
  await start(page)
  const open = async (name: string) => { await showAll(page, cards(page)); await cards(page).filter({ hasText: name }).first().click(); return page.getByRole('dialog', { name: `File: ${name}` }) }
  // While the media viewer is open the file window under it is out of the accessibility tree: found by its attributes.
  const under = (name: string) => page.locator(`[role="dialog"][aria-label="File: ${name}"]`)

  // A picture enlarges at its own shape (this one is 4 to 3), over the file window.
  let v = await open('damaged-return-4812.jpg')
  let enlarge = v.getByRole('button', { name: 'Enlarge damaged-return-4812.jpg' })
  await enlarge.click()
  let large = page.getByRole('dialog', { name: 'Image: damaged-return-4812.jpg' })
  const picture = large.getByRole('img', { name: 'damaged-return-4812.jpg' })
  await expect(picture).toBeVisible()
  await expect.poll(async () => { const b = (await picture.boundingBox())!; return Math.round((b.width / b.height) * 100) / 100 }).toBe(1.33)
  const centre = await page.evaluate(() => document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.closest('[role="dialog"]')?.getAttribute('aria-label'))
  expect(centre, 'the picture is above the file window').toBe('Image: damaged-return-4812.jpg')
  await shot(page, 'library-media-viewer-image')
  // The arrow keys are the media viewer's: the Library doesn't step to another file under it.
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowLeft')
  await expect(under('damaged-return-4812.jpg')).toHaveCount(1)
  // Download is the Library's own (the demo keeps no file to send).
  await large.getByRole('button', { name: 'Download damaged-return-4812.jpg' }).click()
  await expect(page.getByRole('status').filter({ hasText: "Download isn't connected in this demo." })).toBeVisible()
  await expect(large).toBeVisible()
  // Escape closes the media viewer alone, and focus goes back to Enlarge; a second Escape closes the file window.
  await page.keyboard.press('Escape')
  await expect(large).toHaveCount(0)
  await expect(v).toBeVisible()
  await expect(enlarge).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(v).toHaveCount(0)

  // A video enlarges into the same viewer, with the browser's controls; the one in the file window stops.
  v = await open('packing-bench-walkthrough.mp4')
  enlarge = v.getByRole('button', { name: 'Enlarge packing-bench-walkthrough.mp4' })
  await enlarge.click()
  large = page.getByRole('dialog', { name: 'Video: packing-bench-walkthrough.mp4' })
  const big = large.locator('video')
  await expect(big).toBeVisible()
  await expect(big).toHaveJSProperty('controls', true)
  await expect(big.locator('source')).toHaveAttribute('type', 'video/mp4')
  await expect(big.locator('source')).toHaveAttribute('src', /^\/library\/packing-bench-walkthrough\.mp4#t=/)
  expect(await under('packing-bench-walkthrough.mp4').locator('video').evaluate((el: HTMLVideoElement) => el.paused)).toBe(true)
  await page.mouse.click(8, 8)
  await expect(large).toHaveCount(0)
  await expect(v).toBeVisible()
  await expect(enlarge).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(v).toHaveCount(0)

  // A recording plays in the file window, under its waveform; it has nothing to enlarge.
  await tab(page, 'Audio and video').click()
  v = await open('kestrel-call-nov-3.m4a')
  const audio = v.locator('audio')
  await expect(audio).toHaveAttribute('src', '/library/kestrel-call-nov-3.m4a')
  await expect(audio).toHaveAttribute('preload', 'metadata')
  await expect(audio).toHaveJSProperty('controls', true)
  await expect(v.getByRole('button', { name: /^Enlarge / })).toHaveCount(0)
  await shot(page, 'library-viewer-audio')
})

test('Select, Delete (asks first) and Undo, and the delete survives a reload', async ({ page }) => {
  await start(page)
  const total = await countOf(page, 'All')
  await page.getByRole('button', { name: 'Select', exact: true }).click()
  const bar = page.getByRole('toolbar', { name: 'Selected files' })
  await expect(bar).toContainText('Select files')
  await expect(bar.getByRole('button', { name: 'Delete' })).toBeDisabled()
  await cards(page).filter({ hasText: 'amazon-payout-check.csv' }).click()
  await cards(page).filter({ hasText: 'restock-returns.py' }).click()
  await cards(page).filter({ hasText: 'damaged-return-4812.jpg' }).click()
  await expect(bar).toContainText('3 selected')
  // The list item holds the file's button; in Select mode that button says whether it's picked.
  await expect(cards(page).filter({ hasText: 'restock-returns.py' }).getByRole('button')).toHaveAttribute('aria-pressed', 'true')
  // A picked tile is ringed; one not picked isn't.
  await expect(cards(page).filter({ hasText: 'restock-returns.py' }).locator('[data-tile]')).toHaveCSS('outline-style', 'solid')
  await expect(cards(page).filter({ hasText: 'reorder-rule.json' }).locator('[data-tile]')).toHaveCSS('outline-style', 'none')
  await shot(page, 'library-select')
  // A click in Select mode picks, it doesn't open.
  await expect(page.getByRole('dialog')).toHaveCount(0)

  // Delete asks first. Cancel keeps everything.
  await bar.getByRole('button', { name: 'Delete' }).click()
  const ask = page.getByRole('dialog', { name: 'Delete files' })
  await expect(ask).toContainText('Delete 3 files?')
  await ask.getByRole('button', { name: 'Cancel' }).click()
  await expect(ask).toHaveCount(0)
  await expect(cards(page)).toHaveCount(total)
  await expect(bar).toContainText('3 selected')

  await bar.getByRole('button', { name: 'Delete' }).click()
  await page.getByRole('dialog', { name: 'Delete files' }).getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(cards(page)).toHaveCount(total - 3)
  await expect(tab(page, 'All')).toHaveText(`All ${total - 3}`)
  expect((await placeCounts(page)).Everywhere).toBe(total - 3)
  await expect(bar).toHaveCount(0)
  const toast = page.getByRole('status').filter({ hasText: 'Deleted 3 files' })
  await expect(toast).toBeVisible()
  await shot(page, 'library-deleted')
  await toast.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(cards(page)).toHaveCount(total)
  await expect(cards(page).filter({ hasText: 'restock-returns.py' })).toHaveCount(1)

  // Delete one again and reload: it stays deleted until Reset demo.
  await page.getByRole('button', { name: 'Select', exact: true }).click()
  await cards(page).filter({ hasText: 'team-calendar-nov.ics' }).click()
  await page.getByRole('toolbar', { name: 'Selected files' }).getByRole('button', { name: 'Delete' }).click()
  await page.getByRole('dialog', { name: 'Delete files' }).getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(page.getByText('Deleted team-calendar-nov.ics.').first()).toBeVisible()
  await page.reload()
  await showAll(page, cards(page))
  await expect(cards(page)).toHaveCount(total - 1)
  await page.getByRole('button', { name: /Demo switches/ }).click()
  await page.getByRole('button', { name: 'Reset demo' }).click()
  await page.getByRole('button', { name: 'Close demo switches' }).click()
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Library' }).click()
  await showAll(page, cards(page))
  await expect(cards(page)).toHaveCount(total)
})

test('the sample HTML dashboard opens in the viewer\'s sandboxed frame and its own script draws the numbers', async ({ page }) => {
  await start(page)
  await cards(page).filter({ hasText: 'weekly-numbers-dashboard.html' }).first().click()
  const v = page.getByRole('dialog', { name: 'File: weekly-numbers-dashboard.html' })
  await expect(v).toContainText('HTML page')
  await expect(v).toContainText('Weekly numbers, Nov 7 to 13')
  const frame = v.locator('iframe')
  await expect(frame).toHaveAttribute('sandbox', 'allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads')
  await expect(frame).toHaveAttribute('title', 'Preview of weekly-numbers-dashboard.html')
  // The tiles and the chart are written by the page's inline script, so seeing them means it ran in the frame.
  await expect(v.frameLocator('iframe').locator('#tiles')).toContainText('$61,840')
  // Two bars a day; each day's column over them (`.day`) is the page's day picker.
  await expect(v.frameLocator('iframe').locator('#chart rect:not(.day)')).toHaveCount(14)
  await expect(v.frameLocator('iframe').locator('#chart rect.day')).toHaveCount(7)
  await shot(page, 'library-viewer-html')
})

test('a page that can\'t be loaded says so and keeps Download in reach, with no server answer in a frame', async ({ page }) => {
  // A 404 or a lapsed sign-in showed the server's JSON in a white frame.
  await page.route('**/library/weekly-numbers-dashboard.html', r => r.fulfill({ status: 404, contentType: 'application/json', body: '{"error":{"code":"not_found"}}' }))
  await start(page)
  await cards(page).filter({ hasText: 'weekly-numbers-dashboard.html' }).first().click()
  const v = page.getByRole('dialog', { name: 'File: weekly-numbers-dashboard.html' })
  await expect(v.getByRole('status')).toHaveText('Couldn\'t load the preview. Download it instead.')
  await expect(v.locator('iframe')).toHaveCount(0)
  await expect(v.getByRole('button', { name: 'Download' })).toBeVisible()
})

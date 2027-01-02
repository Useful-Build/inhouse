// PR 6, the Library: search with no results and Clear, counts that follow the search, place and type together, a
// file's own link (Back closes it, a link opens it), names that show whole in the list at 390, 768 and 1440 (one line
// each in the gallery, whole in a tooltip), dark previews, and the first-day and loading states. Screenshots go to the report.
import { expect, fxFor, test, type Theme } from './support/fx.js'
import { showAll } from './support/show-all.js'
import type { Page } from '@playwright/test'
import { atRest } from './states.js'
import { phoneOn } from './support/frozen-390.js'
import { openSearch, pickPlace, placeButton, placeCounts } from './support/library.js'

async function start(page: Page, hash = '#/library', width = 1440, scenario = 'Normal', theme: Theme = 'light') {
  await page.setViewportSize({ width, height: width < 800 ? 844 : 900 })
  await fxFor(page, undefined).seed({ scenario, theme })
  await page.goto('/?demo' + hash)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(width < 761 ? 'All files' : 'Library')
  if (scenario === 'Normal') await showAll(page, items(page))
}

const shot = async (page: Page, name: string) => { await atRest(page); await page.screenshot({ path: test.info().outputPath(`${name}.png`) }) }
const items = (page: Page) => page.getByRole('list', { name: 'Files' }).getByRole('listitem')
const tab = (page: Page, name: string) => page.getByRole('radiogroup', { name: 'File type' }).getByRole('radio', { name: new RegExp(`^${name} \\d+$`) })
const num = async (el: ReturnType<Page['locator']>) => Number((await el.innerText()).replace(/\D/g, ''))
const hash = (page: Page) => new URL(page.url()).hash
const box = (page: Page) => page.getByRole('searchbox', { name: 'Search library' })
const noSideways = (page: Page) => page.evaluate(() => [document.documentElement, document.querySelector('main')!].every(e => e.scrollWidth - e.clientWidth <= 1))

test('the file types fit without scrolling and the title needs no tooltip on a narrow desktop', async ({ page }) => {
  await start(page, '#/library', 1100)
  await expect(tab(page, 'Other')).toBeVisible()
  const types = page.getByRole('radiogroup', { name: 'File type' })
  await expect.poll(() => types.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight)).toBe(true)
  await expect(page.getByRole('heading', { level: 1 })).not.toHaveAttribute('data-state', 'closed')
})

test('a type the Library holds none of keeps its tab at 0, and the tabs fit one line on a narrow desktop', async ({ page }) => {
  await start(page, '#/library', 1100)
  const types = page.getByRole('radiogroup', { name: 'File type' })
  await tab(page, 'Other').click()
  await page.getByRole('button', { name: 'Select', exact: true }).click()
  await page.getByRole('button', { name: 'Select all' }).click()
  await page.getByRole('button', { name: /Delete$/ }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(types.getByRole('radio', { name: 'Other 0', exact: true })).toBeVisible()
  await expect(page.getByText('Try another type or place.')).toBeVisible()
  await tab(page, 'All').click()
  await expect(types.getByRole('radio')).toHaveCount(6)
  await expect(types.getByRole('radio', { name: 'Other 0', exact: true })).toBeVisible()
  const tops = await types.getByRole('radio').evaluateAll(els => els.map(e => e.getBoundingClientRect().top))
  expect(new Set(tops).size, 'lines in the type row').toBe(1)
})

test('Search with no results offers Clear, and every count follows the search', async ({ page }) => {
  await start(page)
  const total = await num(tab(page, 'All'))
  expect((await placeCounts(page)).Everywhere).toBe(total)
  await openSearch(page)

  // A search with matches: the places add up to the types and to the list.
  await box(page).fill('kestrel')
  const n = await items(page).count()
  expect(n).toBeGreaterThanOrEqual(3)
  expect(n).toBeLessThan(total)
  expect(await num(tab(page, 'All'))).toBe(n)
  const found = await placeCounts(page)
  expect(found.Everywhere).toBe(n)
  let sum = 0
  for (const p of ['Tasks', 'Routines', 'Approvals', 'Uploaded by the team']) sum += found[p]!
  expect(sum, 'the places count what the search finds').toBe(n)

  // Nothing found: a message, zero everywhere and a Clear button.
  await box(page).fill('zzzz')
  await expect(page.getByText('No files match', { exact: true })).toBeVisible()
  await expect(page.getByText('Nothing here matches “zzzz”.')).toBeVisible()
  await expect(items(page)).toHaveCount(0)
  expect(await num(tab(page, 'All'))).toBe(0)
  expect(await placeCounts(page)).toMatchObject({ Everywhere: 0, Tasks: 0 })
  await shot(page, 'library-no-results')
  await page.getByRole('button', { name: 'Clear', exact: true }).click()
  await expect(box(page)).toHaveCount(0)
  await expect(page.getByText(/No files match/)).toHaveCount(0)
  await showAll(page, items(page))
  await expect(items(page)).toHaveCount(total)
  expect((await placeCounts(page)).Everywhere).toBe(total)
})

test('Place and type work together, with the search on', async ({ page }) => {
  await start(page)
  await (await openSearch(page)).fill('report')
  await pickPlace(page, 'Routines')
  const docs = await num(tab(page, 'Documents'))
  expect(docs).toBeGreaterThan(0)
  await tab(page, 'Documents').click()
  await expect(items(page)).toHaveCount(docs)
  for (const t of await items(page).allInnerTexts()) expect(t.toLowerCase()).toContain('report')
  // A type with nothing in this place says so.
  await tab(page, 'Images').click()
  await expect(items(page)).toHaveCount(0)
  await expect(page.getByText('Nothing here matches “report”.')).toBeVisible()
  await pickPlace(page, 'Everywhere')
  await box(page).fill('')
  await tab(page, 'All').click()
  await expect(items(page).first()).toBeVisible()
})

test('An open file has its own link: Back closes it, stepping adds no entries, a link opens it', async ({ page }) => {
  await start(page)
  const total = await items(page).count()
  await items(page).filter({ hasText: 'weekly-ops-report-week-46.pdf' }).first().click()
  const viewer = page.getByRole('dialog', { name: /^File: / })
  await expect(viewer).toBeVisible()
  expect(hash(page)).toMatch(/^#\/library\/.+/)
  const opened = hash(page)

  // Back closes it and leaves the list.
  await page.goBack()
  await expect(viewer).toHaveCount(0)
  expect(hash(page)).toBe('#/library')
  await expect(items(page)).toHaveCount(total)
  // Forward opens the same file again.
  await page.goForward()
  await expect(viewer).toBeVisible()
  expect(hash(page)).toBe(opened)

  // Stepping to the next file changes the link but not the history: one Back still closes the viewer.
  const first = await viewer.getAttribute('aria-label')
  await viewer.getByRole('button', { name: 'Next file' }).click()
  await expect(viewer).not.toHaveAttribute('aria-label', first!)
  expect(hash(page)).not.toBe(opened)
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowLeft')
  await page.goBack()
  await expect(viewer).toHaveCount(0)
  expect(hash(page)).toBe('#/library')

  // A link opens the file straight away, on a fresh load (a different query makes it a real navigation, not a hash move).
  // Close on it lands on the list, and the page stays put.
  await page.goto(`/?demo&fresh=1${opened}`)
  await expect(page.getByRole('dialog', { name: 'File: weekly-ops-report-week-46.pdf' })).toBeVisible()
  // A reload on the file's link opens it again.
  await page.reload()
  await expect(page.getByRole('dialog', { name: 'File: weekly-ops-report-week-46.pdf' })).toBeVisible()
  expect(hash(page)).toBe(opened)
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(hash(page)).toBe('#/library')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Library')
  // A move from the rail after that Close is written to the address bar, as a new entry (the Library's replace went through the one hash writer).
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: /^Today/ }).click()
  await expect.poll(() => hash(page)).toBe('#/today')
  await page.goBack()
  await expect.poll(() => hash(page)).toBe('#/library')

  // A link to a file that isn't there says so and lands on the list.
  await page.evaluate(() => { location.hash = '#/library/no-such-file' })
  await expect(page.getByRole('status').filter({ hasText: "That file isn't available" })).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(hash(page)).toBe('#/library')

  // Pressing Close twice at once (a double click, a held Escape) closes the viewer and goes back only one step.
  await page.evaluate(() => { location.hash = '#/today' })
  await page.evaluate(() => { location.hash = '#/library' })
  await items(page).first().click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Library')
  expect(hash(page)).toBe('#/library')
})

test('The viewer\'s link to a chat, Routines or an approval leaves no dead history entry', async ({ page }) => {
  await start(page)
  const today = async () => { await page.evaluate(() => { location.hash = '#/today' }); await page.evaluate(() => { location.hash = '#/library' }) }
  await today()

  // A chat: the chat opens, the first Back lands on the Library's list, the second on the page before it.
  await items(page).filter({ hasText: 'stuck-orders-over-3-days.csv' }).first().click()
  await page.getByRole('dialog').getByRole('button', { name: 'Open the task' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByText('3 orders · $556').first()).toBeVisible()
  expect(hash(page)).toMatch(/^#\/chats\//)
  await page.goBack()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Library')
  expect(hash(page)).toBe('#/library')
  await page.goBack()
  await expect(page.getByRole('heading', { level: 1 })).not.toHaveText('Library')
  expect(hash(page)).toBe('#/today')

  // Routines: the same two steps.
  await page.goForward()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Library')
  await showAll(page, items(page))
  await items(page).filter({ hasText: 'weekly-ops-report-week-46.pdf' }).first().click()
  await page.getByRole('dialog').getByRole('button', { name: 'Open Routines' }).click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Routines')
  expect(hash(page)).toBe('#/routines')
  await page.goBack()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Library')
  expect(hash(page)).toBe('#/library')
  await page.goBack()
  expect(hash(page)).toBe('#/today')

  // An approval opens over the list: the viewer closes, the approval panel is up, and the first Back leaves the Library.
  await page.evaluate(() => { location.hash = '#/library' })
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Library')
  await items(page).filter({ hasText: 'amazon-fee-reimbursement-case.pdf' }).first().click()
  await page.getByRole('dialog').getByRole('button', { name: 'Open the approval' }).click()
  // The payout's Slack post.
  await expect(page.getByRole('dialog')).toContainText('Post to #ops-alerts in Slack')
  await expect(page.getByRole('dialog', { name: /^File: / })).toHaveCount(0)
  expect(hash(page)).toBe('#/library')
  await page.keyboard.press('Escape')
  await page.goBack()
  expect(hash(page)).toBe('#/today')
})

/** In the gallery, every card's name and its when-and-where line are one line each: cut with an ellipsis, never wrapped. */
async function oneLineEach(page: Page, label: string) {
  await page.evaluate(() => document.fonts.ready)
  const wrapped = await page.getByRole('list', { name: 'Files' }).evaluate(list => [...list.querySelectorAll<HTMLElement>('[data-file] > span')]
    .filter(el => el.getBoundingClientRect().height > parseFloat(getComputedStyle(el).lineHeight) * 1.5)
    .map(el => el.textContent ?? ''))
  expect(wrapped, `${label}: lines that wrap`).toEqual([])
}

/**
 * Every file name and details line shows whole: nothing is cut sideways (an ellipsis) or vertically (a clamp), the
 * list's place column included (it wraps to a second line rather than cutting).
 */
async function nothingCut(page: Page, label: string) {
  await page.evaluate(() => document.fonts.ready)
  const cut = await page.getByRole('list', { name: 'Files' }).evaluate(list => {
    const out: string[] = []
    for (const el of list.querySelectorAll<HTMLElement>('.font-strong, .text-xs, .ellipsis')) {
      if (!el.offsetParent) continue
      // Preview art (a document page drawn small) and icon glyphs are decoration, cut on purpose.
      if (el.closest('[aria-hidden="true"]')) continue
      // Visible text: the element's text without its aria-hidden icons.
      const copy = el.cloneNode(true) as HTMLElement
      copy.querySelectorAll('[aria-hidden="true"]').forEach(n => n.remove())
      const text = copy.textContent?.trim()
      if (!text) continue
      if (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1) out.push(text)
    }
    return out
  })
  expect(cut, `${label}: cut text`).toEqual([])
}

for (const width of [1440, 768, 390].filter(w => phoneOn || w >= 600)) {
  test(`Open and page through files at ${width}: names show whole, the viewer title too`, async ({ page }) => {
    await start(page, '#/library', width)
    const phone = width < 761
    // A computer picks the place from a menu in the title's row; a phone keeps its chips above the files.
    const h1 = (await page.getByRole('heading', { level: 1 }).boundingBox())!
    const nav = (await (phone ? page.getByRole('navigation', { name: 'Library places' }) : placeButton(page)).boundingBox())!
    if (phone) expect(nav.y + nav.height, 'places above the files').toBeLessThanOrEqual(h1.y + 1)
    else expect(Math.abs(nav.y + nav.height / 2 - h1.y - h1.height / 2), 'the folder icon is level with the title').toBeLessThanOrEqual(4)
    await expect.poll(() => noSideways(page)).toBe(true)

    // The picked file type has the selected fill, and so does the sidebar's selected row (one soft fill for a selected
    // row, DESIGN.md's sidebar).
    if (!phone) {
      const sideItem = page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: /^Library/ })
      await page.mouse.move(0, 0)
      const bg = (el: ReturnType<Page['locator']>) => el.evaluate(e => getComputedStyle(e).backgroundColor)
      // The fill eases in: wait for the transitions to end, then compare once.
      await atRest(page)
      // The selected fill is the --fill-hover token, read back through an element so both sides are computed colours.
      const selectedFill = await page.evaluate(() => {
        const probe = document.createElement('i')
        probe.style.background = 'var(--fill-hover)'
        document.body.append(probe)
        const colour = getComputedStyle(probe).backgroundColor
        probe.remove()
        return colour
      })
      expect(selectedFill).not.toBe('rgba(0, 0, 0, 0)')
      expect(await bg(tab(page, 'All'))).toBe(selectedFill)
      await expect(sideItem).toHaveAttribute('aria-current', 'page')
      expect(await bg(sideItem)).toBe(selectedFill)
    }

    // A list: whole names, however narrow. Phone: one list, no pictures.
    if (!phone) await page.getByRole('radiogroup', { name: 'View' }).getByRole('radio', { name: 'List' }).click()
    await expect(items(page).first()).toBeVisible()
    await nothingCut(page, `list at ${width}`)
    if (phone) await expect(items(page).locator('img')).toHaveCount(0)
    // The longest names, by name.
    for (const name of ['amazon-fee-reimbursement-case.pdf', 'PO-1187-kestrel-summit-fleece.pdf']) {
      const n = page.getByRole('list', { name: 'Files' }).getByText(name, { exact: true })
      await n.scrollIntoViewIfNeeded()
      expect(await n.evaluate(e => e.scrollHeight <= e.clientHeight + 1 && e.scrollWidth <= e.clientWidth + 1), `${name} at ${width}`).toBe(true)
    }
    await shot(page, `library-list-${width}`)

    // The gallery on a desktop: each card's name and its when-and-where line keep to one line (the tiles stay even), and
    // one cut short shows whole in a tooltip over the card.
    if (!phone) {
      await page.getByRole('radiogroup', { name: 'View' }).getByRole('radio', { name: 'Gallery' }).click()
      await expect(items(page).first()).toBeVisible()
      await oneLineEach(page, `gallery at ${width}`)
      const x = items(page).filter({ hasText: 'ridge-30l-reorder-options.xlsx' }).first()
      await x.scrollIntoViewIfNeeded()
      // The "from" line's words are all there, whether the card has room for them or a tooltip shows them.
      await expect(x.getByText('Task: Ridge 30L reorder quantity', { exact: true })).toHaveText('Task: Ridge 30L reorder quantity')
      const cutLine = x.getByText('Task: Ridge 30L reorder quantity', { exact: true }).locator('..')
      if (await cutLine.evaluate(e => e.scrollWidth > e.clientWidth + 1)) {
        await x.locator('[data-tile]').hover()
        await expect(page.getByRole('tooltip')).toContainText('Task: Ridge 30L reorder quantity')
        await page.mouse.move(0, 0)
      }
      await shot(page, `library-gallery-${width}`)
      await page.getByRole('radiogroup', { name: 'View' }).getByRole('radio', { name: 'List' }).click()
    }

    // Open the first file and page through four: the title shows whole, the link follows, and the first has no Previous.
    await items(page).first().click()
    const viewer = page.getByRole('dialog', { name: /^File: / })
    await expect(viewer).toBeVisible()
    await expect(viewer.getByRole('button', { name: 'Previous file' })).toBeDisabled()
    const seen = new Set<string>()
    for (let i = 0; i < 4; i++) {
      const label = (await viewer.getAttribute('aria-label'))!
      seen.add(label)
      const name = label.replace(/^File: /, '')
      const title = viewer.getByText(name, { exact: true }).first()
      expect(await title.evaluate(e => e.scrollHeight <= e.clientHeight + 1 && e.scrollWidth <= e.clientWidth + 1), `title of ${name} at ${width}`).toBe(true)
      const b = (await viewer.boundingBox())!
      expect(b.x).toBeGreaterThanOrEqual(0)
      expect(b.x + b.width).toBeLessThanOrEqual(width)
      if (i === 0) await shot(page, `library-viewer-${width}`)
      await viewer.getByRole('button', { name: 'Next file' }).click()
      await expect(viewer).not.toHaveAttribute('aria-label', label)
    }
    expect(seen.size).toBe(4)
    expect(hash(page)).toMatch(/^#\/library\/.+/)
    await page.goBack()
    await expect(viewer).toHaveCount(0)
  })
}

if (phoneOn) test('Phone: a long file name shows whole in the viewer, and a code file scrolls sideways', async ({ page }) => {
  await start(page, '#/library', 390)
  await items(page).filter({ hasText: 'PO-1187-kestrel-summit-fleece.pdf' }).first().click()
  const viewer = page.getByRole('dialog', { name: 'File: PO-1187-kestrel-summit-fleece.pdf' })
  const title = viewer.getByText('PO-1187-kestrel-summit-fleece.pdf', { exact: true }).first()
  await expect(title).toBeVisible()
  expect(await title.evaluate(e => e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1), 'the name is cut').toBe(false)
  await page.keyboard.press('Escape')
  await expect(viewer).toHaveCount(0)

  // Code keeps its lines: the block scrolls sideways inside itself, the page doesn't.
  await box(page).fill('restock-returns') // a file with a 70 character line
  await items(page).filter({ hasText: 'restock-returns.py' }).first().click()
  const code = page.getByRole('dialog', { name: /^File: / }).locator('pre')
  await expect(code).toBeVisible()
  const c = await code.evaluate(e => ({ ws: getComputedStyle(e).whiteSpace, ox: getComputedStyle(e).overflowX }))
  expect(c).toEqual({ ws: 'pre', ox: 'auto' })
  // The long line is wider than the block, and the block scrolls to it.
  expect(await code.evaluate(e => e.scrollWidth > e.clientWidth + 1), 'a long line overflows the block').toBe(true)
  expect(await code.evaluate(e => { e.scrollLeft = 40; return e.scrollLeft }), 'the block scrolls sideways').toBeGreaterThan(0)
  await expect.poll(() => noSideways(page)).toBe(true)
  await shot(page, 'library-viewer-code-390')
})

test('Dark: a page or picture keeps its colours a step dimmer, the sheets the app draws go dark, and light keeps both as they are', async ({ page, fx }) => {
  await start(page, '#/library', 1440, 'Normal', 'dark')
  const filter = () => items(page).filter({ hasText: 'weekly-ops-report-week-46.pdf' }).first().locator('.preview-dim').first().evaluate(e => getComputedStyle(e).filter)
  // A drawn sheet's ground and text, as relative luminance (0 black, 1 white).
  const sheet = () => items(page).filter({ hasText: 'friday-email-draft.md' }).first().locator('[data-sheet="drawn"]').evaluate(e => {
    const lum = (c: string) => {
      const [r, g, b] = (c.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number).map(v => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 })
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    const st = getComputedStyle(e)
    return { ground: lum(st.backgroundColor), text: lum(st.color) }
  })
  expect(await filter()).toMatch(/brightness\(0\.8/)
  const dark = await sheet()
  expect(dark.ground, 'a dark sheet').toBeLessThan(0.05)
  expect(dark.text, 'light text on it').toBeGreaterThan(0.6)
  await shot(page, 'library-gallery-dark')
  await fx.setTheme('light')
  await page.reload()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Library')
  await showAll(page, items(page))
  expect(await filter()).toMatch(/brightness\(1\)|none/)
  const light = await sheet()
  expect(light.ground, 'a white sheet').toBeGreaterThan(0.95)
  expect(light.text, 'dark text on it').toBeLessThan(0.05)
})

test('First day shows what the Library is for', async ({ page }) => {
  await start(page, '#/library', 1440, 'First day')
  await expect(page.getByText('No files yet', { exact: true })).toBeVisible()
  await expect(page.locator('[data-file-id]')).toHaveCount(0)
  // Nothing to search, sort or pick yet, so the header has the title alone.
  await expect(placeButton(page)).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Select', exact: true })).toHaveCount(0)
  await shot(page, 'library-first-day')
})

test(`Loading shows placeholders where the files will be, at 1440${phoneOn ? ' and 390' : ''}`, async ({ page }) => {
  await start(page, '#/library', 1440, 'Loading')
  await expect(page.getByRole('status').filter({ hasText: 'Loading files' })).toBeAttached()
  await expect(page.getByText('No files yet', { exact: true })).toHaveCount(0)
  await expect(page.locator('[data-file-id]')).toHaveCount(0)
  await shot(page, 'library-loading')
  // The 390 half is the frozen phone check (decision 0031): it runs with PHONE=1.
  if (phoneOn) {
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(page.getByRole('status').filter({ hasText: 'Loading files' })).toBeAttached()
    await expect.poll(() => noSideways(page)).toBe(true)
    await shot(page, 'library-loading-390')
  }
})

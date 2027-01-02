// Visual regression: every state in states.ts, light and dark, compared with the committed baselines in
// visual.spec.ts-snapshots/. The visual-desktop (1440x900) and visual-phone (390x844) projects run it.
// Update the baselines on purpose with npm run test:visual:update; the image diff then shows in the PR.
import { expect, test } from './csp.js'
import type { Locator, Page } from '@playwright/test'
import { approvalsCounted, atRest, chartsAnswered, fontsReady, openState, pointerAway, STATES, THEMES } from './states.js'
import { mockClient } from './support/clients/mock.js'
import { openSearch, pickPlace, placeButton, placeItem } from './support/library.js'

const TODAY_BUSY = STATES.find(s => s.name === 'act-today-busy')
if (!TODAY_BUSY) throw new Error('The Today busy visual state is missing.')
const CHARTS = STATES.find(s => s.name === 'act-chat-charts')
if (!CHARTS) throw new Error('The chat charts visual state is missing.')
const TODAY = STATES.find(s => s.name === 'act-today')
if (!TODAY) throw new Error('The Today visual state is missing.')
const APPROVALS = STATES.find(s => s.name === 'act-approvals')
if (!APPROVALS) throw new Error('The Approvals visual state is missing.')
const NOTIFICATIONS = STATES.find(s => s.name === 'pop-notifications')
if (!NOTIFICATIONS) throw new Error('The notifications visual state is missing.')

// The app scrolls inside main (and, on desktop, inside the Settings page and the Library file list), not the
// document, so a full-page shot alone stops at the fold. For page states, grow the viewport's height until those
// areas show everything. Widths, and so the layout breakpoints, stay as they are. Each measure waits until the hidden
// height holds for 3 frames in a row: a chat's Message Scroller resizes its spacer a frame or two after the viewport
// grows, and measuring before that grew the same chat to different heights from run to run.
/** A seeded new task in the theme, ready to type in; answers its field. */
async function newChat(page: Page, theme: (typeof THEMES)[number]) {
  await page.emulateMedia({ colorScheme: theme })
  const client = mockClient(page)
  await client.seed({ scenario: 'Normal', theme, once: false })
  await client.open('#/chats/new')
  const field = page.getByRole('textbox', { name: 'Message Inhouse' })
  await expect(field).toBeVisible()
  await approvalsCounted(page, 'Normal')
  await fontsReady(page)
  return field
}

/** Steps the paused page clock by `stepMs` until `ready`. */
async function runUntil(page: Page, ready: () => Promise<boolean>, stepMs: number, message: string, timeout: number) {
  await expect.poll(async () => {
    if (await ready()) return true
    await page.clock.runFor(stepMs)
    return ready()
  }, { intervals: [25], timeout, message }).toBe(true)
}

async function growToContent(page: Page) {
  const { width } = page.viewportSize()!
  // A chat's Message Scroller holds room under its newest question while the view is pinned to it, and sizes that room
  // to the viewport: grown, the room grew too, so a chat came out at one of two heights by when the resize landed (and
  // the scroller sets it again on each resize). The shot is the thread's own height: the room takes no space. A
  // constructed style sheet, which the page's CSP allows (an inline style tag it would refuse).
  await page.evaluate(() => {
    const sheet = new CSSStyleSheet()
    sheet.replaceSync('[data-message-scroller-spacer] { display: none !important }')
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]
  })
  // A chat's cards each read their action or question as the chat opens ("Loading the action."), and a settled one then
  // folds into its turn's steps row: measured before that, the chat kept the loading line's height as empty space.
  await page.waitForFunction(() => !document.querySelector('[role=log] :is([data-action-card="loading"], [data-question="loading"])'))
  // A tool's page has two placeholder rows until its connection is read, then more rows: measured before that, the shot
  // was cut off at the bottom.
  await page.waitForFunction(() => !document.querySelector('[data-conn-loading]'))
  let last = Infinity
  for (let i = 0; i < 4; i++) {
    const extra = await page.evaluate(() => new Promise<number>((resolve, reject) => {
      const measure = () => Math.max(0, ...[...document.querySelectorAll('main, main *')]
        .filter(e => /auto|scroll/.test(getComputedStyle(e).overflowY) && e.clientHeight >= 200)
        .map(e => e.scrollHeight - e.clientHeight))
      let prev = measure()
      let same = 0
      let frames = 0
      const tick = () => {
        const now = measure()
        same = now === prev ? same + 1 : 0
        prev = now
        if (same >= 3) return resolve(now)
        if (++frames > 120) return reject(new Error(`The hidden height never settled (last ${now}px)`))
        requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    }))
    if (extra <= 1 || extra >= last) break
    last = extra
    await page.setViewportSize({ width, height: page.viewportSize()!.height + extra })
  }
}

for (const theme of THEMES) {
  for (const s of STATES) {
    test(`${theme} · ${s.name}`, async ({ page }) => {
      await openState(page, s, theme)
      if (!s.act || s.whole) await growToContent(page)
      await expect(page).toHaveScreenshot(`${theme}-${s.name}.png`, { fullPage: true })
    })
  }
}

// The Library's header at work and its other places, as the approved pictures draw them: the folder menu open, a search with
// the sort menu open, the deleted files, and the gallery at 1100 wide. Desktop only (decision 0031).
const LIBRARY = STATES.find(s => s.name === 'act-library')!
for (const theme of THEMES) {
  test(`${theme} · library-header`, async ({ page }, info) => {
    test.skip(info.project.name === 'visual-phone', 'The phone is frozen (decision 0031).')
    await openState(page, LIBRARY, theme)
    await placeButton(page).click()
    await expect(placeItem(page, 'Recently deleted')).toHaveAccessibleName(/0$/)
    await pointerAway(page)
    await atRest(page)
    await expect(page).toHaveScreenshot(`${theme}-library-folder-menu.png`)
    await page.keyboard.press('Escape')

    await (await openSearch(page)).fill('refund')
    await page.getByRole('button', { name: 'Sort: Newest', exact: true }).click()
    await expect(page.getByRole('menuitemradio', { name: 'Newest', exact: true })).toBeVisible()
    await pointerAway(page)
    await atRest(page)
    await expect(page).toHaveScreenshot(`${theme}-library-search.png`)
  })

  test(`${theme} · library-deleted`, async ({ page }, info) => {
    test.skip(info.project.name === 'visual-phone', 'The phone is frozen (decision 0031).')
    await openState(page, LIBRARY, theme)
    await page.getByRole('button', { name: 'Select', exact: true }).click()
    const files = page.getByRole('list', { name: 'Files' }).getByRole('listitem')
    for (const name of ['refunds-by-product.png', 'shopify-orders-last-7-days.csv', 'friday-email-draft.md']) await files.filter({ hasText: name }).click()
    await page.getByRole('toolbar', { name: 'Selected files' }).getByRole('button', { name: 'Delete' }).click()
    await page.getByRole('dialog', { name: 'Delete files' }).getByRole('button', { name: 'Delete', exact: true }).click()
    await expect(files).toHaveCount(15)
    await pickPlace(page, 'Recently deleted')
    await expect(files).toHaveCount(3)
    // The pointer leaves first: a toast under it never goes.
    await pointerAway(page)
    await expect(page.locator('[data-toast]')).toHaveCount(0, { timeout: 30_000 })
    await atRest(page)
    await expect(page).toHaveScreenshot(`${theme}-library-deleted.png`)
  })

  test(`${theme} · library-1100`, async ({ page }, info) => {
    test.skip(info.project.name === 'visual-phone', 'The phone is frozen (decision 0031).')
    await page.setViewportSize({ width: 1100, height: 900 })
    await openState(page, LIBRARY, theme)
    await expect(page).toHaveScreenshot(`${theme}-library-1100.png`)
  })
}

// The page shots let 100 pixels change, which is more than a badge's digit or a small icon, and their per-pixel threshold
// doesn't see a hairline. These shots are small enough to allow no changed pixel. Desktop only (decision 0031).
for (const theme of THEMES) {
  test(`${theme} · sidebar-marks`, async ({ page }, info) => {
    test.skip(info.project.name === 'visual-phone', 'The phone is frozen (decision 0031).')
    await openState(page, TODAY, theme)
    const side = page.locator('#sidebar')
    const bell = side.getByRole('button', { name: 'Notifications, 5 unread' })
    const approvals = side.locator('nav [data-count-badge]')
    const unread = bell.locator('xpath=..').locator('[data-count-badge]')
    // The drawn number too: two digits can differ by only a few pixels past the threshold.
    await expect.soft(approvals).toHaveText('16')
    await expect.soft(unread).toHaveText('5')
    await expect.soft(approvals).toHaveScreenshot(`${theme}-sidebar-approvals-badge.png`, { maxDiffPixels: 0 })
    await expect.soft(unread).toHaveScreenshot(`${theme}-sidebar-bell-badge.png`, { maxDiffPixels: 0 })
    // The divider shows only while the tasks go on under the account row. Its strip is the line and the padding under it,
    // flat colour both, and the line is so near the ground's colour that the default threshold passes without it.
    const foot = side.locator('[data-side-foot]')
    await expect(foot).toHaveAttribute('data-side-foot', 'under')
    const box = await foot.boundingBox()
    if (!box) throw new Error('The sidebar foot has no box.')
    await expect.soft(page).toHaveScreenshot(`${theme}-sidebar-foot-divider.png`, { clip: { x: box.x, y: box.y, width: box.width, height: 4 }, threshold: 0.01, maxDiffPixels: 0 })
  })

  test(`${theme} · notification-icons`, async ({ page }, info) => {
    test.skip(info.project.name === 'visual-phone', 'The phone is frozen (decision 0031).')
    await openState(page, NOTIFICATIONS, theme)
    // Each row's leading mark: its icon's tile, or the sender's picture.
    const marks = page.locator('[data-notices-scroll] > div > button > :first-child')
    await expect(marks).toHaveCount(11)
    for (const [i, mark] of (await marks.all()).entries()) {
      await expect.soft(mark).toHaveScreenshot(`${theme}-notification-mark-${i + 1}.png`, { maxDiffPixels: 0 })
    }
  })
}

// Today in a narrow window, at a laptop's and on a wide screen: the fitted ring and the full-width header hold at every size.
// Desktop only (decision 0031); the phone projects leave these to visual-desktop.
for (const theme of THEMES) {
  for (const viewport of [{ width: 1100, height: 900 }, { width: 1280, height: 800 }, { width: 1920, height: 1080 }]) {
    test(`${theme} · act-today-busy at ${viewport.width}x${viewport.height}`, async ({ page }, info) => {
      test.skip(info.project.name === 'visual-phone', 'Today on a computer is desktop only (decision 0031).')
      await page.setViewportSize(viewport)
      await openState(page, TODAY_BUSY, theme)
      await expect(page).toHaveScreenshot(`${theme}-act-today-busy-${viewport.width}x${viewport.height}.png`, { fullPage: true })
    })
  }
}

// Approvals in a narrow window: one column, every card still one height. Desktop only (decision 0031).
for (const theme of THEMES) {
  test(`${theme} · act-approvals at 1100`, async ({ page }, info) => {
    test.skip(info.project.name === 'visual-phone', 'The narrow window is a computer’s (decision 0031).')
    await page.setViewportSize({ width: 1100, height: 900 })
    await openState(page, APPROVALS, theme)
    await growToContent(page)
    await expect(page).toHaveScreenshot(`${theme}-act-approvals-1100.png`, { fullPage: true })
  })
}

// Every chart card at once, each in its Chart view: act-chat-charts shows only the top of the chat at the window's
// height, so here the chat grows to its whole height and the stacked bars, sideways bars, donut, funnel and failed card
// all show. Desktop only (decision 0031).
for (const theme of THEMES) {
  test(`${theme} · act-chat-charts-all`, async ({ page }, info) => {
    test.skip(info.project.name === 'visual-phone', 'The chart cards are pinned on a computer only (decision 0031).')
    await openState(page, { ...CHARTS, act: chartsAnswered }, theme)
    await growToContent(page)
    await atRest(page)
    await expect(page).toHaveScreenshot(`${theme}-act-chat-charts-all.png`, { fullPage: true })
  })
}

// U-02, chat bubbles option B, on the demo's "run out before Black Friday" answer (three notes, each before its step, then the
// answer at 3.2 s, the end 0.6 s later): live with three note bubbles and the status line, folded into the steps row, and the row opened. The
// live shot is taken on the paused page clock (the demo's timers stop, so the turn holds); the view, not the full page, so
// nothing has to measure while the clock is paused.
for (const theme of THEMES) {
  test(`${theme} · chat-bubbles`, async ({ page }) => {
    await page.clock.install()
    const field = await newChat(page, theme)
    await pointerAway(page)
    await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 1000)
    await field.fill('Which products will run out before Black Friday?')
    // Send, not Enter: on a phone Enter is a new line.
    await page.locator('[data-composer] [data-composer-send]').click()
    const log = page.getByRole('log', { name: 'Conversation' })
    const live = async () => (await log.locator('[data-note]').count()) === 3 && (await page.locator('[data-thinking]').count()) === 1
      && !['Getting started', 'Thinking'].includes(await page.locator('[data-thinking] [data-slot=trace-title]').innerText())
      // The third note's words all shown (they come a few at a time, on the same paused clock).
      && (await log.locator('[data-note]').nth(2).innerText()).includes('how much room it has.')
    await runUntil(page, live, 50, 'three notes, all their words and the third step show', 15_000)
    await expect(page).toHaveScreenshot(`${theme}-chat-bubbles-live.png`)

    await page.clock.resume()
    await expect(log.locator('[data-steps][data-folded] [data-steps-label]')).toHaveText('Worked for 9s')
    await expect(log.locator('[data-note]')).toHaveCount(0)
    await pointerAway(page)
    await atRest(page)
    await expect(page).toHaveScreenshot(`${theme}-chat-bubbles-folded.png`)

    await log.locator('[data-steps] > button').click()
    await expect(log.locator('[data-fold-note]')).toHaveCount(3)
    await pointerAway(page)
    await atRest(page)
    await expect(page).toHaveScreenshot(`${theme}-chat-bubbles-open.png`)
  })
}

// U-02: a table the agent showed between two notes (the demo's "purchase orders running late" answer: a note, the table, a
// note, then the answer). Live and folded, the table keeps the notes' inset instead of sitting at the column's edge.
for (const theme of THEMES) {
  test(`${theme} · chat-bubbles-table`, async ({ page }) => {
    await page.clock.install()
    const field = await newChat(page, theme)
    await pointerAway(page)
    await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 1000)
    await field.fill('Which purchase orders are running late?')
    await page.locator('[data-composer] [data-composer-send]').click()
    const log = page.getByRole('log', { name: 'Conversation' })
    const table = log.getByRole('region', { name: 'Table: Open purchase orders' })
    const live = async () => (await log.locator('[data-note]').count()) === 2 && (await table.count()) === 1
      && (await page.locator('[data-thinking]').count()) === 1 && !['Getting started', 'Thinking'].includes(await page.locator('[data-thinking] [data-slot=trace-title]').innerText())
      && (await log.locator('[data-note]').nth(1).innerText()).includes("Summit Fleece's stock lasts.")
    await runUntil(page, live, 50, 'two notes with the table between them, and the third step', 15_000)
    await expect(page).toHaveScreenshot(`${theme}-chat-bubbles-table-live.png`)

    await page.clock.resume()
    await expect(log.locator('[data-steps][data-folded] [data-steps-label]')).toHaveText('Worked for 9s')
    await expect(log.locator('[data-note]')).toHaveCount(0)
    await expect(table).toBeVisible()
    await pointerAway(page)
    await atRest(page)
    await expect(page).toHaveScreenshot(`${theme}-chat-bubbles-table-folded.png`)
  })
}

// The chat's side panel: the demo's dashboard answer opens its page beside the chat by itself; then its sheet, opened
// from its chip, as the app's table. The page's own drawing is content art (its white paper in both themes).
for (const theme of THEMES) {
  test(`${theme} · chat-side-panel`, async ({ page }, info) => {
    test.skip(info.project.name === 'visual-phone', 'The side panel is desktop only (decision 0031).')
    const field = await newChat(page, theme)
    await field.fill("Make a dashboard of this week's numbers")
    await page.locator('[data-composer] [data-composer-send]').click()
    const log = page.getByRole('log', { name: 'Conversation' })
    const panel = page.getByRole('region', { name: 'File: weekly-numbers-dashboard.html' })
    await expect(panel.locator('iframe')).toBeVisible()
    await expect(panel.frameLocator('iframe').getByRole('heading', { name: 'Weekly numbers' })).toBeVisible()
    const picture = log.locator('[data-output-image]')
    await expect.poll(() => picture.evaluate(img => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
    await expect(log.getByRole('button', { name: 'Open weekly-numbers.csv' })).toBeVisible()
    await pointerAway(page)
    await atRest(page)
    await expect(page).toHaveScreenshot(`${theme}-chat-side-panel-page.png`)

    await log.getByRole('button', { name: 'Open weekly-numbers.csv' }).click()
    await expect(page.getByRole('region', { name: 'File: weekly-numbers.csv' }).getByRole('row')).toHaveCount(8)
    await pointerAway(page)
    await atRest(page)
    await expect(page).toHaveScreenshot(`${theme}-chat-side-panel-sheet.png`)
  })
}

// The pictures an answer makes, on the paused page clock so the turn holds: the window light over every place, then two of four in
// while the others wait; then the answer whole, with the one that failed, a picture in the viewer, and ten folded.
// With less motion asked for, so the light is the still one, the same in every run. Desktop only (decision 0031).
for (const theme of THEMES) {
  test(`${theme} · chat-images`, async ({ page }, info) => {
    test.skip(info.project.name === 'visual-phone', 'The phone is frozen (decision 0031).')
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.clock.install()
    const field = await newChat(page, theme)
    await pointerAway(page)
    await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 1000)
    const log = page.getByRole('log', { name: 'Conversation' })
    const tiles = log.locator('[data-picture]')
    const states = () => tiles.evaluateAll(l => l.map(t => (t as HTMLElement).dataset.picture).join())
    try {
      await field.fill('Make four Riviera prints')
      await page.locator('[data-composer] [data-composer-send]').click()
      await runUntil(page, async () => (await states()) === 'waiting,waiting,waiting,waiting', 50, 'four places wait', 15_000)
      await expect(page).toHaveScreenshot(`${theme}-chat-images-loading.png`)
      await runUntil(page, async () => (await states()) === 'waiting,ready,waiting,ready', 50, 'the second and the fourth are in', 15_000)
      await expect(page).toHaveScreenshot(`${theme}-chat-images-arriving.png`)
    } finally {
      await page.clock.resume()
    }
    await expect.poll(states).toBe('ready,ready,failed,ready')
    await expect(log).toContainText('so you can ask for it again.')
    await expect(log).not.toHaveAttribute('aria-busy', 'true')
    await pointerAway(page)
    await atRest(page)
    await expect(page).toHaveScreenshot(`${theme}-chat-images-failed.png`)

    await tiles.first().getByRole('button', { name: /^Enlarge / }).click()
    const picture = page.getByRole('dialog').getByRole('img', { name: /-1\.webp$/ })
    await expect.poll(() => picture.evaluate(img => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
    await pointerAway(page)
    await atRest(page)
    await expect(page).toHaveScreenshot(`${theme}-chat-images-viewer.png`)
  })

  test(`${theme} · chat-images-ten`, async ({ page }, info) => {
    test.skip(info.project.name === 'visual-phone', 'The phone is frozen (decision 0031).')
    const field = await newChat(page, theme)
    await field.fill('Make ten Riviera prints')
    await page.locator('[data-composer] [data-composer-send]').click()
    const log = page.getByRole('log', { name: 'Conversation' })
    await expect(log).toContainText('all bold cut paper with no text.', { timeout: 30_000 })
    await expect(log.locator('[data-picture="ready"]')).toHaveCount(10)
    await expect(log).not.toHaveAttribute('aria-busy', 'true')
    await pointerAway(page)
    await atRest(page)
    await expect(page).toHaveScreenshot(`${theme}-chat-images-ten.png`)
  })

  // Fourteen prints in three calls, eight of them chosen: the strip with the newest while the third call works; settled, before
  // the answer's words; then done, with the drafts closed and open, the one that failed among them.
  test(`${theme} · chat-images-drafts`, async ({ page }, info) => {
    test.skip(info.project.name === 'visual-phone', 'The phone is frozen (decision 0031).')
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.clock.install()
    const field = await newChat(page, theme)
    await pointerAway(page)
    await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 1000)
    const log = page.getByRole('log', { name: 'Conversation' })
    const line = page.locator('[data-thinking]')
    const drafts = log.locator('[data-drafts]')
    const says = (words: string) => async () => (await line.allInnerTexts()).join().includes(words)
    /** The foot of the grid in view, and every picture there drawn. */
    const ready = async (foot: Locator) => {
      await foot.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
      await expect.poll(() => log.locator('.pictures img').evaluateAll(l => l.every(i => i.getClientRects().length === 0 || ((i as HTMLImageElement).complete && (i as HTMLImageElement).naturalWidth > 0)))).toBe(true)
    }
    try {
      await field.fill('Make Riviera prints and pick the best eight')
      await page.locator('[data-composer] [data-composer-send]').click()
      await runUntil(page, says('2 of 4 ready'), 50, 'the third call has two of its four', 40_000)
      await ready(log.getByRole('button', { name: 'Show all 14' }))
      await expect(page).toHaveScreenshot(`${theme}-chat-images-drafts-working.png`)
      await runUntil(page, says('Choosing your images'), 50, 'the agent chooses', 30_000)
      // The choice comes 1.8 s on; the grid then waits on its pictures, not on the clock.
      await page.clock.runFor(1850)
      await expect(drafts).toBeVisible()
      await ready(drafts)
      await expect(page).toHaveScreenshot(`${theme}-chat-images-drafts-settled.png`)
    } finally {
      await page.clock.resume()
    }
    await expect(log).toContainText("in the order I'd hang them.", { timeout: 30_000 })
    await expect(log).not.toHaveAttribute('aria-busy', 'true')
    await pointerAway(page)
    await ready(drafts)
    await atRest(page)
    await expect(page).toHaveScreenshot(`${theme}-chat-images-drafts-closed.png`)
    await drafts.getByRole('button', { name: /^Show 5 drafts/ }).click()
    await expect(drafts.getByRole('listitem')).toHaveCount(6)
    await pointerAway(page)
    await ready(drafts)
    await atRest(page)
    await expect(page).toHaveScreenshot(`${theme}-chat-images-drafts-open.png`)
  })

  // Three of ten prints deleted from the Library: what is left, and the line under it.
  test(`${theme} · chat-images-deleted`, async ({ page }, info) => {
    test.skip(info.project.name === 'visual-phone', 'The phone is frozen (decision 0031).')
    const field = await newChat(page, theme)
    const send = page.locator('[data-composer] [data-composer-send]')
    await field.fill('Make ten Riviera prints')
    await send.click()
    const log = page.getByRole('log', { name: 'Conversation' })
    await expect(log).toContainText('all bold cut paper with no text.', { timeout: 30_000 })
    await expect(log).not.toHaveAttribute('aria-busy', 'true')
    await page.getByRole('textbox', { name: 'Message Inhouse' }).fill('Delete three of the prints from the Library')
    await send.click()
    await log.getByRole('button', { name: 'Delete 3 files' }).click()
    await expect(log).toContainText('Done. I deleted 3 files from the Library.', { timeout: 30_000 })
    await expect(log).not.toHaveAttribute('aria-busy', 'true')
    const answer = log.locator('[data-answer]').filter({ hasText: 'all bold cut paper with no text.' })
    await expect(answer.locator('[data-files-deleted]')).toHaveText('3 images deleted')
    await expect(answer.locator('[data-picture="ready"]')).toHaveCount(7)
    // The pointer leaves first: a toast under it never goes.
    await pointerAway(page)
    await expect(page.locator('[data-toast]')).toHaveCount(0, { timeout: 30_000 })
    await answer.locator('[data-files-deleted]').evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
    await atRest(page)
    // Down to just under the line: the delete's own row below says how long it took, which no two runs agree on.
    await expect(page).toHaveScreenshot(`${theme}-chat-images-deleted.png`, { clip: { x: 0, y: 0, width: 1440, height: 480 } })
  })
}

// The chat's status line while a turn runs (the "Quiet line"): the dots and the words stay neutral and move, and the
// step's tool logo keeps its brand colour. Taken on the third step of the demo's "run out before Black Friday" answer, on
// the paused page clock so the turn holds. `animations: 'disabled'` puts the words and the dots at their first frame. The
// line's own shot (not the page), so a change elsewhere in the chat never moves it. Desktop only (decision 0031).
for (const theme of THEMES) {
  test(`${theme} · chat-status-line`, async ({ page }, info) => {
    test.skip(info.project.name === 'visual-phone', 'The phone is frozen (decision 0031).')
    await page.clock.install()
    const field = await newChat(page, theme)
    await pointerAway(page)
    await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 1000)
    try {
      await field.fill('Which products will run out before Black Friday?')
      await page.locator('[data-composer] [data-composer-send]').click()
      const log = page.getByRole('log', { name: 'Conversation' })
      const line = page.locator('[data-thinking][data-status="step"]')
      // The third note's words all shown (they come a few at a time, on the same paused clock), and the step's line under it.
      const live = async () => (await log.locator('[data-note]').count()) === 3 && (await line.count()) === 1
        && (await log.locator('[data-note]').nth(2).innerText()).includes('how much room it has.')
      await runUntil(page, live, 50, 'the third step shows as the status line', 15_000)
      await expect(line.locator('img, svg:not([data-mark])').first(), 'the tool\'s logo').toBeVisible()
      await expect(line).toHaveScreenshot(`${theme}-chat-status-line.png`)
    } finally {
      // A paused page clock holds the context's teardown (the CSP guard closes it), so it runs again before the test ends.
      await page.clock.resume()
    }
  })
}

// The helpers, on the demo's helpers script (three helpers, the second doesn't finish): the line's sentence over a row per
// helper, with a working row and the row that didn't finish with Try again; then the turn's end, the houses lined up in
// the steps row, and that row opened to them. On the paused page clock, `animations: 'disabled'` so every house
// holds its still pose. Each picture has the page around it: a leaning house reaches a little past its own box. Desktop only (decision 0031).
for (const theme of THEMES) {
  test(`${theme} · chat-helpers`, async ({ page }, info) => {
    test.skip(info.project.name === 'visual-phone', 'The phone is frozen (decision 0031).')
    await page.clock.install()
    const field = await newChat(page, theme)
    await pointerAway(page)
    await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 1000)
    try {
      await field.fill('Use helpers to find why refunds are up')
      await page.locator('[data-composer] [data-composer-send]').click()
      const line = page.getByRole('log', { name: 'Conversation' }).locator('[data-thinking][data-status="helpers"]')
      const rows = line.locator('[data-helper]')
      const ready = async () => (await rows.count()) === 3 && (await rows.nth(1).getAttribute('data-helper')) === 'failed'
      await runUntil(page, ready, 200, 'the second helper ends', 20_000)
      await expect(rows.nth(1).getByRole('button', { name: /^Try / })).toBeVisible()
      const around = async (part: Locator) => {
        const b = (await part.boundingBox())!
        return { x: b.x - 12, y: b.y - 12, width: b.width + 24, height: b.height + 24 }
      }
      await expect(page).toHaveScreenshot(`${theme}-chat-helpers.png`, { clip: await around(line), animations: 'disabled' })
      const steps = page.getByRole('log', { name: 'Conversation' }).locator('[data-steps]')
      const ended = async () => (await steps.count()) === 1 && (await page.locator('[data-composer]').getByRole('button', { name: 'Stop' }).count()) === 0
      await runUntil(page, ended, 200, 'the turn ends', 30_000)
      await expect(page).toHaveScreenshot(`${theme}-chat-helpers-done.png`, { clip: await around(steps), animations: 'disabled' })
      await steps.locator('[data-steps-label]').click()
      await runUntil(page, async () => (await steps.locator('[data-helper]').count()) === 3, 100, 'the rows open', 5_000)
      await expect(page).toHaveScreenshot(`${theme}-chat-helpers-done-open.png`, { clip: await around(steps.locator('[data-helpers]')), animations: 'disabled' })
    } finally {
      await page.clock.resume()
    }
  })
}

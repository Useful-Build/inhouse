// Ship spec for the rest of the open-tools milestone (docs/history/2026-12-07-open-tools-and-chat-fixes.md): files in the
// split view beside the chat, a deck's slides as a PDF in it, and pages that follow a change made elsewhere with no
// reload. Its scenes go on from open-tools.spec.ts's S1 to S4, so the milestone's two reels read as one list. Real people
// on the TEST BUILD (`build=test`): the product Worker and the test hub, as the ship workflow serves them. Desktop 1440x900. Each test
// is titled `S<n>: ...` (the card before its clip).
//
// What runs where. The test build has no container turns, so for S5 to S7 the test plays the server's part only where a
// turn would: the chat's read (route 24) gains the stored turn, its answer and the files it saved, as
// e2e/real/chat-files-reload.spec.ts does. Every file's bytes are real and the real server sends them: the sheet,
// workbook, PDF, Markdown, code and deck are this chat's own attachments (route 39, read back through route 41), and the
// page and the picture are Library files (route 63, read back through routes 172 and 64). The deck's PDF preview is the
// one exception: the runner makes it with LibreOffice and the test build has no runner, so route 174 answers with the
// demo's stored preview of the same deck (public-demo/library/weekly-numbers.pptx.pdf), and the played turn names its
// page count (`previewPages`, read from that PDF), as the runner's `file_preview` would. That count is what makes the
// card say how many slides it has and offer Download PDF. The S5 to S7 titles say what is replayed, so the reel's cards
// do too. S8 and S9 make their changes through the real API with the pages already open and their sockets listening, and
// check that the tab was sent the change's notice, that the change showed before the tab was focused or shown (either of
// which reads every list again), and that the page never loaded again. e2e/real/live-updates.spec.ts proves the same
// notices (and the agent's routine, which needs a container).
// The files are the demo's invented samples (public-demo/library/). Each test makes and removes its own chat, Library
// files and limit; nothing reads another test's leftovers.
//
// Run (the ship workflow with build=test, or the local test build):
//   SHIP=1 BASE_URL=... TEST_ISSUER_PRIVATE_JWK_FILE=... npx playwright test e2e/ship/split-view.spec.ts --project=ship-desktop
import { readFileSync } from 'node:fs'
import type { APIRequestContext, BrowserContext, Page } from '@playwright/test'
import { createChat } from '../api/chat-kit.ts'
import { hook, hubCall } from '../api/fakes-kit.ts'
import { actor, call } from '../api/kit.ts'
import type { Actor } from '../api/kit.ts'
import { open, signInAs } from '../support/clients/real.js'
import type { Who } from '../support/clients/real.js'
import { settleAnimations } from '../support/settle-animations.js'
import { expect, test } from '../support/test-build/index.js'
import { SHOPIFY_READ } from '../support/test-build/shopify-read.ts'

const admin = actor('admin')
const dana = actor('memberA')
const main = (page: Page) => page.getByRole('main')
const log = (page: Page) => page.getByRole('log', { name: 'Conversation' })
const uid = () => crypto.randomUUID().replaceAll('-', '').slice(0, 8)
/** A turn's or run's id as the server makes them: a prefix and 22 id characters. */
const idOf = (prefix: 't' | 'r') => `${prefix}_${crypto.randomUUID().replaceAll('-', '').slice(0, 22)}`
const sample = (name: string) => readFileSync(new URL(`../../public-demo/library/${name}`, import.meta.url))
const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

/** Waits for finite animations to end, then attaches a screenshot named by the item. */
async function shot(page: Page, name: string) {
  await settleAnimations(page)
  await test.info().attach(name, { body: await page.screenshot(), contentType: 'image/png' })
}

/** A real load as `who`: away first, so a hash-only change can't keep the app of the one before. */
async function openAs(page: Page, context: BrowserContext, who: Who, hash: string) {
  await page.goto('about:blank')
  await signInAs(context, who)
  await open(page, who, hash)
}

// ---------- S5 to S7: an answer's saved files ----------

interface Saved { fileId: string; name: string; bytes: number; contentType: string; previewPages?: number }

/** The chats and Library files each test made, removed after it. */
const chats: string[] = []
const library: { id: string; by: Actor }[] = []
test.afterEach(async ({ request, context }) => {
  // Closed first, so no clip ends on the page noticing its chat or file was removed.
  for (const p of context.pages()) {
    await p.unrouteAll({ behavior: 'ignoreErrors' })
    await p.close()
  }
  if (chats.length > 0) {
    const r = await call(request, dana, 'POST', '/api/chats/delete', { json: { ids: chats.splice(0) } })
    expect(r.status, r.text).toBe(200)
  }
  for (const { id, by } of library.splice(0)) {
    const listed = await call(request, by, 'GET', '/api/library?limit=100')
    expect(listed.status, listed.text).toBe(200)
    const row = (listed.json.items as { id: string; rev: number }[]).find(f => f.id === id)
    expect(row, 'the uploaded file is still listed').toBeDefined()
    const r = await call(request, by, 'POST', '/api/library/delete', { json: { items: [{ id, ifRev: row!.rev }] } })
    expect(r.status, r.text).toBe(200)
  }
})

/** Dana's attachment in her own chat (route 39): its bytes are read back through route 41, as a saved file's are. */
async function attach(request: APIRequestContext, chatId: string, name: string, body: Buffer, type: string): Promise<Saved> {
  const r = await call(request, dana, 'POST', `/api/chats/${chatId}/attachments`, { bytes: body, headers: { 'X-File-Name': encodeURIComponent(name) } })
  expect(r.status, r.text).toBe(201)
  expect(r.json.contentType, `${name} is kept as ${type}`).toBe(type)
  return { fileId: r.json.fileId, name, bytes: r.json.bytes, contentType: type }
}

/** A Library file uploaded by `who` (route 63): a page is shown through route 172, a picture through 172 or 64. */
async function upload(request: APIRequestContext, who: Actor, name: string, body: Buffer, type: string): Promise<Saved> {
  const r = await call(request, who, 'POST', '/api/library/uploads', { bytes: body, headers: { 'X-File-Name': encodeURIComponent(name) } })
  expect(r.status, r.text).toBe(201)
  library.push({ id: r.json.id, by: who })
  return { fileId: r.json.id, name, bytes: body.length, contentType: type }
}

/**
 * Dana's chat, read (route 24) as the server keeps it once a turn has answered `question` and saved `files`: the turn's
 * two messages and its files, on top of the real read. Only that read is played; the files' own routes are the server's.
 */
async function answered(page: Page, request: APIRequestContext, title: string, question: string, answer: string, files: (chatId: string) => Promise<Saved[]>) {
  const chatId = await createChat(request, dana, undefined, title)
  chats.push(chatId)
  const saved = await files(chatId)
  const turn = idOf('t')
  const run = idOf('r')
  const at = { iso: new Date().toISOString(), ms: Date.now() }
  await page.route(`**/api/chats/${chatId}`, async route => {
    if (route.request().method() !== 'GET') return route.fallback()
    const real = await (await route.fetch()).json() as Record<string, unknown>
    return route.fulfill({ json: {
      ...real,
      messages: [
        { id: `${turn}.0`, role: 'agent', part: { type: 'text', text: answer }, trace: turn, model: 'sonnet', turnId: turn, runId: run, pos: 1, at },
        { id: `${turn}.u`, role: 'user', text: question, turnId: turn, runId: run, pos: 0, at },
      ],
      files: saved.map(f => ({ turnId: turn, ...f })),
      runs: [],
    } })
  })
  await openAs(page, page.context(), 'dana', `#/chats/${chatId}`)
  await expect(log(page).getByText(answer)).toBeVisible()
  return { chatId, saved }
}

test('S5: A page and a sheet the agent saved open in the side panel beside the chat, and the panel\'s edge drags to resize it (the agent\'s turn is replayed; the files are real)', async ({ page, request }) => {
  await answered(page, request, "This week's dashboard", "Make a dashboard of this week's numbers", "Here's the dashboard, with the numbers as a sheet.", async chatId => [
    await upload(request, dana, 'weekly-numbers-dashboard.html', sample('weekly-numbers-dashboard.html'), 'text/html'),
    await attach(request, chatId, 'weekly-numbers.csv', sample('weekly-numbers.csv'), 'text/csv'),
  ])
  // Nothing opens by itself on a load: the cards open it.
  await expect(page.locator('[data-side-panel]')).toHaveCount(0)
  await log(page).getByRole('button', { name: 'Open weekly-numbers-dashboard.html' }).click()
  const pagePanel = page.getByRole('region', { name: 'File: weekly-numbers-dashboard.html' })
  await expect(pagePanel.frameLocator('iframe').getByRole('heading', { name: 'Weekly numbers' })).toBeVisible()
  // Beside the chat, which stays open and usable on its left.
  await expect(page.getByRole('textbox', { name: 'Message Inhouse' })).toBeVisible()
  const width = async () => Math.round((await pagePanel.boundingBox())!.width)
  expect(await width()).toBe(772)
  await shot(page, 'S5-page-beside-the-chat')

  // Its edge drags: 120px right, the panel narrows by 120px and the chat takes the room.
  const handle = page.getByRole('separator', { name: 'Resize panel' })
  const h = (await handle.boundingBox())!
  const x = h.x + h.width / 2, y = h.y + h.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 120, y, { steps: 12 })
  await page.mouse.up()
  await expect.poll(width).toBe(652)
  await shot(page, 'S5-panel-narrower')

  // The sheet takes the panel's place, at the width it was left at, as the app's own table.
  await log(page).getByRole('button', { name: 'Open weekly-numbers.csv' }).click()
  const sheet = page.getByRole('region', { name: 'File: weekly-numbers.csv' })
  await expect(sheet.getByRole('columnheader')).toHaveText(['Day', 'Orders', 'Revenue', 'Refund requests', 'Note'])
  await expect(sheet.getByRole('row').nth(3).getByRole('cell')).toHaveText(['Mon', '166', '$8,010', '5', 'Trail Shell Jacket, size M: 3 returns'])
  await expect(sheet).toContainText('7 rows')
  expect(Math.round((await sheet.boundingBox())!.width)).toBe(652)
  await expect(log(page).getByRole('button', { name: 'Open weekly-numbers.csv' })).toHaveAttribute('aria-current', 'true')
  await sheet.hover()
  await shot(page, 'S5-sheet-in-the-panel')

  // Closed, the chat has the whole column again.
  await sheet.getByRole('button', { name: 'Close' }).click()
  await expect(page.locator('[data-side-panel]')).toHaveCount(0)
})

const PYTHON = `"""Lists the products to reorder this week."""
THRESHOLD = 10


def to_reorder(stock: dict[str, int]) -> list[str]:
    return sorted(name for name, units in stock.items() if units < THRESHOLD)


print(to_reorder({"Trail Shell Jacket": 4, "Ridge 30L Pack": 22, "Summit Fleece": 7}))
`

test('S6: An Excel workbook, a PDF, Markdown and code each open in the side panel; a picture enlarges in its own window instead (the agent\'s turn is replayed; the files are real)', async ({ page, request }) => {
  await answered(page, request, 'Numbers in every format', 'Save the numbers in every format', 'Saved them as a workbook, a PDF summary, notes, a script and a chart.', async chatId => [
    await attach(request, chatId, 'weekly-numbers.xlsx', sample('weekly-numbers.xlsx'), XLSX),
    await attach(request, chatId, 'weekly-summary.pdf', sample('weekly-summary.pdf'), 'application/pdf'),
    await attach(request, chatId, 'weekly-notes.md', sample('weekly-notes.md'), 'text/markdown'),
    await attach(request, chatId, 'reorder.py', Buffer.from(PYTHON), 'text/plain'),
    await upload(request, dana, 'refunds-by-product.svg', sample('refunds-by-product.svg'), 'image/svg+xml'),
  ])
  const card = (name: string) => log(page).locator('[data-file-card]').filter({ hasText: name })
  await expect(card('weekly-numbers.xlsx')).toContainText('Excel sheet')
  await expect(card('weekly-summary.pdf')).toContainText('PDF')

  // The workbook: a tab per sheet, each cell as Excel formats it.
  await log(page).getByRole('button', { name: 'Open weekly-numbers.xlsx' }).click()
  const book = page.getByRole('region', { name: 'File: weekly-numbers.xlsx' })
  const sheets = book.getByRole('radiogroup', { name: 'Sheet' })
  await expect(sheets.getByRole('radio')).toHaveText(['Daily', 'By product'])
  await expect(book.getByRole('row').nth(1).getByRole('cell')).toHaveText(['Sat', 'Nov 7, 2026', '182', '$9,120.00', '1.6%'])
  await shot(page, 'S6-workbook')
  await sheets.getByRole('radio', { name: 'By product' }).click()
  await expect(book.getByRole('columnheader')).toHaveText(['Product', 'Units', 'Revenue', 'Refunds'])
  await shot(page, 'S6-workbook-second-sheet')

  // The PDF: its pages, drawn, with their text.
  await log(page).getByRole('button', { name: 'Open weekly-summary.pdf' }).click()
  const pdf = page.getByRole('region', { name: 'File: weekly-summary.pdf' })
  await expect(pdf.locator('[data-pdf-page="1"] canvas')).toBeVisible()
  await expect(pdf.getByRole('group', { name: 'Page 1 of weekly-summary.pdf' })).toContainText('Weekly numbers')
  await expect(pdf.getByRole('group', { name: 'Pages', exact: true })).toContainText('Page 1 of 2')
  await pdf.getByRole('group', { name: 'Page 1 of weekly-summary.pdf' }).hover()
  await shot(page, 'S6-pdf')

  // Markdown: a page of text, its table laid out.
  await log(page).getByRole('button', { name: 'Open weekly-notes.md' }).click()
  const notes = page.getByRole('region', { name: 'File: weekly-notes.md' }).getByRole('article', { name: 'weekly-notes.md' })
  await expect(notes.getByRole('heading', { name: 'Week of Nov 7' })).toBeVisible()
  await expect(notes.getByRole('table')).toBeVisible()
  await notes.hover()
  await shot(page, 'S6-markdown')

  // Code: line numbers and colour.
  await log(page).getByRole('button', { name: 'Open reorder.py' }).click()
  const code = page.getByRole('region', { name: 'File: reorder.py' })
  await expect(code.getByRole('region', { name: 'Contents of reorder.py' })).toContainText('def to_reorder(stock: dict[str, int]) -> list[str]:')
  await expect(code.locator('[data-panel-code][data-highlighted]')).toBeVisible()
  await code.hover()
  await shot(page, 'S6-code')

  // The picture shows under the answer, has no card that opens the panel, and enlarges in its own window over the chat.
  await expect(log(page).getByRole('button', { name: 'Open refunds-by-product.svg' })).toHaveCount(0)
  const enlarge = log(page).getByRole('button', { name: 'Enlarge refunds-by-product.svg' })
  await enlarge.scrollIntoViewIfNeeded()
  await enlarge.click()
  const large = page.getByRole('dialog', { name: 'Image: refunds-by-product.svg' })
  await expect(large.getByRole('img', { name: 'refunds-by-product.svg' })).toBeVisible()
  // The window is modal, so the page behind it is out of the accessibility tree: the panel is found by its attribute.
  await expect(page.locator('[data-side-panel]'), 'the panel keeps the file it had').toHaveAttribute('aria-label', 'File: reorder.py')
  await shot(page, 'S6-picture-window')
  await expect(large.getByRole('button', { name: 'Zoom out' })).toBeDisabled()
  await large.getByRole('button', { name: 'Zoom in' }).click()
  await expect(large.getByRole('button', { name: 'Zoom out' })).toBeEnabled()
  await page.keyboard.press('Escape')
  await expect(large).toHaveCount(0)
})

test('S7: A deck\'s card opens its slides as a PDF in the side panel, with Download PowerPoint and Download PDF (the agent\'s turn is replayed; the PDF preview is the demo deck\'s stored one)', async ({ page, request }) => {
  const deckBytes = sample('weekly-numbers.pptx')
  const preview = sample('weekly-numbers.pptx.pdf')
  // The demo deck's own figures, so a regenerated sample still matches: its size as the card writes it (fileSize in
  // src/lib/file-meta.ts, written out: a spec doesn't import what it checks) and its preview's page count.
  const kb = `${Math.max(1, Math.round(deckBytes.length / 1e3))} KB`
  const pages = (preview.toString('latin1').match(/\/Type\s*\/Page(?![A-Za-z])/g) ?? []).length
  expect(pages, 'the stored preview has pages').toBeGreaterThan(1)
  let deckId = ''
  await page.route(/\/api\/files\/f_[A-Za-z0-9_-]{22}\/preview$/, route => (route.request().url().includes(`/api/files/${deckId}/preview`)
    ? route.fulfill({ status: 200, body: preview, headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="weekly-numbers.pdf"' } })
    : route.fallback()))
  await answered(page, request, 'Weekly numbers deck', "Make this week's numbers into slides", 'Here are the slides for this week.', async chatId => {
    const deck = await attach(request, chatId, 'weekly-numbers.pptx', deckBytes, PPTX)
    deckId = deck.fileId
    // Played, as the runner's `file_preview` would say it: this drives the card's slide count and its Download PDF.
    return [{ ...deck, previewPages: pages }]
  })
  const card = log(page).locator('[data-file-card]').filter({ hasText: 'weekly-numbers.pptx' })
  await expect(card.locator('[data-file-line]')).toHaveText(`Slides · ${pages} slides · ${kb}`)
  await expect(card.getByRole('button', { name: 'Download PowerPoint' })).toBeVisible()
  await expect(card.getByRole('button', { name: 'Download PDF' })).toBeVisible()
  await shot(page, 'S7-deck-card')

  await log(page).getByRole('button', { name: 'Open weekly-numbers.pptx' }).click()
  const panel = page.getByRole('region', { name: 'File: weekly-numbers.pptx' })
  await expect(panel.locator('[data-pdf-page="1"] canvas')).toBeVisible()
  await expect(panel.getByRole('group', { name: 'Page 1 of weekly-numbers.pptx' })).toContainText('Weekly numbers')
  await expect(panel.locator('[data-pdf-page]')).toHaveCount(pages)
  await expect(panel.getByRole('group', { name: 'Pages', exact: true })).toContainText(`Page 1 of ${pages}`)
  await shot(page, 'S7-slides-in-the-panel')
  const last = panel.getByRole('group', { name: `Page ${pages} of weekly-numbers.pptx` })
  await last.scrollIntoViewIfNeeded()
  await expect(last).toContainText('Next week')
  await last.hover()
  await shot(page, 'S7-last-slide')

  // From the panel's Download menu: the deck itself (route 41, the real bytes), then its PDF.
  // Each pick opens the menu anew, once the last one has finished closing.
  const downloadMenu = page.getByRole('menu', { name: 'Download' })
  const fromPanel = async (name: string) => {
    await expect(downloadMenu).toHaveCount(0)
    await panel.getByRole('button', { name: 'Download', exact: true }).click()
    return downloadMenu.getByRole('menuitem', { name })
  }
  const [deck] = await Promise.all([page.waitForEvent('download'), (await fromPanel('Download PowerPoint')).click()])
  expect(deck.suggestedFilename()).toBe('weekly-numbers.pptx')
  expect(readFileSync(await deck.path()).equals(deckBytes), 'the deck downloads as it was saved').toBe(true)
  const [pdf] = await Promise.all([page.waitForEvent('download'), (await fromPanel('Download PDF')).click()])
  expect(pdf.suggestedFilename()).toBe('weekly-numbers.pdf')
  expect(readFileSync(await pdf.path()).equals(preview), 'the PDF downloads as route 174 sent it').toBe(true)
})

// ---------- S8 and S9: live updates with no reload ----------

/** Marks the page as loaded now; `sameLoad` is false after any reload or navigation away. */
const mark = (page: Page) => page.evaluate(() => { (window as unknown as { liveMark?: true }).liveMark = true })
const sameLoad = (page: Page) => page.evaluate(() => (window as unknown as { liveMark?: true }).liveMark === true)
type LiveWindow = { liveOpen?: true; liveTold?: string[]; liveWakes?: number }
/**
 * Each page of the context says when its socket opens (`listening`), records every list a `changed` notice names
 * (`told`), and counts the times it was focused or shown (`wakes`): either reads every list again (store-live.ts
 * `catchUp`), so a change that showed after one could have come from that read and not the notice.
 */
const watchSocket = (context: BrowserContext) => context.addInitScript(() => {
  const w = window as unknown as LiveWindow
  w.liveWakes = 0
  window.addEventListener('focus', () => { w.liveWakes! += 1 })
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') w.liveWakes! += 1 })
  const Native = window.WebSocket
  window.WebSocket = class extends Native {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, protocols)
      this.addEventListener('open', () => { w.liveOpen = true })
      this.addEventListener('message', (e: MessageEvent) => {
        if (typeof e.data !== 'string' || !e.data.startsWith('{')) return
        const m = JSON.parse(e.data) as { type?: string; lists?: string[] }
        if (m.type === 'changed') (w.liveTold ??= []).push(...(m.lists ?? []))
      })
    }
  }
})
const listening = (page: Page) => page.waitForFunction(() => (window as unknown as LiveWindow).liveOpen === true)
/** How many notices the tab has been sent so far: a later `told` counts only what comes after. */
const toldSoFar = (page: Page) => page.evaluate(() => (window as unknown as LiveWindow).liveTold?.length ?? 0)
/** The tab's socket was sent a `changed` notice naming `list`, after the first `from` ones. */
const told = (page: Page, list: string, from: number) => expect.poll(
  () => page.evaluate(([l, f]) => ((window as unknown as LiveWindow).liveTold ?? []).slice(f as number).includes(l as string), [list, from] as const),
  { message: `a "${list}" notice on the tab's socket` },
).toBe(true)
const wakes = (page: Page) => page.evaluate(() => (window as unknown as LiveWindow).liveWakes ?? 0)

// S8's limit, switched off before it and after it.
const OP = 'shopify.draft_order.create'
const TITLE = 'Create draft orders'
// A daily limit no earlier line of the audit log names, so the lines this test adds are told apart by it.
const perDay = 1000 + Math.floor(Math.random() * 9000)
const limitOff = async (request: APIRequestContext, max: number) => { expect((await hook(request, { op: 'ceiling', operation: OP, enabled: false, perDayMax: max })).status).toBe(200) }

test('S8: A limit an Admin switches in one tab shows in their other tab with no reload, and the audit log there gains its line', async ({ page, context, request }) => {
  // Until its first read Shopify isn't connected, and each action says so in place of its level.
  expect((await hubCall(request, SHOPIFY_READ.method, SHOPIFY_READ.name, SHOPIFY_READ.args)).ok).toBe(true)
  await limitOff(request, perDay)
  try {
    await watchSocket(context)
    await signInAs(context, 'admin')
    const other = await context.newPage()
    await open(other, 'admin', '#/settings/team-ceiling')
    await open(page, 'admin', '#/settings/team-ceiling')
    const levelOf = (p: Page, name: 'Ask first' | 'Block') =>
      main(p).getByRole('radiogroup', { name: `Permission for ${TITLE}`, exact: true }).getByRole('radio', { name, exact: true })
    await expect(levelOf(page, 'Block')).toBeChecked()
    await expect(levelOf(other, 'Block')).toBeChecked()
    await listening(other)
    await mark(other)
    const toldBefore = await toldSoFar(other)
    const wokeBefore = await wakes(other)

    await levelOf(page, 'Ask first').click()
    await expect(levelOf(page, 'Ask first')).toBeChecked()
    await shot(page, 'S8-switched-on-here')
    // On in the other tab by the notice alone: before it is brought to the front (a focus reads every list again).
    await told(other, 'permissions', toldBefore)
    await expect(levelOf(other, 'Ask first')).toBeChecked()
    expect(await wakes(other), 'the other tab was not focused or shown before the level changed').toBe(wokeBefore)
    await other.bringToFront()
    await levelOf(other, 'Ask first').hover()
    await shot(other, 'S8-on-in-the-other-tab')

    // The other tab moves to the change history (a hash route: the same load), which has the line of the switch.
    await other.evaluate(() => { location.hash = '#/settings/team-audit' })
    await expect(other.getByRole('heading', { level: 1, name: 'Change history', exact: true })).toBeVisible()
    const lines = main(other).getByText(`up to ${perDay.toLocaleString('en-US')} a day`)
    await expect(lines).toHaveCount(1)
    // Off again in the first tab: its line joins the log open in the other, again before that tab is in front.
    await page.bringToFront()
    const toldOff = await toldSoFar(other)
    const wokeOff = await wakes(other)
    await levelOf(page, 'Block').click()
    const ask = `Block "${TITLE}"?`
    await page.getByRole('dialog', { name: ask }).or(page.getByRole('alertdialog', { name: ask })).getByRole('button', { name: 'Block', exact: true }).click()
    await expect(levelOf(page, 'Block')).toBeChecked()
    await told(other, 'permissions', toldOff)
    await expect(lines).toHaveCount(2)
    expect(await wakes(other), 'the other tab was not focused or shown before the line arrived').toBe(wokeOff)
    await other.bringToFront()
    await lines.first().hover()
    await shot(other, 'S8-audit-line-arrived')
    expect(await sameLoad(other), 'the other tab never loaded again').toBe(true)
    // The reel shows a test's first video, this tab's; the other tab, where the change arrives, is its own clip.
    const video = other.video()
    await other.close()
    if (video) await test.info().attach('video-other tab', { path: await video.path(), contentType: 'video/webm' })
  } finally {
    await limitOff(request, 50)
  }
})

test('S9: A chat started on another device joins the open sidebar, and a file a teammate adds joins the open Library, with no reload', async ({ page, context, request }) => {
  await watchSocket(context)
  await signInAs(context, 'dana')
  // A chat from before the page opens: once the sidebar shows it, the page's first read is in.
  const earlier = `Stock check ${uid()}`
  chats.push(await createChat(request, dana, undefined, earlier))
  await open(page, 'dana', '#/library')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('All files')
  const recent = page.getByRole('group', { name: 'Recent tasks' })
  await expect(recent.getByText(earlier, { exact: true })).toBeVisible()
  await listening(page)
  await mark(page)
  const wokeBefore = await wakes(page)

  // A beat on the sidebar as it was, so the new chat is seen arriving.
  await recent.hover()
  // Dana starts a chat on her phone: it joins the sidebar here.
  const title = `Restock plan ${uid()}`
  const toldChat = await toldSoFar(page)
  chats.push(await createChat(request, dana, undefined, title))
  await told(page, 'chat', toldChat)
  await expect(recent.getByText(title, { exact: true })).toBeVisible()
  await recent.getByText(title, { exact: true }).hover()
  await shot(page, 'S9-chat-joined-the-sidebar')

  // An Admin adds a file to the Library: it joins the list Dana has open (a beat on it empty of that file first).
  await page.getByRole('heading', { level: 1, name: 'All files' }).hover()
  const name = `Supplier prices ${uid()}.csv`
  const toldFile = await toldSoFar(page)
  await upload(request, admin, name, Buffer.from('Product,Price\nTrail Shell Jacket,$92\nSummit Fleece,$48\n'), 'text/csv')
  const row = page.getByRole('list', { name: 'Files' }).getByRole('listitem').filter({ hasText: name })
  await told(page, 'library', toldFile)
  await expect(row).toBeVisible()
  await row.hover()
  await shot(page, 'S9-file-joined-the-library')

  // Deleted there, the chat leaves here too.
  const gone = chats.pop()!
  const toldGone = await toldSoFar(page)
  expect((await call(request, dana, 'POST', '/api/chats/delete', { json: { ids: [gone] } })).status).toBe(200)
  await told(page, 'chat', toldGone)
  await expect(recent.getByText(title, { exact: true })).toHaveCount(0)
  await recent.hover()
  await shot(page, 'S9-chat-left-the-sidebar')
  expect(await wakes(page), 'the page was not focused or shown again while the changes arrived').toBe(wokeBefore)
  expect(await sameLoad(page), 'the page never loaded again').toBe(true)
})

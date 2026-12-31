// PR 3, leaving a chat mid-answer (decision D9, H2, M5): the answer finishes in the background and is there, once and
// in order, when the person comes back. Several chats answer at once, Stop in one leaves the others, and deleting an
// answering chat stops it and Undo brings it back with the stopped note. Screenshots of each state go to the report.
// Time runs on Playwright's clock: answers move on with `runFor`, and a paused clock holds an answer mid-way, so no
// check depends on how fast the machine is.
import { expect, test, type Fx } from './support/fx.js'
import type { Page } from '@playwright/test'
import { settleAnimations } from './support/settle-animations.js'
import { askFromToday } from './support/today-ask.js'

async function start(page: Page, fx: Fx, hash = '#/today') {
  await page.clock.install()
  await fx.seed({})
  await page.goto('/?demo' + hash)
}

const shot = async (page: Page, name: string) => { await settleAnimations(page); await page.screenshot({ path: test.info().outputPath(`${name}.png`) }) }
const side = (page: Page) => page.getByRole('complementary', { name: 'Sidebar' })
const log = (page: Page) => page.getByRole('log', { name: 'Conversation' })
const msgs = (page: Page, text: string) => log(page).locator('[data-chat-msg]').filter({ hasText: text })
const composer = (page: Page) => page.getByRole('textbox', { name: 'Message Inhouse' })
const stop = (page: Page) => page.locator('[data-composer]').getByRole('button', { name: 'Stop', exact: true })
// The visible thinking line, and any live region with words in it (the empty ones stay mounted so they can announce).
const thinkingRow = (page: Page) => page.locator('main').locator('[data-thinking]').or(page.locator('main').getByRole('status').filter({ hasText: /\S/ }))
const openSide = (page: Page, title: string) => side(page).getByRole('button', { name: title, exact: true }).click()
const toast = (page: Page, text: string) => page.locator('[data-toast]').filter({ hasText: text })
/** Holds the clock: an answer under way stays under way until `resume`. Half a second ahead, so the clock can't have passed it first. */
async function hold(page: Page) {
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 500))
}
async function ask(page: Page, q: string) {
  await composer(page).fill(q)
  await page.keyboard.press('Enter')
  await expect(stop(page)).toBeVisible()
}

const STUCK_Q = 'Which orders are stuck over 3 days?'
const STUCK_A = '3 orders · $556'
const REFUNDS_Q = 'Why did refunds jump this week?'
const REFUNDS_A = 'Refund requests rose'
const STOPPED = 'You stopped your Inhouse agent.'
const REFUNDS = 'Why did refunds jump?'
const PAYOUT = "What to feature in Friday's email"

test('Runs: leave a chat mid-answer for another, come back, and the whole answer is there once', async ({ fx, page }) => {
  await start(page, fx, '#/chats/refunds')
  await ask(page, STUCK_Q)
  await openSide(page, PAYOUT)
  // The other chat shows no thinking row and nothing of the first chat's answer.
  await expect(page.getByRole('banner')).toContainText(PAYOUT)
  await expect(thinkingRow(page)).toHaveCount(0)
  await expect(stop(page)).toHaveCount(0)
  // Past the whole answer (about 3 s): it finished in the other chat, not here.
  await page.clock.runFor(5000)
  await expect(side(page).getByRole('button', { name: REFUNDS, exact: true })).not.toHaveAccessibleDescription('Working now')
  await expect(log(page).getByText(STUCK_A)).toHaveCount(0)
  await shot(page, 'runs-other-chat-while-answering')

  await openSide(page, REFUNDS)
  await expect(log(page).getByText(STUCK_A)).toBeVisible()
  await expect(msgs(page, STUCK_Q)).toHaveCount(1)
  await expect(log(page).getByText(STUCK_A)).toHaveCount(1)
  await expect(log(page).getByText(STOPPED)).toHaveCount(0)
  // In order: the question, then its answer, at the end of the chat.
  const order = await log(page).locator('[data-chat-msg]').allInnerTexts()
  const q = order.findLastIndex(t => t.includes(STUCK_Q))
  expect(order.findIndex((t, i) => i > q && t.includes(STUCK_A))).toBeGreaterThan(q)
  await shot(page, 'runs-back-to-finished-answer')
})

test('Runs: two chats answer at once, each answer in its own chat, and Stop in one leaves the other', async ({ fx, page }) => {
  await start(page, fx, '#/chats/refunds')
  await ask(page, STUCK_Q)
  await openSide(page, PAYOUT)
  await ask(page, REFUNDS_Q)
  await stop(page).click()
  await expect(log(page).getByText(STOPPED, { exact: true })).toBeVisible()
  await page.clock.runFor(5000)
  // Stopped here: no answer came after the note.
  await expect(log(page).getByText(REFUNDS_A)).toHaveCount(0)
  await shot(page, 'runs-stopped-in-payout')

  await openSide(page, REFUNDS)
  await expect(log(page).getByText(STUCK_A)).toBeVisible()
  await expect(log(page).getByText(STOPPED)).toHaveCount(0)

  // Both answering for real this time: each answer lands in its own chat.
  await ask(page, REFUNDS_Q)
  await openSide(page, PAYOUT)
  await ask(page, STUCK_Q)
  await expect(log(page).getByText(STUCK_A)).toBeVisible({ timeout: 15_000 })
  await expect(log(page).getByText(REFUNDS_A)).toHaveCount(0)
  await openSide(page, REFUNDS)
  // The seeded thread has this answer once already; the new one makes two.
  await expect(log(page).getByText(REFUNDS_A)).toHaveCount(2, { timeout: 15_000 })
  await expect(log(page).getByText(STUCK_A)).toHaveCount(1)
  await shot(page, 'runs-two-chats-answered')
})

test('Runs: ask from Today, go to the Library mid-answer, and the chat has the full answer when you come back', async ({ fx, page }) => {
  await start(page, fx)
  await askFromToday(page, STUCK_Q)
  await expect(stop(page)).toBeVisible()
  await side(page).getByRole('button', { name: 'Library' }).click()
  // The Library's heading is its place ("All files"), not "Library".
  await expect(page.getByRole('navigation', { name: 'Library places' })).toBeVisible()
  await page.clock.runFor(5000)
  await page.goBack()
  await expect(page.getByRole('banner')).toContainText(STUCK_Q)
  await expect(log(page).getByText(STUCK_A)).toBeVisible()
  await expect(msgs(page, STUCK_Q)).toHaveCount(1)
  await expect(stop(page)).toHaveCount(0)
  await shot(page, 'runs-today-library-back')
})

test('Runs: deleting a chat that answers in the background stops it, and Undo brings it back with the stopped note', async ({ fx, page }) => {
  // All tasks first, while the clock runs. Its code loads on the first visit, and React draws a page that has just
  // loaded after a timer of its own: behind a held clock that timer never fires, and the list would stay a skeleton.
  await start(page, fx, '#/chats/all')
  await expect(page.getByRole('heading', { level: 1, name: 'All tasks' })).toBeVisible()
  await openSide(page, REFUNDS)
  await expect(page.getByRole('banner')).toContainText(REFUNDS)
  await ask(page, REFUNDS_Q)
  // The clock holds, so the delete lands while the answer is still being written behind the list.
  await hold(page)
  await side(page).getByRole('button', { name: 'See all' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'All tasks' })).toBeVisible()
  const row = page.locator('main [data-chat-row]').filter({ has: page.getByRole('button', { name: new RegExp(REFUNDS.replace('?', '\\?')) }) })
  await row.hover()
  await row.getByRole('button', { name: 'Task actions' }).click()
  await page.getByRole('menu', { name: 'Task actions' }).getByRole('menuitem', { name: 'Delete' }).click()
  await expect(toast(page, 'Deleted 1 task')).toBeVisible()
  await toast(page, 'Deleted 1 task').getByRole('button', { name: 'Undo', exact: true }).click()
  await page.clock.resume()
  await page.clock.runFor(5000)

  await openSide(page, REFUNDS)
  await expect(log(page).getByText(STOPPED, { exact: true })).toBeVisible()
  // The answer stopped with the delete: nothing after the note.
  const texts = await log(page).locator('[data-chat-msg]').allInnerTexts()
  expect(texts.at(-1)).toContain(STOPPED)
  await expect(log(page).getByText(REFUNDS_A)).toHaveCount(1)
  await shot(page, 'runs-deleted-while-answering-undone')
})

test('Runs: the sidebar shows a running dot on a chat answering in the background until it finishes', async ({ fx, page }) => {
  await start(page, fx, '#/chats/refunds')
  await ask(page, STUCK_Q)
  await openSide(page, PAYOUT)
  const refundsRow = side(page).getByRole('button', { name: REFUNDS, exact: true })
  await expect(refundsRow).toHaveAccessibleDescription('Working now')
  // The working row's edge light runs round it; with reduced motion it's a still outline (no moving light).
  const light = side(page).locator('[data-chat-row]', { has: page.getByRole('button', { name: REFUNDS, exact: true }) }).locator('[data-edge-light]')
  await expect.poll(() => light.evaluate(el => getComputedStyle(el, '::before').animationName)).toBe('ih-edge')
  await shot(page, 'runs-sidebar-running-dot')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect.poll(() => light.evaluate(el => getComputedStyle(el, '::before').content)).toBe('none')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await expect(refundsRow).not.toHaveAccessibleDescription('Working now', { timeout: 15_000 })
  await expect(light).toHaveCount(0)
})

test('Runs: a task that finishes in the background shows a dot until it is opened; a task with a card waiting says Needs you', async ({ fx, page }) => {
  await start(page, fx, '#/chats/refunds')
  // A card waiting on this person in a task: the "Needs you" pill, the title in ink.
  const tags = side(page).getByRole('button', { name: 'Wholesale and gift tags', exact: true })
  await expect(tags).toHaveAccessibleDescription('Needs you')
  await expect(side(page).locator('[data-chat-row]', { has: page.getByRole('button', { name: 'Wholesale and gift tags', exact: true }) }).locator('[data-needs-you]')).toBeVisible()

  await ask(page, STUCK_Q)
  await openSide(page, PAYOUT)
  const refundsRow = side(page).getByRole('button', { name: REFUNDS, exact: true })
  const refunds = side(page).locator('[data-chat-row]', { has: page.getByRole('button', { name: REFUNDS, exact: true }) })
  await expect(refundsRow).toHaveAccessibleDescription('Working now')
  // The turn ends while another task is open: the light stops and the dot shows.
  await expect(refundsRow).toHaveAccessibleDescription('Finished, not read yet', { timeout: 15_000 })
  await expect(refunds.locator('[data-unread]')).toBeVisible()
  await expect(refunds.locator('[data-edge-light]')).toHaveCount(0)
  await shot(page, 'runs-sidebar-unread-dot')
  // Opening it reads it: the dot goes and doesn't come back on leaving.
  await openSide(page, REFUNDS)
  await expect(refunds.locator('[data-unread]')).toHaveCount(0)
  await expect(refundsRow).not.toHaveAttribute('aria-describedby', /.+/)
  await openSide(page, PAYOUT)
  await expect(refunds.locator('[data-unread]')).toHaveCount(0)
})

test('Runs: a sample task that finished since it was last opened shows its dot; opening it reads it, and a reload keeps it read', async ({ fx, page }) => {
  await start(page, fx)
  const FRIDAY = "What to feature in Friday's email"
  const fridayRow = side(page).getByRole('button', { name: FRIDAY, exact: true })
  // `has` reads from the row itself, so its button is found from the page, not from the sidebar inside the row.
  const friday = side(page).locator('[data-chat-row]', { has: page.getByRole('button', { name: FRIDAY, exact: true }) })
  await expect(fridayRow).toHaveAccessibleDescription('Finished, not read yet')
  await expect(friday.locator('[data-unread]')).toBeVisible()
  await openSide(page, FRIDAY)
  await expect(friday.locator('[data-unread]')).toHaveCount(0)
  await openSide(page, REFUNDS)
  await expect(friday.locator('[data-unread]')).toHaveCount(0)
  // The demo's server keeps when it was opened, as the product's does for every device.
  await page.reload()
  await expect(fridayRow).toBeVisible()
  await expect(friday.locator('[data-unread]')).toHaveCount(0)
  await expect(side(page).locator('[data-chat-row]', { has: page.getByRole('button', { name: 'Weekly numbers, Nov 7 to 13', exact: true }) }).locator('[data-unread]')).toBeVisible()
})

test('Runs: delete an answer, open another chat, and Undo still brings the answer back', async ({ fx, page }) => {
  await start(page, fx, '#/chats/refunds')
  const answer = msgs(page, REFUNDS_A).last()
  await answer.hover()
  await answer.getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('menu', { name: 'Message actions' }).getByRole('menuitem', { name: 'Delete' }).click()
  await expect(log(page).getByText(REFUNDS_A)).toHaveCount(0)
  await openSide(page, PAYOUT)
  await toast(page, 'Message deleted').getByRole('button', { name: 'Undo', exact: true }).click()
  await openSide(page, REFUNDS)
  await expect(log(page).getByText(REFUNDS_A)).toBeVisible()
  await shot(page, 'runs-delete-answer-undo-elsewhere')
})

// Leaving a chat and coming back within the tab (Decision 1 of the Smooth UI fleet: src/ui/agent/view-memory.ts), on the
// demo's long chat (read in pages like a stored chat). The motion check (e2e/motion/return.spec.ts) reads the frames; this
// checks what the reader finds. It would fail if:
//  - a chat the reader had scrolled up in comes back anywhere but on the row they were reading, within 2 px;
//  - an answer's steps the reader had opened come back closed;
//  - an answer first shown cut by a page comes back, whole by then, as another row: the reader's place and its open steps,
//    both kept by row, find nothing;
//  - a chat the reader left where it opened comes back anywhere else (a place kept for a reader who never scrolled away).
import type { Page } from '@playwright/test'
import type { Fx } from './support/fx.js'
import { expect, test } from './support/fx.js'

const TURNS = 20
const LONG = 'long-thread'
/** How far the reader scrolls up before leaving: well away from the last question. */
const SCROLL_UP_PX = 1200
const ROW_PX = 2

const sidebar = (page: Page) => page.getByRole('group', { name: 'Recent tasks' })
const log = (page: Page) => page.getByRole('log', { name: 'Conversation' })
const scrollTop = (page: Page) => page.evaluate(() => document.querySelector('[data-slot="message-scroller-viewport"]')!.scrollTop)
/** Resolves once the view hasn't moved between two looks: a wheel's smooth scroll, or the chat's opening scroll, has ended. */
async function still(page: Page) {
  let last = -1
  await expect.poll(async () => { const now = await scrollTop(page); const same = now === last; last = now; return same }, 'the view is still').toBe(true)
}
/** Row `id`'s top from the view's top. */
const topOf = (page: Page, id: string) => page.evaluate(row => {
  const view = document.querySelector('[data-slot="message-scroller-viewport"]')!.getBoundingClientRect()
  return document.querySelector(`[data-message-id="${row}"]`)!.getBoundingClientRect().top - view.top
}, id)
/** The reader's row: the first row whose top is in the view, by its message id, and its top from the view's top. */
const readerRow = (page: Page) => page.evaluate(() => {
  const view = document.querySelector('[data-slot="message-scroller-viewport"]')!.getBoundingClientRect()
  for (const row of document.querySelectorAll('[data-chat-msg]:not([data-stub])')) {
    const top = row.getBoundingClientRect().top - view.top
    if (top >= 0 && top < view.height) return { id: row.getAttribute('data-message-id')!, top }
  }
  throw new Error('no row has its top in the view')
})
const away = async (page: Page) => {
  await sidebar(page).locator('[data-chat-row="refunds"] [data-chat-open]').click()
  await expect(page).not.toHaveURL(new RegExp(`#/chats/${LONG}$`))
}
const back = async (page: Page) => {
  await sidebar(page).locator(`[data-chat-row="${LONG}"] [data-chat-open]`).click()
  await expect(log(page).locator('[data-chat-msg]').first()).toBeVisible()
}

/** The long chat, open where it opens, each answer `parts` messages. */
async function openLong(page: Page, fx: Fx, parts = 1) {
  await fx.seed({ scenario: 'Normal', demo: { longChat: TURNS, longChatParts: parts } })
  await page.goto(`/?demo#/chats/${LONG}`)
  await expect(log(page).locator('[data-chat-msg]').first()).toBeVisible()
  await still(page)
}

test("scrolled up with an answer's steps open: back from another chat, the reader's row and the steps are as they were", async ({ page, fx }) => {
  await openLong(page, fx)
  await log(page).hover()
  await page.mouse.wheel(0, -SCROLL_UP_PX)
  await still(page)
  // An answer whose steps line is in the view: the reader opens it.
  const answer = await page.evaluate(() => {
    const view = document.querySelector('[data-slot="message-scroller-viewport"]')!.getBoundingClientRect()
    for (const row of document.querySelectorAll('[data-answer]')) {
      const line = row.querySelector('[data-steps] > button')?.getBoundingClientRect()
      if (line && line.top >= view.top && line.bottom <= view.bottom) return row.getAttribute('data-message-id')!
    }
    return null
  })
  expect(answer, "an answer's steps line is in the view").not.toBeNull()
  const steps = log(page).locator(`[data-message-id="${answer}"] [data-steps] > button`)
  await steps.click()
  await expect(steps).toHaveAttribute('aria-expanded', 'true')
  await still(page)
  const reader = await readerRow(page)

  await away(page)
  await back(page)
  expect(Math.abs(await topOf(page, reader.id) - reader.top), "the reader's row where they left it").toBeLessThanOrEqual(ROW_PX)
  await expect(steps, 'the steps they opened are open').toHaveAttribute('aria-expanded', 'true')
  // Back where they left it, and it stays: Message Scroller doesn't pin the last question again.
  await still(page)
  expect(Math.abs(await topOf(page, reader.id) - reader.top), "the reader's row stays").toBeLessThanOrEqual(ROW_PX)
})

test('on an answer a page had cut, its steps open: back from another chat, the row and the steps are as they were', async ({ page, fx }) => {
  // Answers of two messages: 60 stored, so the newest page of 50 starts on an answer, its question on the page before.
  await openLong(page, fx, 2)
  const cut = await log(page).locator('> [data-message-id]').first().getAttribute('data-message-id')
  expect(cut, 'the newest page starts part way into a turn').toMatch(/^turn:top:/)
  await log(page).hover()
  await page.mouse.wheel(0, -(await scrollTop(page)))
  await expect(page.locator('[data-earlier-pages]'), 'the earlier page came in').toHaveCount(0)
  await still(page)
  // Found by the question above it from here on, whatever the row itself is called.
  const question = await page.evaluate(id => document.querySelector(`[data-message-id="${id}"]`)!.previousElementSibling!.getAttribute('data-message-id')!, cut)
  const answer = log(page).locator(`[data-message-id="${question}"] + [data-answer]`)
  const answerTop = async () => topOf(page, (await answer.getAttribute('data-message-id'))!)
  const steps = answer.locator('[data-steps] > button')
  await steps.click()
  await expect(steps).toHaveAttribute('aria-expanded', 'true')
  await still(page)
  // The answer's top just above the view's: it is the first row in the view, so the one the reader is on.
  await page.mouse.wheel(0, await answerTop() + 8)
  await still(page)
  const left = await answerTop()
  expect(left, "the answer's top is just above the view").toBeLessThan(0)

  await away(page)
  await back(page)
  await still(page)
  // Soft, so a failure says whether the place, the steps or both were lost.
  await expect.configure({ soft: true }).poll(async () => Math.abs(await answerTop() - left), { message: "the reader's row where they left it" }).toBeLessThanOrEqual(ROW_PX)
  await expect(steps, 'the steps they opened are open').toHaveAttribute('aria-expanded', 'true')
})

test('left where it opened: back from another chat, the chat opens where it opens', async ({ page, fx }) => {
  await openLong(page, fx)
  const opened = await scrollTop(page)
  await away(page)
  await back(page)
  await still(page)
  expect(Math.abs(await scrollTop(page) - opened), 'where the chat opens').toBeLessThanOrEqual(ROW_PX)
})

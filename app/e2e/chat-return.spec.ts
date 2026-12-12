// Leaving a chat and coming back within the tab (Decision 1 of the Smooth UI fleet: src/ui/agent/view-memory.ts), on the
// demo's long chat (read in pages like a stored chat). The motion check (e2e/motion/return.spec.ts) reads the frames; this
// checks what the reader finds. It would fail if:
//  - a chat the reader had scrolled up in comes back anywhere but on the row they were reading, within 2 px;
//  - an answer's steps the reader had opened come back closed;
//  - a chat the reader left where it opened comes back anywhere else (a place kept for a reader who never scrolled away).
import type { Page } from '@playwright/test'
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

test.beforeEach(async ({ page, fx }) => {
  await fx.seed({ scenario: 'Normal', demo: { longChat: TURNS } })
  await page.goto(`/?demo#/chats/${LONG}`)
  await expect(log(page).locator('[data-chat-msg]').first()).toBeVisible()
  await still(page)
})

test("scrolled up with an answer's steps open: back from another chat, the reader's row and the steps are as they were", async ({ page }) => {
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

test('left where it opened: back from another chat, the chat opens where it opens', async ({ page }) => {
  const opened = await scrollTop(page)
  await away(page)
  await back(page)
  await still(page)
  expect(Math.abs(await scrollTop(page) - opened), 'where the chat opens').toBeLessThanOrEqual(ROW_PX)
})

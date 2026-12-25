// A job a connected tool started comes back on its own (check-back), in the demo: asked for a launch video, the agent
// starts a render in the invented Brightframe, says it'll look again in about 2 minutes and ends its answer; about 2
// minutes later the chat opens again by itself and the next answer shows the finished clip. The chat shows nothing for
// the check-back itself: no message of the person's, no queued chip, no line. A new message of theirs before it's due
// cancels it. Driven on the page clock, paused: the long wait is one jump (`fastForward`, each due timer once), never a
// real wait.
import { expect, fxFor, test } from './support/fx.js'
import type { Page } from '@playwright/test'

const ASK = 'Make a launch video of the Trail Shell Jacket'
const FIRST = "It isn't done yet, so I'll look again in about 2 minutes."
const RESULT = 'The launch video is ready'
/** mock-script.ts CHECK_BACK_MS. */
const DUE_MS = 2 * 60_000

const log = (page: Page) => page.getByRole('log', { name: 'Conversation' })
/** The person's own messages: an answer carries data-answer on the same element. */
const mine = (page: Page) => log(page).locator('[data-chat-msg]:not([data-answer])')

/**
 * Moves the paused clock `ms` at a time until `done` holds, checking before each move. Polled in real time too: the
 * chat's run code loads in its own chunk on the first send, so a fixed jump could fire before the timer it means to fire.
 */
async function advanceUntil(page: Page, done: () => Promise<boolean>, ms: number, message: string) {
  await expect.poll(async () => {
    if (await done()) return true
    await page.clock.runFor(ms)
    return done()
  }, { intervals: [25], timeout: 15_000, message }).toBe(true)
}

/** The seeded chat, the clock paused, the question sent; back once the first answer has ended. */
async function askForTheVideo(page: Page) {
  await page.clock.install()
  await fxFor(page, undefined).seed({ scenario: 'Normal', demo: { ambient: 'Always' } })
  await page.goto('/?demo#/chats/stuck')
  const field = page.getByRole('textbox', { name: 'Message Inhouse' })
  await expect(field).toBeFocused()
  await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 1000)
  await field.fill(ASK)
  await page.keyboard.press('Enter')
  await advanceUntil(page, async () => (await log(page).getByText(FIRST).count()) > 0 && (await log(page).getAttribute('aria-busy')) !== 'true', 200, 'the first answer ends')
  return field
}

// The clock is paused mid-test: let it run again before the fixtures tear down (the CSP guard waits for an animation frame).
test.afterEach(async ({ page }) => { await page.clock.resume() })

test('Check-back: the first answer says when it will look again; about 2 minutes later the clip arrives as a normal answer, with nothing shown for the check-back', async ({ page }) => {
  await askForTheVideo(page)
  const asked = await mine(page).count()
  await expect(mine(page).last()).toContainText(ASK)
  // Nothing of the result yet, and nothing waiting in the chat.
  await expect(log(page).getByText(RESULT)).toHaveCount(0)
  await expect(log(page).locator('[data-output-figure]')).toHaveCount(0)

  // Not before it's due.
  await page.clock.fastForward(DUE_MS - 10_000)
  await expect(log(page).getByText(RESULT)).toHaveCount(0)

  await advanceUntil(page, async () => (await log(page).getByText(RESULT).count()) > 0, 500, 'the check-back answer shows')
  await advanceUntil(page, async () => (await log(page).getAttribute('aria-busy')) !== 'true', 200, 'the check-back turn ends')
  // A normal answer: the clip's file cards and its player, the project's tool link.
  const card = (name: string) => log(page).locator('[data-file-card]').filter({ hasText: name })
  await expect(card('brightframe-455835fc45.mp4')).toContainText('MP4 video')
  await expect(card('brightframe-c05b82409c.webm')).toContainText('WebM video')
  // The player mounts once its card is near the screen (FileChip's `useNear`).
  await log(page).locator('[data-output-figure]').filter({ hasText: 'brightframe-c05b82409c.webm' }).scrollIntoViewIfNeeded()
  await expect(log(page).locator('[data-output-video][aria-label="brightframe-c05b82409c.webm"]')).toHaveCount(1)
  await expect(log(page).locator('[data-tool-link-host="app.brightframe.example"]')).toHaveCount(1)
  // Nothing for the check-back itself: no message of the person's, none of the server's own words.
  await expect(mine(page)).toHaveCount(asked)
  await expect(log(page).getByText('check-back', { exact: false })).toHaveCount(0)
  await expect(log(page).getByText('An automatic note from Inhouse')).toHaveCount(0)
})

test("Check-back: the person's new message before it's due cancels it, so the result never shows twice", async ({ page }) => {
  const field = await askForTheVideo(page)
  const answersOf = () => log(page).locator('[data-chat-msg][data-answer]').count()
  const before = await answersOf()
  await field.fill('Thanks')
  await page.keyboard.press('Enter')
  // Its reply has shown and ended (the chat isn't busy while a message only waits to start, so the reply's row counts too).
  await advanceUntil(page, async () => (await answersOf()) > before && (await log(page).getAttribute('aria-busy')) !== 'true', 200, 'the reply to Thanks ends')
  const answers = await answersOf()
  // Well past the time it was due.
  await page.clock.fastForward(DUE_MS + 60_000)
  // Time for a turn it had opened to answer.
  await page.clock.runFor(10_000)
  await expect(log(page).getByText(RESULT)).toHaveCount(0)
  await expect(log(page).locator('[data-output-figure]')).toHaveCount(0)
  // No turn opened at all: no new answer, and the chat isn't working.
  await expect(log(page).locator('[data-chat-msg][data-answer]')).toHaveCount(answers)
  await expect(log(page)).not.toHaveAttribute('aria-busy', 'true')
})

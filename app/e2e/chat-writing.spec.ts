// A chat while it writes (FEATURE_MAP gap "Chat while it writes"): the status line is one row under the newest item (the agent
// mark and the newest step's words, shimmering; U-02 option B), the answer's words show a few at a time as the demo's
// model writes them (its live frames), with no fade, and their stored part takes their place whole,
// the answer's text runs to about 620px and your message to about 520px, and an answer that cites nothing has no Sources pill.
// Driven on the page clock, paused, so each step is exact: the demo agent starts the turn 400 ms after it is queued
// (mock-chat.ts START_MS), emits a step every 800 ms (mock.ts THINKING_STEP_MS) and the off-script answer's text arrives
// at 2.6 s (chat-script.json fallback.delayMs), its words a few more every 50 ms before it (mock-chat.ts WORDS_EVERY_MS).
// U-01: once the server took the send the line says Starting, then the mark and Thinking as the turn starts (never
// "Reading your question…"); the step's own words replace it; the line goes the moment the answer's words show.
import { expect, fxFor, test } from './support/fx.js'
import type { Locator, Page } from '@playwright/test'

// Off-script (no tool answers it) and long enough to wrap in its bubble.
const QUESTION = 'What is the weather like in Lisbon right now, and would light rain change how many people stop at an outdoor pop-up stand near the river?'
const STEP_MS = 800

const log = (page: Page) => page.getByRole('log', { name: 'Conversation' })
const thinking = (page: Page) => log(page).locator('[data-thinking]')
const lines = (page: Page) => thinking(page).locator('[data-slot=trace-line]')
/** The answer card's text box (Parts.tsx: the text's measure). */
const answerText = (answer: Locator) => answer.locator('.max-w-answer-measure').first()

/**
 * Moves the paused clock `ms` at a time until `done` holds, checking before each move, so it never runs past the moment it
 * waits for. Polled in real time too: the chat's run code loads in its own chunk on the first send, and React draws (and
 * schedules the next reveal step) on its own task, so a fixed jump could fire before the timer it means to fire exists.
 */
async function advanceUntil(page: Page, done: () => Promise<boolean>, ms: number, message: string) {
  await expect.poll(async () => {
    if (await done()) return true
    await page.clock.runFor(ms)
    return done()
  }, { intervals: [25], timeout: 15_000, message }).toBe(true)
}

// The clock is paused mid-test: let it run again before the fixtures tear down (the CSP guard waits for an animation frame).
test.afterEach(async ({ page }) => { await page.clock.resume() })

test('Chat while it writes: the line takes each step\'s words, the words show a few at a time, then the measures and no Sources pill', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.clock.install()
  await fxFor(page, undefined).seed({ scenario: 'Normal', demo: { ambient: 'Always' } })
  await page.goto('/?demo#/today')
  const field = page.getByRole('textbox', { name: 'Ask Inhouse' })
  await expect(field).toBeVisible()
  // From here the page clock moves only when the test moves it.
  await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 1000)
  await field.fill(QUESTION)
  await page.keyboard.press('Enter')

  // Placed: one row, the waiting dots and Starting (the server took the send).
  await expect(lines(page)).toHaveCount(1)
  await expect(lines(page).first()).toHaveText('Starting')
  await expect(thinking(page).locator('[data-mark=wait]')).toHaveCount(1)
  // Started, before any step: one row, running (the agent mark in place of its icon, the title shimmering), Thinking.
  await advanceUntil(page, async () => (await lines(page).first().innerText()) === 'Thinking', 50, 'Thinking shows')
  await expect(lines(page)).toHaveCount(1)
  await expect(lines(page).first()).toHaveAttribute('data-status', 'running')
  const shimmering = (line: Locator) => line.locator('[data-slot=trace-title]').evaluate(el => getComputedStyle(el).animationName !== 'none')
  expect(await shimmering(lines(page).first())).toBe(true)
  /** The mark before a row's line: the agent mark (its three dots) while it runs, the step's icon once done. */
  const agentMark = (line: Locator) => line.locator('xpath=preceding-sibling::*[1]').locator('.agent-dot-1')
  await expect(agentMark(lines(page).first())).toHaveCount(1)
  // No chip above the composer while the turn is placed.
  await expect(page.locator('[data-queued]')).toHaveCount(0)

  // The first step's own words take its place: still one row.
  await advanceUntil(page, async () => (await lines(page).first().innerText()) !== 'Thinking', STEP_MS / 8, 'the first step shows')
  await expect(lines(page)).toHaveCount(1)
  await expect(lines(page).first()).toHaveText('Searching memory')
  await expect(lines(page).first()).toHaveAttribute('data-status', 'running')

  // U-02 (option B): the line is one row under the newest item; each step takes its place with its own words, still
  // running (the steps themselves are in the steps row once the turn ends).
  await advanceUntil(page, async () => (await lines(page).first().innerText()) !== 'Searching memory', STEP_MS / 8, 'step 2 shows')
  await expect(lines(page)).toHaveCount(1)
  await expect(lines(page).first()).toHaveAttribute('data-status', 'running')
  await expect(agentMark(lines(page).first())).toHaveCount(1)
  expect(await shimmering(lines(page).first())).toBe(true)

  // The words come as the model writes them, in the line's place: they grow on each 50 ms step, never all at once, and
  // don't fade in (nothing animates in them).
  const live = log(page).locator('[data-live-words]')
  const liveWords = async () => ((await live.count()) === 0 ? 0 : ((await live.first().innerText()).match(/\S+/g) ?? []).length)
  await advanceUntil(page, async () => (await liveWords()) > 0, 10, 'the first words show')
  await expect(log(page)).toHaveAttribute('aria-busy', 'true')
  // The line goes the moment the answer's words show, not when the run ends.
  await expect(thinking(page)).toHaveCount(0)
  await expect(page.getByText('Reading your question')).toHaveCount(0)
  const seen = [await liveWords()]
  for (let i = 0; i < 4; i++) {
    const before = seen.at(-1)!
    await advanceUntil(page, async () => (await liveWords()) > before, 10, `words ${i + 2} show`)
    seen.push(await liveWords())
    expect(await live.first().evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0)
  }
  await expect(log(page)).toHaveAttribute('aria-busy', 'true')

  // Then the stored answer takes their place, whole (the words are already there: no second reveal), and the turn ends.
  const answer = log(page).locator('[data-answer]').last()
  const box = answerText(answer)
  const words = async () => ((await box.count()) === 0 ? 0 : ((await box.innerText()).match(/\S+/g) ?? []).length)
  await advanceUntil(page, async () => (await words()) > 0, 10, 'the stored answer shows')
  await expect(live).toHaveCount(0)
  expect(await words()).toBeGreaterThanOrEqual(seen.at(-1)!)
  await advanceUntil(page, async () => (await log(page).getAttribute('aria-busy')) === null, 50, 'the turn ends')
  await expect(answer).toContainText("can't answer that from your tools yet")
  await expect(thinking(page)).toHaveCount(0)

  // The measures at 1440: the answer's text about 620px wide (it wraps), your message's bubble about 520px.
  const answerWidth = (await box.boundingBox())!.width
  expect(answerWidth).toBeGreaterThan(610)
  expect(answerWidth).toBeLessThanOrEqual(620.5)
  const mine = log(page).locator('[data-chat-msg]').filter({ hasText: 'outdoor pop-up stand' }).locator('[data-slot=bubble-content]')
  const mineWidth = (await mine.boundingBox())!.width
  expect(mineWidth).toBeGreaterThan(500)
  expect(mineWidth).toBeLessThanOrEqual(520.5)

  // It cites nothing: its steps line is there, its Sources pill is not.
  await expect(answer.getByRole('button', { name: /\d+ steps/ })).toBeVisible()
  await expect(answer.locator('[data-sources]')).toHaveCount(0)
  await expect(answer.getByRole('button', { name: /\d+ sources?/ })).toHaveCount(0)
})

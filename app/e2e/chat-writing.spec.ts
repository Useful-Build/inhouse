// A chat while it writes (FEATURE_MAP gap "Chat while it writes"): the status line is one row under the newest item (the
// dots and the newest step's words, shimmering), the answer's words show a few at a time as the demo's
// model writes them (its live frames), with no fade, and their stored part takes over in the same element (the same text
// node and code block, its colours kept, its height within 4 px),
// the answer's text runs to about 700px and your message to about 600px, and an answer that cites nothing has no Sources pill.
// Driven on the page clock, paused, so each step is exact: the demo agent starts the turn 400 ms after it is queued
// (mock-chat.ts START_MS), emits a step every 800 ms (mock.ts THINKING_STEP_MS) and the off-script answer's text arrives
// at 2.6 s (chat-script.json fallback.delayMs), its words a few more every 50 ms before it (mock-words.ts WORDS_EVERY_MS).
// The line: once the server took the send the line says Getting started, then Thinking as the turn starts (never
// "Reading your question…"); the step's own words replace it; the line goes the moment the answer's words show. Stop while
// the words come ends the turn there: the stopped note, and none of the rest of the answer. The words' block takes no focus.
import { expect, fxFor, test } from './support/fx.js'
import type { Locator, Page } from '@playwright/test'

// Off-script (no tool answers it) and long enough to wrap in its bubble.
const QUESTION = 'What is the weather like in Lisbon right now, and would light rain change how many people stop at an outdoor pop-up stand near the river?'
const STEP_MS = 800
/** One piece of the answer's words (mock-words.ts): a move this long fires at most one, so it never runs past the first. */
const WORDS_EVERY_MS = 50

const log = (page: Page) => page.getByRole('log', { name: 'Conversation' })
const thinking = (page: Page) => log(page).locator('[data-thinking]')
const lines = (page: Page) => thinking(page).locator('[data-slot=trace-line]')
/** The line's words, without the task's clock beside them ("· 2s"). */
const lineWords = (page: Page) => thinking(page).locator('[data-slot=trace-title]')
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
  await page.goto('/?demo#/chats/new')
  const field = page.getByRole('textbox', { name: 'Message Inhouse' })
  await expect(field).toBeVisible()
  // From here the page clock moves only when the test moves it.
  await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 1000)
  await field.fill(QUESTION)
  await page.keyboard.press('Enter')

  // Placed: one row, the waiting dots and Getting started (the server took the send).
  await expect(lines(page)).toHaveCount(1)
  await expect(lineWords(page)).toHaveText('Getting started')
  await expect(thinking(page).locator('svg[data-mark=starting]')).toHaveCount(1)
  // The line's first state has no seam: there's nothing to fold from yet.
  await expect(thinking(page).locator('[data-seam]')).toHaveCount(0)
  // Started, before any step: one row, running (the dots in place of its icon, the title shimmering), Thinking.
  await advanceUntil(page, async () => (await lineWords(page).innerText()) === 'Thinking', 50, 'Thinking shows')
  await expect(lines(page)).toHaveCount(1)
  await expect(lines(page).first()).toHaveAttribute('data-status', 'running')
  const shimmering = (line: Locator) => line.locator('[data-slot=trace-title]').evaluate(el => getComputedStyle(el).animationName !== 'none')
  expect(await shimmering(lines(page).first())).toBe(true)
  /** The dots before the line's words, and the seam that a change of move plays. */
  const dots = (move: string) => thinking(page).locator(`svg[data-mark=${move}][data-seam]`)
  await expect(dots('thinking')).toHaveCount(1)
  // No chip above the composer while the turn is placed.
  await expect(page.locator('[data-queued]')).toHaveCount(0)

  // The first step's own words take its place: still one row.
  await advanceUntil(page, async () => (await lineWords(page).innerText()) !== 'Thinking', STEP_MS / 8, 'the first step shows')
  await expect(lines(page)).toHaveCount(1)
  await expect(lineWords(page)).toHaveText('Checking what it remembers')
  await expect(dots('searching'), 'the step\'s own move').toHaveCount(1)
  await expect(lines(page).first()).toHaveAttribute('data-status', 'running')

  // U-02 (option B): the line is one row under the newest item; each step takes its place with its own words, still
  // running (the steps themselves are in the steps row once the turn ends).
  await advanceUntil(page, async () => (await lineWords(page).innerText()) !== 'Checking what it remembers', STEP_MS / 8, 'step 2 shows')
  await expect(lines(page)).toHaveCount(1)
  await expect(lines(page).first()).toHaveAttribute('data-status', 'running')
  await expect(thinking(page).locator('svg[data-mark]')).toHaveCount(1)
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

  // The measures at 1440: the answer's text about 700px wide (it wraps), your message's bubble about 600px.
  const answerWidth = (await box.boundingBox())!.width
  expect(answerWidth).toBeGreaterThan(690)
  expect(answerWidth).toBeLessThanOrEqual(700.5)
  const mine = log(page).locator('[data-chat-msg]').filter({ hasText: 'outdoor pop-up stand' }).locator('[data-slot=bubble-content]')
  const mineWidth = (await mine.boundingBox())!.width
  expect(mineWidth).toBeGreaterThan(580)
  expect(mineWidth).toBeLessThanOrEqual(600.5)

  // It cites nothing: its steps line is there, its Sources pill is not.
  await expect(answer.getByRole('button', { name: /^Worked\b/ })).toBeVisible()
  // The turn ended in view, so the row's dots fold into their check (not its still last frame).
  await expect(answer.locator('[data-steps] svg[data-mark=done]:not([data-still])')).toHaveCount(1)
  await expect(answer.locator('[data-sources]')).toHaveCount(0)
  await expect(answer.getByRole('button', { name: /\d+ sources?/ })).toHaveCount(0)
})

/** The page up to the words of an answer coming: the clock paused, the question sent from New Task. */
async function askAndAdvanceToWords(page: Page, question: string) {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.clock.install()
  await fxFor(page, undefined).seed({ scenario: 'Normal', demo: { ambient: 'Always' } })
  await page.goto('/?demo#/chats/new')
  const field = page.getByRole('textbox', { name: 'Message Inhouse' })
  await expect(field).toBeVisible()
  await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 1000)
  await field.fill(question)
  await page.keyboard.press('Enter')
  const live = log(page).locator('[data-live-words]')
  // About 3 s of page time: at 10 ms a move that's some 300 round trips, which a busy runner can't make in the poll's time.
  await advanceUntil(page, async () => (await live.count()) > 0, WORDS_EVERY_MS, 'the first words show')
  return live
}

test('Stop while the words come ends the answer there: the stopped note, no words and none of the stored answer', async ({ page }) => {
  const live = await askAndAdvanceToWords(page, QUESTION)
  await page.locator('[data-composer]').getByRole('button', { name: 'Stop', exact: true }).click()
  await advanceUntil(page, async () => (await page.getByText('You stopped your Inhouse agent.', { exact: true }).count()) > 0, 50, 'the stopped note shows')
  await expect(live).toHaveCount(0)
  // Well past the time the whole answer would have come on (the demo's words, then its stored part).
  await page.clock.runFor(10_000)
  await expect(log(page)).not.toHaveAttribute('aria-busy', 'true')
  await expect(log(page).locator('[data-answer]')).toHaveCount(0)
  await expect(page.getByText("can't answer that from your tools yet")).toHaveCount(0)
})

test('the words as they are written take no focus: a code block in them has no tab stop and no Copy to reach', async ({ page }) => {
  const live = await askAndAdvanceToWords(page, "Give me the query for last week's orders by SKU")
  await advanceUntil(page, async () => (await live.locator('pre').count()) > 0, 10, 'the code block shows in the words')
  await expect(live.first()).toHaveAttribute('inert', '')
  const reached = await live.first().evaluate(block => {
    const candidates = [...block.querySelectorAll<HTMLElement>('pre, button, a[href], [tabindex]')]
    const taken = candidates.filter(el => { el.focus(); return document.activeElement === el })
    return { candidates: candidates.length, taken: taken.map(el => el.tagName) }
  })
  expect(reached.candidates, 'the block has a code box to try').toBeGreaterThan(0)
  expect(reached.taken, 'nothing in the words takes the focus').toEqual([])
})

test('the words written live and their stored part are one element: the same text node, code block and colours, the height within 4 px', async ({ page }) => {
  const live = await askAndAdvanceToWords(page, "Give me the query for last week's orders by SKU")
  await advanceUntil(page, async () => (await live.locator('[data-md-code]').count()) > 0, 10, 'the code block shows in the words')
  // Read at every change of the block: the state just before the stored part took over, then the state it took over with.
  // A second copy in another element never changes this block again, so `after` stays empty.
  await live.first().evaluate(block => {
    type State = { height: number; text: Node | null; code: Element | null; coloured: boolean }
    const read = (): State => {
      const code = block.querySelector('[data-md-code]')
      return {
        height: block.firstElementChild?.getBoundingClientRect().height ?? 0,
        text: document.createTreeWalker(block, NodeFilter.SHOW_TEXT, { acceptNode: n => (n.textContent?.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP) }).nextNode(),
        code,
        coloured: code?.hasAttribute('data-highlighted') ?? false,
      }
    }
    const w = window as unknown as { __swap: { after: null | { connected: boolean; heights: [number, number]; sameText: boolean; sameCode: boolean; colours: [boolean, boolean] } } }
    w.__swap = { after: null }
    let before = read()
    new MutationObserver(() => {
      if (w.__swap.after !== null) return
      const now = read()
      if (block.hasAttribute('data-live-words')) { before = now; return }
      w.__swap.after = { connected: block.isConnected, heights: [before.height, now.height], sameText: now.text !== null && now.text === before.text, sameCode: now.code !== null && now.code === before.code, colours: [before.coloured, now.coloured] }
    }).observe(block, { subtree: true, childList: true, characterData: true, attributes: true })
  })
  await advanceUntil(page, async () => (await live.count()) === 0 && (await log(page).locator('[data-answer-card]').count()) > 0, 50, 'the stored answer takes over')
  const swap = await page.evaluate(() => (window as unknown as { __swap: { after: null | { connected: boolean; heights: [number, number]; sameText: boolean; sameCode: boolean; colours: [boolean, boolean] } } }).__swap.after)
  expect(swap, 'the stored part took over in the live block\'s element').not.toBeNull()
  expect(swap!.connected).toBe(true)
  expect(swap!.sameText, 'the first text node is the same node').toBe(true)
  expect(swap!.sameCode, 'the code block is the same node').toBe(true)
  expect(swap!.colours[1] || !swap!.colours[0], `a coloured code block kept its colours: ${JSON.stringify(swap!.colours)}`).toBe(true)
  expect(Math.abs(swap!.heights[1] - swap!.heights[0]), `the block's height at the swap: ${JSON.stringify(swap!.heights)}`).toBeLessThanOrEqual(4)
})

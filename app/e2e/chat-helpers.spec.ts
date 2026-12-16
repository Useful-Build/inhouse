// Helpers in the thread (version A with the spark), on the demo's helpers script (mock-script.ts `helpersScript`: three
// helpers, the second doesn't finish). It would fail if: the status line didn't name the helpers in start order while they
// work, wasn't a closed toggle, or didn't count the ones still working once open; a row lost its name, kind word, step or
// end state; the steps row didn't fold them in ("Worked for 46s · 3 helpers, 1 didn't finish") or didn't list them in
// their final states; a stop left a helper working or said "Worked"; or the spark moved with reduced motion.
// Driven on the page clock, paused: the demo starts the turn 400 ms after it is queued and each helper beat comes 800 ms
// after the last (mock-chat.ts START_MS, THINKING_STEP_MS).
import { expect, fxFor, test } from './support/fx.js'
import type { Page } from '@playwright/test'

const ASK = 'Use helpers to find why refunds are up'
const NAMES = ['Read refund reasons', 'Pull Klaviyo flows', 'Compare last 4 weeks']

const log = (page: Page) => page.getByRole('log', { name: 'Conversation' })
const line = (page: Page) => log(page).locator('[data-thinking][data-status="helpers"]')
const toggle = (page: Page) => line(page).getByRole('button')
const words = (page: Page) => toggle(page).locator('[data-slot=trace-title]')

/** Moves the paused clock a beat at a time until `done` holds (chat-writing.spec.ts `advanceUntil`). */
async function advanceUntil(page: Page, done: () => Promise<boolean>, message: string) {
  await expect.poll(async () => {
    if (await done()) return true
    await page.clock.runFor(200)
    return done()
  }, { intervals: [25], timeout: 20_000, message }).toBe(true)
}

async function send(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.clock.install()
  await fxFor(page, undefined).seed({ scenario: 'Normal' })
  await page.goto('/?demo#/chats/new')
  const field = page.getByRole('textbox', { name: 'Message Inhouse' })
  await expect(field).toBeVisible()
  await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 1000)
  await field.fill(ASK)
  await page.keyboard.press('Enter')
  await advanceUntil(page, async () => (await words(page).count()) > 0 && (await words(page).innerText()) === `3 helpers: ${NAMES.join(', ')}`, 'all three helpers named')
}

test.afterEach(async ({ page }) => { await page.clock.resume() })

test('the status line names the helpers, opens to their rows and folds them into the steps row at the end', async ({ page }) => {
  await send(page)
  // Closed by default, the agent's mark and the task clock kept.
  await expect(toggle(page)).toHaveAttribute('aria-expanded', 'false')
  await expect(line(page).locator('[data-helpers]')).toHaveCount(0)
  await expect(line(page).locator('[data-elapsed]')).toBeVisible()

  await toggle(page).click()
  await expect(toggle(page)).toHaveAttribute('aria-expanded', 'true')
  await expect(words(page)).toHaveText('3 helpers working')
  const rows = line(page).locator('[data-helper]')
  await expect(rows.locator('[data-helper-name]')).toHaveText(NAMES)
  await expect(rows).toContainText(['reading', 'reading', 'working on files'])
  await expect(rows.first()).toHaveAttribute('data-helper', 'working')
  await page.screenshot({ path: test.info().outputPath('helpers-open-1440.png') })

  // The second helper doesn't finish: its row says so, and the line counts the two still working.
  await advanceUntil(page, async () => (await rows.nth(1).getAttribute('data-helper')) === 'failed', 'the second helper ends')
  await expect(rows.nth(1).locator('[data-helper-step]')).toHaveText("Didn't finish")
  await expect(words(page)).toHaveText('2 of 3 helpers working')
  await advanceUntil(page, async () => (await rows.first().getAttribute('data-helper')) === 'done', 'the first helper is done')
  await expect(rows.first().locator('[data-helper-step]')).toHaveText('Refunds are mostly sizing, led by the Trail Shell Jacket in M and L.')
  await expect(rows.first()).toContainText(/Refunds are mostly sizing.* · \d+s/)

  // The turn ends: the rows fold into the steps row, which opens to them in their final states.
  const steps = log(page).locator('[data-answer]').filter({ hasText: 'Refunds are up because of sizing' }).locator('[data-steps]')
  await advanceUntil(page, async () => (await steps.count()) > 0, 'the steps row shows')
  await expect(steps.locator('[data-steps-label]')).toHaveText(/^Worked( for (\d+m )?\d+s)? · 3 helpers, 1 didn't finish$/)
  await steps.locator('[data-steps-label]').click()
  await expect(steps.locator('[data-helper]')).toHaveCount(3)
  await expect.poll(() => steps.locator('[data-helper]').evaluateAll(els => els.map(e => e.getAttribute('data-helper')))).toEqual(['done', 'failed', 'done'])
  await page.screenshot({ path: test.info().outputPath('helpers-settled-1440.png') })
})

test('a stop turns every helper still working to Stopped, and the steps row says the turn stopped', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await send(page)
  await toggle(page).click()
  // Reduced motion: the spark rests at full size.
  const spark = line(page).locator('[data-helper="working"] > span').first()
  await expect.poll(() => spark.evaluate(e => getComputedStyle(e).animationName)).toBe('none')

  await page.locator('[data-composer]').getByRole('button', { name: 'Stop' }).click()
  const steps = log(page).locator('[data-answer]').last().locator('[data-steps]')
  await advanceUntil(page, async () => (await steps.count()) > 0, 'the steps row shows')
  await expect(steps.locator('[data-steps-label]')).toHaveText('Stopped · 3 helpers')
  await steps.locator('[data-steps-label]').click()
  await expect(steps.locator('[data-helper="working"]')).toHaveCount(0)
  await expect(steps.locator('[data-helper="stopped"]').first().locator('[data-helper-step]')).toHaveText('Stopped')
})

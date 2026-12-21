// Helpers in the thread, on the demo's helpers script (mock-script.ts `helpersScript`: three helpers, the second doesn't
// finish). It would fail if: the rows didn't start open under the line's sentence, or the sentence didn't count the ones
// back; a row lost its name, its character (picked by its first tool), its step or how it ended; a done helper lost its
// finding; Try again sent something, or didn't fill the composer; a row didn't open to its steps; the helpers didn't fold
// into one line with their characters once the answer starts; a stop left a helper working or offered Try again; a
// reopened stopped turn said it finished; or a character moved with reduced motion.
// Driven on the page clock, paused: the demo starts the turn 400 ms after it is queued and each helper beat comes 800 ms
// after the last (mock-chat.ts START_MS, THINKING_STEP_MS).
import AxeBuilder from '@axe-core/playwright'
import { expect, fxFor, test } from './support/fx.js'
import type { Locator, Page } from '@playwright/test'

const ASK = 'Use helpers to find why refunds are up'
const NAMES = ['Read refund reasons', 'Pull Klaviyo flows', 'Compare last 4 weeks']

const log = (page: Page) => page.getByRole('log', { name: 'Conversation' })
const line = (page: Page) => log(page).locator('[data-thinking][data-status="helpers"]')
const toggle = (page: Page) => line(page).locator('[data-helpers-head]')
const words = (page: Page) => toggle(page).locator('[data-slot=trace-title]')
const faces = (rows: Locator) => rows.locator('svg[data-face]').evaluateAll(els => els.map(e => `${e.getAttribute('data-face')} ${e.getAttribute('data-state')}`))

/** Moves the paused clock a beat at a time until `done` holds (chat-writing.spec.ts `advanceUntil`). */
async function advanceUntil(page: Page, done: () => Promise<boolean>, message: string) {
  await expect.poll(async () => {
    if (await done()) return true
    await page.clock.runFor(200)
    return done()
  }, { intervals: [25], timeout: 20_000, message }).toBe(true)
}

async function send(page: Page, theme?: 'light' | 'dark') {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.clock.install()
  if (theme) await page.emulateMedia({ colorScheme: theme })
  await fxFor(page, undefined).seed({ scenario: 'Normal', ...(theme ? { theme } : {}) })
  await page.goto('/?demo#/chats/new')
  const field = page.getByRole('textbox', { name: 'Message Inhouse' })
  await expect(field).toBeVisible()
  await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 1000)
  await field.fill(ASK)
  await page.keyboard.press('Enter')
  await advanceUntil(page, async () => (await words(page).count()) > 0 && (await words(page).innerText()) === 'Inhouse asked 3 helpers to look into this', 'all three helpers asked')
}

test.afterEach(async ({ page }) => { await page.clock.resume() })

test('the status line names the helpers, opens to their rows and folds them into the steps row at the end', async ({ page }) => {
  await send(page)
  // Open by default, the working dots and the task clock over a row per helper.
  await expect(toggle(page)).toHaveAttribute('aria-expanded', 'true')
  await expect(toggle(page).locator('svg[data-mark=working]')).toHaveCount(1)
  await expect(line(page).locator('[data-elapsed]')).toBeVisible()
  const rows = line(page).locator('[data-helper]')
  await expect(rows.locator('[data-helper-name]')).toHaveText(NAMES)
  await expect(rows.first()).toHaveAttribute('data-helper', 'working')
  // One character each, in its row only, picked by the tool its first step called (none yet for the newest).
  await advanceUntil(page, async () => (await faces(rows)).at(-1) === 'math working', "the third helper's first step")
  expect(await faces(rows)).toEqual(['store working', 'talk working', 'math working'])
  await page.screenshot({ path: test.info().outputPath('helpers-open-1440.png') })

  // Closed and opened again by the person.
  await toggle(page).click()
  await expect(line(page).locator('[data-helpers]')).toHaveCount(0)
  await toggle(page).click()

  // The second helper doesn't finish: its row says so, the line counts it back and its dots play a seam.
  await advanceUntil(page, async () => (await rows.nth(1).getAttribute('data-helper')) === 'failed', 'the second helper ends')
  await expect(rows.nth(1).locator('[data-helper-step]')).toHaveText("Didn't finish")
  await expect(rows.nth(1).locator('svg[data-face]')).toHaveAttribute('data-state', 'stopped')
  await expect(words(page)).toHaveText('1 of 3 helpers have reported back')
  await expect(toggle(page).locator('svg[data-mark=working][data-seam]')).toHaveCount(1)
  // Try again only fills the composer.
  const asked = await log(page).locator('[data-slot=bubble-content]').count()
  await rows.nth(1).getByRole('button', { name: `Try again: ${NAMES[1]}` }).click()
  await expect(page.getByRole('textbox', { name: 'Message Inhouse' })).toHaveValue(`Try ${NAMES[1]} again`)
  await expect(page.getByRole('textbox', { name: 'Message Inhouse' })).toBeFocused()
  expect(await log(page).locator('[data-slot=bubble-content]').count(), 'nothing was sent').toBe(asked)
  await expect(page.getByRole('list', { name: 'Queued messages' })).toHaveCount(0)

  await advanceUntil(page, async () => (await rows.first().getAttribute('data-helper')) === 'done', 'the first helper is done')
  await expect(rows.first().locator('[data-helper-step]')).toHaveText('Refunds are mostly sizing, led by the Trail Shell Jacket in M and L.')
  await expect(rows.first().getByRole('button', { name: /Try again/ })).toHaveCount(0)
  // A row opens to what it did, in the past tense.
  await rows.first().getByRole('button').click()
  await expect(rows.first().locator('[data-helper-step-state=done]')).toContainText(['Read orders in Shopify', 'Looked at past tasks'])

  // The answer starts: the helpers fold into the steps row, characters and all, which opens to them in their final states.
  const steps = log(page).locator('[data-answer]').filter({ hasText: 'Refunds are up because of sizing' }).locator('[data-steps]')
  await advanceUntil(page, async () => (await steps.count()) > 0, 'the steps row shows')
  await expect(line(page)).toHaveCount(0)
  await expect(steps.locator('[data-steps-label]')).toHaveText("3 helpers looked into it · 1 couldn't finish")
  expect(await faces(steps.locator('[data-crew]'))).toEqual(['store done', 'talk stopped', 'math done'])
  await steps.locator('[data-steps-label]').click()
  await expect(steps.locator('[data-helper]')).toHaveCount(3)
  await expect.poll(() => steps.locator('[data-helper]').evaluateAll(els => els.map(e => e.getAttribute('data-helper')))).toEqual(['done', 'failed', 'done'])
  await page.screenshot({ path: test.info().outputPath('helpers-settled-1440.png') })
})

test('a stop turns every helper still working to Stopped, and the steps row says the turn stopped', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await send(page)
  // Reduced motion: every part of a character rests.
  const face = line(page).locator('[data-helper="working"] svg[data-face]').first()
  await expect(face).toBeVisible()
  expect(await face.evaluate(e => [...e.querySelectorAll('*')].every(x => getComputedStyle(x).animationName === 'none'))).toBe(true)

  await page.locator('[data-composer]').getByRole('button', { name: 'Stop' }).click()
  const steps = log(page).locator('[data-answer]').last().locator('[data-steps]')
  await advanceUntil(page, async () => (await steps.count()) > 0, 'the steps row shows')
  await expect(steps.locator('[data-steps-label]')).toHaveText('Stopped · 3 helpers')
  await steps.locator('[data-steps-label]').click()
  await expect(steps.locator('[data-helper="working"]')).toHaveCount(0)
  await expect(steps.locator('[data-helper="stopped"]').first().locator('[data-helper-step]')).toHaveText('Stopped')
  await expect(steps.locator('[data-helper="stopped"]').first().getByRole('button', { name: /Try again/ })).toHaveCount(0)

  // Opened again after a reload, it still says it stopped.
  await page.reload()
  await advanceUntil(page, async () => (await steps.count()) > 0, 'the stored steps row shows')
  await expect(steps.locator('[data-steps-label]')).toHaveText('Stopped · 3 helpers')
  // Each keeps its character, and its row opens to its steps.
  const crew = await faces(steps.locator('[data-crew]'))
  expect(crew.slice(0, 2)).toEqual(['store stopped', 'talk stopped'])
  await steps.locator('[data-steps-label]').click()
  await expect(steps.locator('[data-helper]')).toHaveCount(3)
  expect(await faces(steps.locator('[data-helper]'))).toEqual(crew)
  await steps.locator('[data-helper]').first().getByRole('button').click()
  await expect(steps.locator('[data-helper]').first().locator('[data-helper-step-state]')).toContainText(['Reading orders in Shopify'])
})

// The rows with a working helper and one that didn't finish (its amber words and Try again) pass axe (WCAG 2.1 A and AA, as
// a11y.spec.ts scans the pages), in light and dark, on the clock paused until then.
for (const theme of ['light', 'dark'] as const) {
  test(`${theme}: the helper rows pass axe while one works and one didn't finish`, async ({ page }) => {
    await send(page, theme)
    const rows = line(page).locator('[data-helper]')
    await advanceUntil(page, async () => (await rows.nth(1).getAttribute('data-helper')) === 'failed', 'the second helper ends')
    // axe waits on timers of its own, which the paused clock would hold forever.
    await page.clock.resume()
    const { violations } = await new AxeBuilder({ page }).include('[role=log]').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
    expect(violations.map(v => `${v.id}: ${v.nodes.map(n => n.target.join(' ')).join(', ')}`)).toEqual([])
  })
}

// PR 3, what the demo agent does, in a browser (H4, H5, D8, M18). What it says is a unit test now
// (src/agent/mock-script.routines.test.ts: a question never makes a routine, how a schedule and a time are read, what is
// asked when there is none, the off-script answer and a seeded chat's own). What stays here needs the page: Regenerate
// updating the routine it made instead of adding a second, its take-back and the Undo, Try again after a failed answer, a
// suggestion chip asking its question, a routine card's Open landing on that routine, and the weekly report notification opening the chat that holds the report. Plus an
// unknown link saying so. Screenshots of each answer go to the report.
import { expect, fxFor, test } from './support/fx.js'
import { routeReady } from './support/clients/mock.js'
import type { Locator, Page } from '@playwright/test'
import { settleAnimations } from './support/settle-animations.js'
import { askFromToday as askAndOpen } from './support/today-ask.js'

async function start(page: Page, hash = '#/today') {
  await fxFor(page, undefined).seed({})
  await fxFor(page, undefined).open(hash)
}

const shot = async (page: Page, name: string) => { await settleAnimations(page); await page.screenshot({ path: test.info().outputPath(`${name}.png`) }) }
const side = (page: Page) => page.getByRole('complementary', { name: 'Sidebar' })
const log = (page: Page) => page.getByRole('log', { name: 'Conversation' })
const msgs = (page: Page) => log(page).locator('[data-chat-msg]')
const stop = (page: Page) => page.locator('[data-composer]').getByRole('button', { name: 'Stop', exact: true })
const routineCards = (page: Page) => log(page).getByText('Created routine')
/**
 * The Shopify sample questions an off-script answer offers as chips (src/state/sample-questions.ts), each with the first
 * sentence of its sample answer (sample-answers.json), written out: a spec reads no app module.
 */
const ANSWERS: Record<string, string> = {
  'What changed in sales this week against last week, and which products drove it?': 'Sales were $48,260 in the last 7 days, up 8.4% on the $44,520 the week before.',
  'Which products will sell out in the next 14 days at the current pace?': 'Two will.',
  'Which paid orders have waited longest to ship, and what are they worth?': "23 paid orders haven't shipped.",
  'How has average order value moved week by week over the last eight weeks?': 'Average order value rose from $76 to $84 over the last eight weeks.',
  "Which products haven't sold in the last 60 days, and how much stock do they hold?": "Four products haven't sold in 60 days.",
  'Which products were refunded most in the last 30 days, and what reasons did customers give?': 'The Trail Shell Jacket was refunded most: 27 times in the last 30 days, 19 of them in size M.',
}
const SHOPIFY_POOL = Object.keys(ANSWERS)
const suggestions = (answer: Locator) => answer.getByRole('button').filter({ hasText: new RegExp(`^(${SHOPIFY_POOL.map(q => q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})$`) })
/** Asks from Today and waits for the answer to finish. */
async function askFromToday(page: Page, q: string) {
  await askAndOpen(page, q)
  await expect(stop(page)).toBeVisible()
  await expect(stop(page)).toHaveCount(0, { timeout: 15_000 })
}
/** The routines a person made in chats, as the Routines page lists them. */
async function routineNames(page: Page) {
  await side(page).getByRole('button', { name: 'Routines' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Routines' })).toBeVisible()
  await routeReady(page)
  return page.locator('main').getByRole('button', { name: /^Actions for / }).count()
}
/** Picks a scenario in the demo switches (the demo has no stages since decision A13). */
async function demoTo(page: Page, pick: { scenario: string }) {
  await page.getByRole('button', { name: /^Demo switches:/ }).click()
  const demo = page.getByRole('dialog', { name: 'Demo switches' })
  await demo.getByRole('button', { name: pick.scenario, exact: true }).click()
  await page.getByRole('button', { name: 'Close demo switches' }).click()
  await expect(page.getByRole('button', { name: /^Demo switches:/ })).toHaveAttribute('aria-label', `Demo switches: ${pick.scenario}`)
}
/** Regenerates the newest answer that holds `text`, and waits for the new answer to finish. */
async function regenerate(page: Page, text: string) {
  const answer = msgs(page).filter({ hasText: text }).last()
  await answer.hover()
  await answer.getByRole('button', { name: 'Regenerate' }).click()
  await expect(stop(page)).toBeVisible()
  await expect(stop(page)).toHaveCount(0, { timeout: 15_000 })
}

test('Mock: a schedule and a time make exactly one routine, Regenerate updates it, and a schedule without a time asks for one', async ({ page }) => {
  await start(page, '#/routines')
  const before = await page.locator('main').getByRole('button', { name: /^Actions for / }).count()
  await side(page).getByRole('button', { name: 'Today' }).click()
  await askFromToday(page, 'Every Friday at 4pm, send me the refund totals')
  await expect(routineCards(page)).toHaveCount(1)
  await shot(page, 'mock-routine-made')

  // Regenerate: the new answer's routine replaces the old one, it isn't a second.
  const answer = msgs(page).filter({ hasText: 'Created routine' }).last()
  await answer.hover()
  await answer.getByRole('button', { name: 'Regenerate' }).click()
  await expect(stop(page)).toHaveCount(0, { timeout: 15_000 })
  await expect(routineCards(page)).toHaveCount(1)
  expect(await routineNames(page)).toBe(before + 1)

  // A schedule with no time: the agent asks what time and makes nothing.
  await side(page).getByRole('button', { name: 'Today' }).click()
  await askFromToday(page, 'Remind me every Friday to check the refund totals')
  await expect(routineCards(page)).toHaveCount(0)
  await expect(msgs(page).last()).toContainText('What time should it run?')
  await shot(page, 'mock-schedule-asks-for-time')
  expect(await routineNames(page)).toBe(before + 1)
})

test("Mock: a routine card's Open shows that routine's panel on Routines", async ({ page }) => {
  await start(page)
  await askFromToday(page, 'Every Friday at 4pm, send me the refund totals')
  const openIt = log(page).getByRole('button', { name: /^Open routine: / })
  const name = (await openIt.getAttribute('aria-label'))!.replace(/^Open routine: /, '')
  await openIt.click()
  await expect(page).toHaveURL(/#\/routines\/[^/]+$/)
  // The panel is modal, so the page under it is hidden from the accessibility tree while it shows on screen.
  await expect(page.getByRole('heading', { level: 1, name: 'Routines', includeHidden: true })).toBeVisible()
  await expect(page.getByRole('dialog', { name })).toBeVisible()
  // Taken once: closing returns to the list, and coming back to Routines opens no panel.
  await page.keyboard.press('Escape')
  await expect(page).toHaveURL(/#\/routines$/)
  await side(page).getByRole('button', { name: 'Today' }).click()
  await side(page).getByRole('button', { name: 'Routines' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Routines' })).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test("Mock: Regenerate takes back a routine the new answer doesn't make and its Undo brings it back; a skill is never taken back", async ({ page }) => {
  await page.clock.install()
  await start(page, '#/routines')
  const before = await page.locator('main').getByRole('button', { name: /^Actions for / }).count()
  const routine = page.locator('main').getByRole('button', { name: 'Actions for Check stock', exact: true })
  await side(page).getByRole('button', { name: 'Today' }).click()
  await askFromToday(page, 'Every morning at 6 check stock')
  await expect(routineCards(page)).toHaveCount(1)
  // Loading reads nothing yet, so it makes no routine: Regenerate there takes back the one this answer made, as a delete.
  await demoTo(page, { scenario: 'Loading' })
  await regenerate(page, 'Created routine')
  await expect(routineCards(page)).toHaveCount(0)
  // Held from here, so "Asking again" keeps its Undo while Routines is checked.
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 500))
  await demoTo(page, { scenario: 'Normal' })
  expect(await routineNames(page)).toBe(before)
  await expect(routine).toHaveCount(0)
  await page.locator('[data-toast]').filter({ hasText: 'Asking again' }).getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(routine).toHaveCount(1)
  expect(await page.locator('main').getByRole('button', { name: /^Actions for / }).count()).toBe(before + 1)
  await shot(page, 'mock-take-back-undone')
  await page.clock.resume()

  // A skill stays when the answer that made it is asked again and makes none (Loading reads nothing yet).
  await side(page).getByRole('button', { name: 'Today' }).click()
  await askFromToday(page, 'Make a skill that drafts the stock report')
  await expect(log(page).getByText("Done. I've saved that as a skill")).toBeVisible()
  await demoTo(page, { scenario: 'Loading' })
  // The turn's actions sit under its last part, the skill card.
  await regenerate(page, 'Created skill')
  await expect(log(page).getByText("Done. I've saved that as a skill")).toHaveCount(0)
  await demoTo(page, { scenario: 'Normal' })
  await side(page).getByRole('button', { name: 'Plugins' }).click()
  await page.locator('main').getByRole('radio', { name: 'Skills', exact: true }).click()
  await expect(page.locator('main').getByText('Drafts the stock report', { exact: true })).toBeVisible()
})

test('Mock: a failed answer keeps the routine the earlier one made, and Try again updates it instead of adding a second', async ({ page }) => {
  await start(page, '#/routines')
  const before = await page.locator('main').getByRole('button', { name: /^Actions for / }).count()
  await side(page).getByRole('button', { name: 'Today' }).click()
  await askFromToday(page, 'Every morning at 6 summarize refunds')
  await expect(routineCards(page)).toHaveCount(1)
  // Gorgias's login expired: asked again, the answer fails and the routine stays.
  await demoTo(page, { scenario: 'Tool disconnected' })
  await regenerate(page, 'Created routine')
  const retry = log(page).getByRole('button', { name: 'Try again' })
  await expect(retry).toBeVisible()
  await demoTo(page, { scenario: 'Normal' })
  await retry.click()
  await expect(stop(page)).toBeVisible()
  await expect(stop(page)).toHaveCount(0, { timeout: 15_000 })
  await expect(routineCards(page)).toHaveCount(1)
  await shot(page, 'mock-try-again-updates-routine')
  expect(await routineNames(page)).toBe(before + 1)
  await expect(page.locator('main').getByRole('button', { name: 'Actions for Summarize refunds', exact: true })).toHaveCount(1)
})

test('Mock: the off-script answer offers the suggested questions as chips, and a chip asks it', async ({ page }) => {
  await start(page)
  await askFromToday(page, 'What is the weather like in Lisbon?')
  // The chips are the sample questions (src/state/sample-questions.ts), turning by date, so the first one is read here.
  const chip = suggestions(msgs(page).last()).first()
  await expect(chip).toBeVisible()
  const question = (await chip.textContent())!
  await chip.click()
  await expect(msgs(page).filter({ hasText: question })).not.toHaveCount(0)
  await expect(stop(page)).toHaveCount(0, { timeout: 15_000 })
  // Each sample question has its own answer, never the off-script one again.
  expect(ANSWERS[question], `a chip that isn't a sample question: ${question}`).toBeDefined()
  await expect(msgs(page).last()).toContainText(ANSWERS[question]!)
  await expect(msgs(page).last()).not.toContainText("can't answer that from your tools yet")
  await shot(page, 'mock-off-script-chips')
})

test('Mock: the weekly report notification opens the chat that holds the report', async ({ page }) => {
  await start(page)
  await page.getByRole('button', { name: /^Notifications/ }).click()
  await page.getByRole('dialog', { name: 'Notifications' }).getByRole('button', { name: /weekly numbers report is ready/ }).click()
  await expect.poll(() => page.evaluate(() => location.hash)).toBe('#/routines/routine-weekly-numbers-report/runs/rc_weekly-numbers-report-0')
  const sheet = page.getByRole('dialog', { name: 'Weekly numbers report' })
  await expect(sheet.getByText('$61,840')).toBeVisible()
  // It opens the run's report; it doesn't ask a new question.
  await expect(sheet.getByRole('textbox')).toHaveCount(0)
  await expect(stop(page)).toHaveCount(0)
  await shot(page, 'mock-weekly-report-notification')
})

test('Links: First day picked with a sample chat open falls back quietly, with no "may have been deleted" notice', async ({ page }) => {
  await page.clock.install() // time keeps flowing; runFor adds app time on top, so no real sleep
  await start(page, '#/chats/refunds')
  await expect(msgs(page).first()).toBeVisible()
  await demoTo(page, { scenario: 'First day' })
  await expect.poll(() => page.evaluate(() => location.hash)).not.toContain('refunds')
  // The notice would show just after the fallback: give it the time before checking there is none.
  await page.clock.runFor(1000)
  await expect(page.getByRole('textbox', { name: 'Message Inhouse' })).toBeVisible() // the new chat First day falls back to is drawn, so no toast is a real absence
  await expect.poll(() => page.evaluate(() => location.hash)).toBe('#/chats/new')
  await expect(page.locator('[data-toast]').filter({ hasText: 'may have been deleted' })).toHaveCount(0)
})

test("Links: an unknown page, tool, settings tab or chat lands where it did and says so; #/chats doesn't", async ({ page }) => {
  await page.clock.install() // time keeps flowing; runFor adds app time on top, so no real sleep
  await start(page, '#/nope')
  await expect(page.getByRole('heading', { level: 1 })).toContainText('3 things need you today.')
  await expect(page.locator('[data-toast]').filter({ hasText: "That page doesn't exist. You're on Today." })).toBeVisible()
  await shot(page, 'links-unknown-page')

  await page.evaluate(() => { location.hash = '#/tools/bogus' })
  await expect(page.getByRole('radio', { name: 'Tools', exact: true, checked: true })).toBeVisible()
  await expect(page.locator('[data-toast]').filter({ hasText: "That page doesn't exist. You're on Tools." })).toBeVisible()

  await page.evaluate(() => { location.hash = '#/settings/bogus' })
  await expect(page.locator('[data-toast]').filter({ hasText: "That page doesn't exist. You're on General." })).toBeVisible()

  await page.evaluate(() => { location.hash = '#/chats/no-such-chat' })
  await expect(page.locator('[data-toast]').filter({ hasText: "That task isn't available. It may have been deleted." })).toBeVisible()
  await shot(page, 'links-unknown-chat')

  // A plain #/chats is the newest chat, not an error: the toasts so far are dismissed and no new one comes.
  const dismiss = page.locator('[data-toast]').getByRole('button', { name: 'Dismiss' })
  while (await dismiss.count()) await dismiss.first().click()
  await page.evaluate(() => { location.hash = '#/chats' })
  await expect(page.getByRole('log', { name: 'Conversation' })).toBeVisible()
  await page.clock.runFor(500)
  await expect(page.locator('[data-toast]')).toHaveCount(0)
})

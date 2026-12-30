// Answered questions and settled approvals fold into their turn's steps. It would fail if: an approval said No to,
// or allowed and sent (at once, with no Undo), stayed in the thread, or a question answered from the composer showed there; the
// card left before it settled; its turn's steps row didn't gain what was asked and how it ended; a reload showed the
// thread differently from live; the row didn't say how long the turn worked; or a folded approval's inputs couldn't be
// reached from its step.
import type { Locator, Page } from '@playwright/test'
import { expect, fxFor, test } from './support/fx.js'
import { askFromToday } from './support/today-ask.js'

const log = (page: Page) => page.getByRole('log', { name: 'Conversation' })
const cardOf = (page: Page, title: string) => log(page).locator('[data-action-card]').filter({ has: page.getByRole('heading', { name: title, exact: true }) })
/** The turn whose words include `text`, and its steps row. */
const rowOf = (page: Page, text: string) => log(page).locator('[data-answer]').filter({ hasText: text }).locator('[data-steps]')

async function start(page: Page, hash: string, width = 1440, theme: 'light' | 'dark' = 'light') {
  await page.setViewportSize({ width, height: 900 })
  await fxFor(page, undefined).seed({ scenario: 'Normal', theme })
  await page.goto('/?demo' + hash)
}

const WORKED = /^Worked for (\d+m )?\d+s$/

/** Opens a steps row and checks the folded card's two steps: what was asked, then how it ended. */
async function foldedIn(row: Locator, asked: string, outcome: string | RegExp) {
  await expect(row).toHaveAttribute('data-folded', 'true')
  await expect(row.locator('[data-steps-label]')).toHaveText(WORKED)
  const trigger = row.getByRole('button', { name: WORKED })
  if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click()
  const step = row.locator('[data-fold-card]').filter({ hasText: asked })
  await expect(step).toHaveCount(1)
  await expect(step.locator('[data-fold-outcome]')).toContainText(outcome)
}

const WHOLESALE = 'Add a tag to order 4512'
const WHOLESALE_TURN = "Order 4512 is Harbor & Pine's restock"
const POST = 'Post to #ops-alerts in Slack'
// The post's turn ends on this line (its first line, "Here's the post.", is a note folded into the steps row).
const POST_TURN = 'One more thing: should the Wholesale heads-up go out'

test('an approval said No to leaves the thread for its turn\'s steps at once, and a reload shows the same', async ({ page }) => {
  await start(page, '#/chats/order-tags')
  const card = cardOf(page, WHOLESALE)
  await expect(card.locator('[data-card-actions] button')).toHaveText(['Allow once', 'Always allow', 'Change something', 'No'])
  const firstRow = (await card.locator('[data-card-detail] li, [data-card-rows] li').first().innerText()).trim()
  await card.getByRole('button', { name: 'No', exact: true }).click()
  await expect(card).toHaveCount(0)
  // The keyboard isn't dropped on the page with the card: the composer has it (asking the chat's waiting question).
  await expect(page.locator('[data-composer] textarea')).toBeFocused()
  await foldedIn(rowOf(page, WHOLESALE_TURN), `Asked you to approve: ${WHOLESALE}`, 'You said no. Nothing went out.')
  await page.screenshot({ path: test.info().outputPath('fold-approval-1440.png') })

  await page.reload()
  await expect(log(page)).toContainText(WHOLESALE_TURN)
  await expect(cardOf(page, WHOLESALE)).toHaveCount(0)
  await foldedIn(rowOf(page, WHOLESALE_TURN), `Asked you to approve: ${WHOLESALE}`, 'You said no. Nothing went out.')
  // The cards still waiting stay where they came.
  await expect(cardOf(page, POST)).toBeVisible()

  // What it asked to do stays a click away: the card's own panel, every row, nothing to press.
  const details = rowOf(page, WHOLESALE_TURN).locator('[data-fold-card]').getByRole('button', { name: `Show details: ${WHOLESALE}` })
  await details.click()
  const panel = page.getByRole('dialog', { name: WHOLESALE })
  await expect(panel.getByRole('region', { name: 'All details' }).locator('li').first()).toBeVisible()
  // The row's lines one by one: its text runs together in the panel's list (no line breaks in its text content).
  for (const line of firstRow.split('\n').map(l => l.trim()).filter(Boolean)) await expect(panel.getByRole('region', { name: 'All details' })).toContainText(line)
  await expect(panel.locator('[data-sheet-actions]')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
  await expect(details).toBeFocused()
})

// It would fail if: the card's title took the keyboard's focus with nothing to show it, the card folded away under the
// keyboard and sent it to the composer, or a mouse click drew the ring too.
for (const theme of ['light', 'dark'] as const) {
  test(`${theme}: an approval answered with the keyboard keeps the focus on the card, with the app's ring, until the keyboard leaves it`, async ({ page }) => {
    await page.clock.install()
    await start(page, '#/chats/order-tags', 1440, theme)
    const card = cardOf(page, WHOLESALE)
    const title = card.getByRole('heading', { name: WHOLESALE })
    await expect(card.locator('[data-card-actions] button')).toHaveText(['Allow once', 'Always allow', 'Change something', 'No'])
    await card.getByRole('button', { name: 'Allow once', exact: true }).focus()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    await expect(card.getByRole('button', { name: 'No', exact: true })).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(card.locator('[data-card-outcome]')).toContainText('You said no. Nothing went out.')
    await expect(title).toBeFocused()
    const ring = await page.evaluate(() => { const probe = document.createElement('i'); probe.style.color = 'var(--ring)'; document.body.append(probe); const c = getComputedStyle(probe).color; probe.remove(); return c })
    await expect(title).toHaveCSS('outline-style', 'solid')
    await expect(title).toHaveCSS('outline-width', '2px')
    await expect(title).toHaveCSS('outline-color', ring)
    await page.screenshot({ path: test.info().outputPath(`card-keyboard-focus-${theme}.png`) })
    // Well past the beat a settled card folds after.
    await page.clock.runFor(5000)
    await expect(title).toBeFocused()
    // Past the card's own links, if it has any: the first stop outside it.
    // Asked of the page, not the card: the card may fold away the moment the keyboard leaves it.
    const keysOnCard = () => page.evaluate(() => document.activeElement?.closest('[data-action-card]') != null)
    for (let i = 0; i < 4 && await keysOnCard(); i++) await page.keyboard.press('Tab')
    expect(await keysOnCard()).toBe(false)
    await page.clock.runFor(1000)
    await expect(card).toHaveCount(0)
    await foldedIn(rowOf(page, WHOLESALE_TURN), `Asked you to approve: ${WHOLESALE}`, 'You said no. Nothing went out.')
  })
}

test('an approval answered with the mouse draws no ring on the card', async ({ page }) => {
  await page.clock.install()
  await start(page, '#/chats/order-tags')
  const card = cardOf(page, WHOLESALE)
  await expect(card.locator('[data-card-actions] button')).toHaveText(['Allow once', 'Always allow', 'Change something', 'No'])
  try {
    // Paused, so the card can't fold before its title is checked.
    await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 1000)
    await card.getByRole('button', { name: 'No', exact: true }).click()
    const title = card.getByRole('heading', { name: WHOLESALE })
    await expect(title).toBeFocused()
    await expect(title).toHaveCSS('outline-style', 'none')
  } finally {
    await page.clock.resume()
  }
})

test('an approval said No to in chat shows how it ended before it folds: struck, its words, then the steps row', async ({ page }) => {
  await page.clock.install()
  await start(page, '#/chats/order-tags')
  const card = cardOf(page, WHOLESALE)
  await expect(card.locator('[data-card-actions] button')).toHaveText(['Allow once', 'Always allow', 'Change something', 'No'])
  try {
    // Paused from here, so only runFor moves the app's time: the checks below can't race the beat.
    await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 1000)
    await card.getByRole('button', { name: 'No', exact: true }).click()
    // A second on, the card still shows its ending where it was asked (the fold waits the boards' beat).
    await page.clock.runFor(1000)
    await expect(card).toHaveCount(1)
    await expect(card).toHaveAttribute('data-struck')
    await expect(card.locator('[data-card-outcome]')).toContainText('You said no. Nothing went out.')
    await page.clock.runFor(2000)
    await expect(card).toHaveCount(0)
  } finally {
    // Running again before the fixtures tear down (the CSP guard waits for an animation frame).
    await page.clock.resume()
  }
  await foldedIn(rowOf(page, WHOLESALE_TURN), `Asked you to approve: ${WHOLESALE}`, 'You said no. Nothing went out.')
})

test('an approval allowed once in chat shows it went out before it folds: Done, then the steps row', async ({ page }) => {
  await page.clock.install()
  await start(page, '#/chats/order-tags')
  const card = cardOf(page, WHOLESALE)
  await expect(card.locator('[data-card-actions] button')).toHaveText(['Allow once', 'Always allow', 'Change something', 'No'])
  try {
    // Paused from here, so only runFor moves the app's time: the checks below can't race the beat.
    await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 1000)
    await card.getByRole('button', { name: 'Allow once', exact: true }).click()
    // The demo sends it a moment later: step the clock until the card says it went out.
    for (let t = 0; t < 8000; t += 250) {
      // A card that folds before it went out fails here, not on a wait for a card that's gone.
      await expect(card).toHaveCount(1)
      if (await card.getAttribute('data-sent')) break
      await page.clock.runFor(250)
    }
    await expect(card).toHaveAttribute('data-sent')
    await expect(card.locator('[data-card-kicker]')).toHaveText('Done')
    // Still in the thread for the beat after it went out, then folded.
    await page.clock.runFor(1000)
    await expect(card).toHaveCount(1)
    await page.clock.runFor(2000)
    await expect(card).toHaveCount(0)
  } finally {
    await page.clock.resume()
  }
  await foldedIn(rowOf(page, WHOLESALE_TURN), `Asked you to approve: ${WHOLESALE}`, /\S/)
})

test('an approval allowed goes out at once with no Undo, then folds once it is sent', async ({ page }) => {
  await start(page, '#/chats/order-tags', 1100)
  const card = cardOf(page, POST)
  await card.getByRole('button', { name: 'Allow once', exact: true }).click()
  await expect(card.getByRole('button', { name: /^Undo/ })).toHaveCount(0)
  await expect(card.getByRole('timer')).toHaveCount(0)
  // The card reads itself until it is sent, then leaves.
  await expect(card).toHaveCount(0, { timeout: 30_000 })
  await foldedIn(rowOf(page, POST_TURN), `Asked you to approve: ${POST}`, /\S/)
  await page.screenshot({ path: test.info().outputPath('fold-approval-sent-1100.png') })

  await page.reload()
  await expect(log(page)).toContainText(POST_TURN)
  await expect(cardOf(page, POST)).toHaveCount(0)
  await foldedIn(rowOf(page, POST_TURN), `Asked you to approve: ${POST}`, /\S/)
})

test('a question answered leaves the thread for its turn\'s steps with the answer, and a reload shows the same', async ({ page }) => {
  await start(page, '#/today')
  await askFromToday(page, 'Before you post the stock summary, ask me where it goes.', 'button')
  // While it waits, the composer asks it and the thread shows nothing of it.
  const question = page.locator('[data-composer] [data-composer-question]')
  await expect(question).toBeVisible({ timeout: 20_000 })
  await expect(log(page).locator('[data-question]')).toHaveCount(0)
  const asked = (await page.locator(`[id="${await question.getAttribute('aria-labelledby')}"]`).innerText()).trim()
  await question.getByRole('button', { name: 'Keep it in this task', exact: true }).click()
  await expect(question).toHaveCount(0)
  await expect(log(page).locator('[data-question]')).toHaveCount(0)
  // The answer resumes in the same run, and its reply folds the lead-in line into the steps: the row is the one with the
  // reply, once it's there.
  const reply = "Got it. I'll keep the stock summary here in this task."
  await expect(log(page)).toContainText(reply, { timeout: 20_000 })
  await foldedIn(rowOf(page, reply), `Asked you: ${asked}`, 'You answered: Keep it in this task')
  await page.screenshot({ path: test.info().outputPath('fold-question-1440.png') })

  await page.reload()
  await expect(log(page)).toContainText(reply)
  await expect(log(page).locator('[data-question]')).toHaveCount(0)
  await foldedIn(rowOf(page, reply), `Asked you: ${asked}`, 'You answered: Keep it in this task')
})

// The turn resumed by the answer has no steps row while it runs, then one with a new trace: what the reader had open is
// still open once the reply is in, with no second press.
test('steps left open before a question is answered are open again when the reply lands', async ({ page }) => {
  await start(page, '#/today')
  await askFromToday(page, 'Before you post the stock summary, ask me where it goes.', 'button')
  const question = page.locator('[data-composer] [data-composer-question]')
  await expect(question).toBeVisible({ timeout: 20_000 })
  const before = rowOf(page, 'Before I go ahead, I have one question for you.')
  const trigger = before.getByRole('button', { name: WORKED })
  await trigger.click()
  await expect(trigger).toHaveAttribute('aria-expanded', 'true')
  await question.getByRole('button', { name: 'Keep it in this task', exact: true }).click()
  const reply = "Got it. I'll keep the stock summary here in this task."
  await expect(log(page)).toContainText(reply, { timeout: 20_000 })
  const row = rowOf(page, reply)
  await expect(row.getByRole('button', { name: WORKED })).toHaveAttribute('aria-expanded', 'true')
  await expect(row.locator('[data-fold-outcome]')).toContainText('You answered: Keep it in this task')
})

// A card of several questions asks them one at a time in the composer and sends every answer together.
test('a card of several questions: one at a time with Back, every answer sent once, and the fold lists them in order', async ({ page }) => {
  await start(page, '#/today')
  await askFromToday(page, 'Ask me a few questions before you build the restock plan.', 'button')
  const question = page.locator('[data-composer] [data-composer-question]')
  await expect(question).toBeVisible({ timeout: 20_000 })
  const step = question.locator('[data-question-step]')
  await expect(step).toHaveText(' · Question 1 of 3')
  await question.getByRole('button', { name: 'Only the online store', exact: true }).click()
  await expect(step).toHaveText(' · Question 2 of 3')
  await question.getByRole('button', { name: 'Back', exact: true }).click()
  await expect(step).toHaveText(' · Question 1 of 3')
  await question.getByRole('button', { name: 'Every store', exact: true }).click()
  await question.getByRole('button', { name: 'Four weeks', exact: true }).click()
  await expect(step).toHaveText(' · Question 3 of 3')
  await page.screenshot({ path: test.info().outputPath('question-card-step-3-1440.png') })
  await question.getByRole('button', { name: 'A post in #ops-alerts', exact: true }).click()
  await expect(question).toHaveCount(0)
  // The answer resumes in the same run, so the lead-in before the card folds into the steps with it: the row is the
  // answer that holds the reply.
  const reply = "Got it. I'll build the restock plan the way you answered."
  await expect(log(page)).toContainText(reply, { timeout: 20_000 })
  const row = rowOf(page, reply)
  await foldedIn(row, 'Asked you: 3 questions, starting "Which stores should the restock plan cover?"', 'You answered: 1. Every store · 2. Four weeks · 3. A post in #ops-alerts')
})

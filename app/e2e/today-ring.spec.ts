// Today's ring of finding cards on a computer (the approved board, Final), on the demo's Busy morning: six findings across
// Shopify and Stripe in all three bands. It would fail if:
//  - the header lost its date, greeting, freshness line, Approvals line, money at stake (what the live cards lead with, with
//    how many of the cards it covers), progress ring or band dots, or they disagreed with the cards left;
//  - a card weren't the board's 400 x 388 slab on a 452px stage, side cards were reachable by keyboard or a screen
//    reader, or a card that wraps round swept across the front instead of going round the back;
//  - drag, the arrow keys, the arrows, a band dot or a click on a side card didn't bring the right card to the front;
//  - the low stock card's line wasn't there, or ran over the card's number, off its face or through its detail;
//  - a card with long facts clipped a value (a product's name with its code among them), cut its detail through a line or ran anything off its face, or a value too
//    long for its lines couldn't be read in full;
//  - a card didn't lead with the number for its problem and its words, read as one line, or led with a placeholder;
//  - the flip didn't show where the card came from, its rule and what the check saw, or focus was lost on the way;
//  - Tomorrow, Not a problem or Done didn't set the card aside with its own words and an Undo that brings it back, one
//    at a time, newest first;
//  - Not a problem set a card aside without asking why, saved a rule nobody confirmed, or its Undo left the rule behind;
//  - what a rule left out of the check had no line on Today, or its rule wasn't a press from it;
//  - a handled card couldn't be found in Handled today with how it was handled, or brought back from there;
//  - Ask Inhouse sent at once instead of attaching the card and its short question to the composer, the open composer
//    overlapped the ring, or a send stayed on Today instead of opening the task it started;
//  - a tool the check couldn't read had no amber notice naming it, or its cards still showed;
//  - the last card set aside left an empty ring instead of handing over, or remounted the composer;
//  - reduced motion still turned, tilted or slid anything.
// The strings are the sample data's (src/agent/sample-data/today-scenes.json), written out: a spec reads no app module.
// The shots go to the run's artifacts for a side-by-side with the board.
import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { expect, test, type Fx } from './support/fx.js'
import { atRest, fontsReady } from './states.js'
import { bandDots, dock, frontCard, ringCards, setAsideOnToday, turnTo } from './support/today-ring.js'

/** The card's flip button: it names every tool behind the card. */
const HOW = /^How I found this/
const DISPUTE = 'A chargeback is due in 2 days'
/** The dispute card's one short question, which its Ask Inhouse puts in the composer. */
const DISPUTE_ASK = 'Help me answer the chargeback on #1042 before Nov 18.'
const UNSHIPPED = 'Paid orders still not shipped'
const NEGATIVE = 'A product has negative stock'
const RETURNS = 'Returns open with no progress'
const REFUNDS = 'Refunds doubled on one product'
const RUNOUT = 'Canvas Day Pack runs out Nov 20'
/** The ring's order: now, then today. */
const RING = [DISPUTE, UNSHIPPED, NEGATIVE, RETURNS, REFUNDS, RUNOUT]

async function open(page: Page, fx: Fx, theme: 'dark' | 'light' = 'dark', scenario = 'Busy morning') {
  await fx.seed({ scenario, theme, demo: { ambient: 'Off' } })
  await page.goto('/?demo#/today')
  await expect(frontCard(page)).toBeVisible()
  await fontsReady(page)
  await atRest(page)
}
const h1 = (page: Page) => page.getByRole('heading', { level: 1 })
const hint = (page: Page) => page.locator('[data-ring-hint]')
const stage = (page: Page) => page.getByLabel('Findings ring. Use the left and right arrow keys to turn it.')
const composer = (page: Page) => page.locator('[data-composer]')
const field = (page: Page) => page.getByRole('textbox', { name: 'Ask Inhouse' })
const shot = async (page: Page, name: string) => { await atRest(page); await page.screenshot({ path: test.info().outputPath(`${name}.png`) }) }
const box = async (page: Page, sel: string) => (await page.locator(sel).first().boundingBox())!

test('dark: the board at 1440 x 900: the header, the ring, the dock and its line', async ({ fx, page }) => {
  await open(page, fx)
  await expect(page.locator('[data-today-date]')).toHaveText(/^(Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day, [A-Z][a-z]+ \d{1,2}$/)
  await expect(h1(page)).toHaveText(/^Good (morning|afternoon|evening), Sam\.6 things need you today\.$/)
  await expect(page.locator('[data-check-line]')).toHaveText(/^Checked 7:30\sAM\. Next at 11:30\sAM\.$/)
  // A dot per check of the day: one done, three to come.
  expect(await page.locator('[data-check-dots] [data-check]').evaluateAll(els => els.map(e => e.getAttribute('data-check')))).toEqual(['run', 'next', 'next', 'next'])
  // The switch: everything to do, nothing handled yet.
  await expect(page.getByRole('tab', { name: /^To do/ })).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('tab', { name: /^To do/ })).toHaveText('To do6')
  await expect(page.getByRole('tab', { name: /^Handled today/ })).toBeDisabled()
  await expect(page.locator('[data-approvals-line]')).toContainText('waiting for you')
  await expect(page.locator('[data-today-stake]')).toHaveText('$2,036.94')
  await expect(page.locator('[data-today-side]')).toContainText('at stake in 3 of 6')
  await expect(page.getByRole('img', { name: '0 of 6 handled today' })).toContainText('0/6')
  await expect(bandDots(page)).toContainText('Now')
  await expect(bandDots(page)).toContainText('Today')
  await expect(bandDots(page).getByRole('button')).toHaveCount(6)
  // The old small "Today" title is gone from the top bar.
  await expect(page.getByRole('banner').locator('[data-topbar-title]')).toHaveText('')

  // One card in front, the board's size, centred; the rest round the ring, out of reach of the keyboard and a screen reader.
  await expect(ringCards(page)).toHaveCount(6)
  await expect(frontCard(page)).toHaveAttribute('aria-label', DISPUTE)
  await expect(page.getByRole('main').getByRole('article')).toHaveCount(1)
  const card = (await frontCard(page).boundingBox())!
  expect(Math.round(card.width)).toBe(400)
  expect(Math.round(card.height)).toBe(388)
  const main = (await page.getByRole('main').boundingBox())!
  expect(Math.abs(card.x + card.width / 2 - (main.x + main.width / 2))).toBeLessThan(1)
  await expect.poll(async () => Math.round((await stage(page).boundingBox())?.height ?? -1)).toBe(452)
  for (const side of await page.locator('main [data-finding]:not([data-front])').all()) await expect(side).toHaveAttribute('aria-hidden', 'true')
  for (const b of await page.locator('main [data-finding]:not([data-front]) button').all()) await expect(b).toHaveAttribute('tabindex', '-1')

  // The front card, top to bottom.
  const front = frontCard(page).locator('[data-ring-front-face]')
  for (const text of ['Now', 'Money', 'How I found this', 'Order', '#1042', 'Not received', 'Reply by', 'Nov 18', '$189.00', 'Closes in 2 days', 'Send the tracking proof for #1042 before Nov 18.'])
    await expect(front).toContainText(text)
  // Each card leads with the number for its own problem and the words for it, as one line.
  for (const [id, lead] of [['dispute', '$189.00 at stake'], ['unshipped', '$1,235.94 at stake'], ['negative', '4 units short'], ['openreturns', '11 returns waiting'], ['refunds', '$612.00 refunded in 24 hours'], ['runout', '4 days of stock left']])
    await expect(page.locator(`main [data-finding="${id}"] [data-card-lead]`)).toHaveText(lead)
  await expect(hint(page)).toHaveText('1 of 6. Drag to spin, or use the arrow keys.')
  await expect(hint(page)).toHaveAttribute('aria-live', 'polite')

  // Nothing overlaps: the header over the card, the dock over the composer.
  await expect.poll(async () => (await box(page, '[data-today-header]')).y + (await box(page, '[data-today-header]')).height).toBeLessThanOrEqual(card.y)
  const actions = await dock(page).boundingBox()
  expect(actions!.y + actions!.height).toBeLessThanOrEqual((await composer(page).boundingBox())!.y)
  await shot(page, 'today-ring-dark')
})

test('Turning: the arrow keys, the arrows, a band dot, a side card and a drag; a card that wraps goes round the back', async ({ fx, page }) => {
  await open(page, fx)
  await stage(page).focus()
  await page.keyboard.press('ArrowRight')
  await expect(frontCard(page)).toHaveAttribute('aria-label', UNSHIPPED)
  await expect(hint(page)).toHaveText('2 of 6. Drag to spin, or use the arrow keys.')
  await page.keyboard.press('ArrowLeft')
  // Back past the first card wraps to the last: the card three to the right goes on round the back, never across the front.
  const refundsAt = () => page.locator('[data-finding="refunds"]').evaluate(el => (el as HTMLElement).style.getPropertyValue('--card-angle'))
  expect(await refundsAt()).toBe('120deg')
  await page.keyboard.press('ArrowLeft')
  await expect(frontCard(page)).toHaveAttribute('aria-label', RUNOUT)
  await expect(hint(page)).toHaveText('6 of 6. Nothing changes until you approve it.')
  expect(await refundsAt()).toBe('240deg')

  await page.getByRole('button', { name: 'Turn on' }).click()
  await expect(frontCard(page)).toHaveAttribute('aria-label', DISPUTE)
  await page.getByRole('button', { name: 'Turn back' }).click()
  await expect(frontCard(page)).toHaveAttribute('aria-label', RUNOUT)

  await bandDots(page).getByRole('button', { name: RETURNS, exact: true }).click()
  await expect(frontCard(page)).toHaveAttribute('aria-label', RETURNS)
  await expect(bandDots(page).getByRole('button', { name: RETURNS, exact: true })).toHaveAttribute('aria-current', 'true')

  // A side card is one click (by its own hidden button) to the front.
  await page.locator(`button[aria-label="Turn to: ${REFUNDS}"]`).click()
  await expect(frontCard(page)).toHaveAttribute('aria-label', REFUNDS)

  // A drag of about 260px to the left turns the ring on by one card (0.18° a px, snapped on release); the click the
  // release makes isn't a click on the card under it.
  await atRest(page)
  const s = (await stage(page).boundingBox())!
  await page.mouse.move(s.x + s.width / 2 + 130, s.y + 200)
  await page.mouse.down()
  await page.mouse.move(s.x + s.width / 2 - 30, s.y + 200, { steps: 8 })
  await page.mouse.move(s.x + s.width / 2 - 130, s.y + 200, { steps: 8 })
  await page.mouse.up()
  await expect(frontCard(page)).toHaveAttribute('aria-label', RETURNS)
})

test('The flip: where the card came from, the rule, what the check saw, and focus kept on the way there and back', async ({ fx, page }) => {
  await open(page, fx)
  await frontCard(page).getByRole('button', { name: HOW }).focus()
  await page.keyboard.press('Enter')
  const back = page.locator('[data-ring-back]')
  await expect(back.getByRole('button', { name: 'Back to the card' })).toBeFocused()
  for (const text of ['How I found this', 'Stripe · Disputes', 'Read 3 open disputes', 'The rule: open disputes with a reply due in the next 7 days.', 'Opened', 'Nov 4', 'Reply due', 'Nov 18, 11:59 PM', 'Carrier status', 'Delivered Oct 31', 'First found yesterday.', 'Read only, nothing was changed.'])
    await expect(back).toContainText(text)
  // The check's report for everyone, its steps for an admin.
  await expect(back.getByRole('link', { name: 'Open check report' })).toHaveAttribute('href', /^#\/routines\/routine-morning-check\/runs\//)
  await expect(back.getByRole('button', { name: 'Steps' })).toBeVisible()
  await shot(page, 'today-ring-back')
  await page.keyboard.press('Enter')
  await expect(frontCard(page).getByRole('button', { name: HOW })).toBeFocused()

  // The same on a card that isn't the first: focus stays on that card both ways, never on a hidden side card.
  await page.getByRole('button', { name: 'Turn on' }).click()
  await page.getByRole('button', { name: 'Turn on' }).click()
  await expect(frontCard(page)).toHaveAttribute('aria-label', NEGATIVE)
  await frontCard(page).getByRole('button', { name: HOW }).focus()
  await page.keyboard.press('Enter')
  await expect(frontCard(page).locator('[data-ring-back]').getByRole('button', { name: 'Back to the card' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(frontCard(page).getByRole('button', { name: HOW })).toBeFocused()

  // A turn with the stage focused unflips the card and leaves focus on the stage, so the keys keep turning it.
  await frontCard(page).getByRole('button', { name: HOW }).click()
  await stage(page).focus()
  await page.keyboard.press('ArrowRight')
  // The refunds card leads its band: the 7:30 check found it, after the others.
  await expect(frontCard(page)).toHaveAttribute('aria-label', REFUNDS)
  await expect(stage(page)).toBeFocused()
  await expect(page.locator('main [data-ring-back]')).toHaveAttribute('aria-hidden', 'true')
})

test('The dock: Done, Tomorrow and Not a problem set the card aside with their own words, and Undo brings it back', async ({ fx, page }) => {
  await open(page, fx)
  const undo = hint(page).getByRole('button', { name: 'Undo', exact: true })
  await dock(page).getByRole('button', { name: 'Done', exact: true }).click()
  await expect(hint(page)).toContainText(`Done: ${DISPUTE}.`)
  await expect(frontCard(page)).toHaveAttribute('aria-label', UNSHIPPED)
  await expect(h1(page)).toContainText('5 things need you today.')
  await expect(page.getByRole('img', { name: '1 of 6 handled today' })).toBeVisible()
  await expect(page.locator('[data-today-stake]')).toHaveText('$1,847.94')
  await expect(bandDots(page).getByRole('button', { name: `${DISPUTE}, done. Open Handled today`, exact: true })).toBeEnabled()
  await shot(page, 'today-ring-done')
  await undo.click()
  await expect(frontCard(page)).toHaveAttribute('aria-label', DISPUTE)
  await expect(h1(page)).toContainText('6 things need you today.')
  await expect(page.getByRole('img', { name: '0 of 6 handled today' })).toBeVisible()
  await expect(hint(page)).toHaveText('1 of 6. Drag to spin, or use the arrow keys.')

  for (const [action, words] of [['Tomorrow', 'Back tomorrow'], ['Not a problem', 'Not a problem']] as const) {
    await setAsideOnToday(page, NEGATIVE, action)
    await expect(hint(page)).toContainText(`${words}: ${NEGATIVE}.`)
    await undo.click()
    await expect(frontCard(page)).toHaveAttribute('aria-label', NEGATIVE)
  }

  // Done is kept: Activity lists it.
  await setAsideOnToday(page, REFUNDS, 'Done')
  await page.evaluate(() => { location.hash = '#/activity' })
  await expect(page.getByRole('main')).toContainText(`Done: ${REFUNDS}`)
})

test('Not a problem asks why: a reason becomes a rule once its sentence is confirmed, and Undo takes both back', async ({ fx, page }) => {
  await open(page, fx)
  await turnTo(page, UNSHIPPED)
  const card = frontCard(page)
  const notAProblem = dock(page).getByRole('button', { name: 'Not a problem', exact: true })
  await notAProblem.click()
  await expect(notAProblem).toHaveAttribute('aria-pressed', 'true')
  await expect(card.getByRole('heading', { name: "Why isn't this a problem?" })).toBeFocused()
  await expect(card.locator('[data-reason]')).toHaveText(["They're preorders", 'The customer asked us to wait', 'They ship straight from the supplier'])
  await shot(page, 'not-a-problem-why')
  // Pressing it again turns the card back, and nothing was set aside.
  await notAProblem.click()
  await expect(notAProblem).toHaveAttribute('aria-pressed', 'false')
  await expect(ringCards(page)).toHaveCount(6)

  // A person's own words are kept only as the sentence they confirm.
  await notAProblem.click()
  await card.getByRole('textbox', { name: 'Your own words' }).fill('the customer is a friend')
  await page.keyboard.press('Enter')
  await expect(card.getByRole('heading', { name: 'Leave these out from now on?' })).toBeFocused()
  await expect(card.locator('[data-rule-sentence]')).toHaveText('Ignore late orders like this: “the customer is a friend”.')
  await shot(page, 'not-a-problem-rule')
  await card.getByRole('button', { name: 'Back', exact: true }).click()

  await card.getByRole('button', { name: 'The customer asked us to wait' }).click()
  await expect(card.locator('[data-rule-sentence]')).toHaveText('Ignore orders a customer asked us to hold in late orders.')
  await card.getByRole('button', { name: 'Save the rule' }).click()
  await expect(ringCards(page)).toHaveCount(5)
  await expect(hint(page)).toContainText('Rule saved.')
  await hint(page).getByRole('button', { name: 'See the rules' }).click()
  const rules = page.getByRole('dialog', { name: 'Rules for the check' })
  const mine = rules.locator('[data-check-rule]').filter({ hasText: 'Ignore orders a customer asked us to hold in late orders' })
  await expect(mine).toContainText('Sam')
  await page.keyboard.press('Escape')
  await expect(rules).toHaveCount(0)

  await hint(page).getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(frontCard(page)).toHaveAttribute('aria-label', UNSHIPPED)
  await page.evaluate(() => { location.hash = '#/routines' })
  await page.getByRole('button', { name: 'Morning check', exact: true }).click()
  await page.locator('[data-check-rules]').click()
  await expect(rules.locator('[data-check-rule]')).toHaveCount(3)
  await expect(mine).toHaveCount(0)
})

for (const theme of ['dark', 'light'] as const) {
  test(`${theme}: what a rule left out has its line under the cards, a press from the rule, which can be removed and put back`, async ({ fx, page }) => {
    await open(page, fx, theme, 'Normal')
    await page.getByRole('main').getByRole('button', { name: 'Left out by your rule: 2 late orders' }).click()
    const rules = page.getByRole('dialog', { name: 'Rules for the check' })
    const row = rules.locator('[data-check-rule]').filter({ hasText: 'Ignore preorders in late orders' })
    await expect(row).toContainText('Left out 2 late orders at the last check')
    await shot(page, `check-rules-${theme}`)
    const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
    expect(violations.map(x => `${x.id}: ${x.nodes.map(n => n.target.join(' ')).join(', ')}`)).toEqual([])
    await row.getByRole('button', { name: 'Remove: Ignore preorders in late orders' }).click()
    await expect(row).toHaveAttribute('data-check-rule', 'removed')
    await expect(row).toContainText('stops using it.')
    await row.getByRole('button', { name: 'Undo: Ignore preorders in late orders' }).click()
    await expect(row).toHaveAttribute('data-check-rule', 'open')
  })
}

test('Ask Inhouse attaches the card to the composer and the ring makes room; nothing is sent until the person sends it', async ({ fx, page }) => {
  await open(page, fx)
  await dock(page).getByRole('button', { name: 'Ask Inhouse', exact: true }).click()
  await expect(composer(page).locator('[data-composer-about]')).toContainText(`About: ${DISPUTE}`)
  await expect(field(page)).toBeFocused()
  // The card's one short question, from its start: the card's facts go with it as the quote, not in the field.
  await expect(field(page)).toHaveValue(DISPUTE_ASK)
  // The field grows as the composer opens, so it can sit a pixel down for a frame before it settles at its start.
  await expect.poll(() => field(page).evaluate(el => el.scrollTop)).toBe(0)
  await expect(dock(page).getByRole('button', { name: 'In the composer', exact: true })).toBeVisible()
  await expect(page).toHaveURL(/#\/today$/)
  // The ring lifts and shrinks a little, the line under it folds away, and nothing overlaps the open composer.
  await atRest(page)
  expect(await stage(page).evaluate(el => getComputedStyle(el.parentElement!).scale)).toBe('0.94')
  await expect.poll(async () => Math.round((await hint(page).boundingBox())?.height ?? -1)).toBe(0)
  const actions = (await dock(page).boundingBox())!
  expect(actions.y + actions.height).toBeLessThanOrEqual((await composer(page).boundingBox())!.y)
  await shot(page, 'today-ring-ask')

  // Asking again takes the card back out.
  await dock(page).getByRole('button', { name: 'In the composer', exact: true }).click()
  await expect(composer(page).locator('[data-composer-about]')).toHaveCount(0)
  await expect(field(page)).toHaveValue('')

  // Sent: the task it started opens, listed in Recent tasks, with the question and the card's facts as its quote.
  await dock(page).getByRole('button', { name: 'Ask Inhouse', exact: true }).click()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/#\/chats\/(?!new$|all$)[^/]+$/)
  await expect(page.getByRole('group', { name: 'Recent tasks' }).locator('[data-chat-row]').filter({ hasText: /chargeback/i })).toHaveCount(1)
  const log = page.getByRole('log', { name: 'Conversation' })
  await expect(log.locator('[data-chat-msg]:not([data-answer])').filter({ hasText: DISPUTE_ASK })).toHaveCount(1)
  await expect(log).toContainText(DISPUTE)
})

test('An unsent Ask Inhouse card returns after Approvals with its chip and question, and sending it handles the card', async ({ fx, page }) => {
  await open(page, fx)
  const chip = composer(page).locator('[data-composer-about]')
  await dock(page).getByRole('button', { name: 'Ask Inhouse', exact: true }).click()
  await expect(chip).toContainText(`About: ${DISPUTE}`)
  await expect(field(page)).toHaveValue(DISPUTE_ASK)
  await expect(field(page)).toBeFocused()

  // Leave Today and come back: the card, its question and its facts are still here, without focus.
  const nav = page.getByRole('navigation', { name: 'Main' })
  await nav.getByRole('button', { name: /^Approvals/ }).click()
  await expect(page).toHaveURL(/#\/approvals$/)
  await nav.getByRole('button', { name: 'Today', exact: true }).click()
  await expect(page).toHaveURL(/#\/today$/)
  await expect(composer(page)).toHaveAttribute('data-composer-flex', 'open')
  await expect(chip).toContainText(`About: ${DISPUTE}`)
  await expect(field(page)).toHaveValue(DISPUTE_ASK)
  await expect(field(page)).not.toBeFocused()
  await expect(page.getByRole('img', { name: '0 of 6 handled today' })).toBeVisible()

  // Sending it starts the task with the card's facts as the quote, and marks the card handled.
  await composer(page).getByRole('button', { name: 'Send' }).click()
  await expect(page).toHaveURL(/#\/chats\/(?!new$|all$)[^/]+$/)
  const task = page.url()
  const log = page.getByRole('log', { name: 'Conversation' })
  await expect(log.locator('[data-chat-msg]:not([data-answer])').filter({ hasText: DISPUTE_ASK })).toHaveCount(1)
  await expect(log).toContainText(DISPUTE)
  await nav.getByRole('button', { name: 'Today', exact: true }).click()
  await expect(ringCards(page)).toHaveCount(5)
  await expect(hint(page)).toContainText(`Asked Inhouse: ${DISPUTE}.`)
  await page.getByRole('tab', { name: /^Handled today/ }).click()
  await expect(frontCard(page).locator('[data-band-chip]')).toHaveText('Asked Inhouse')
  await dock(page).getByRole('button', { name: 'Open task' }).click()
  await expect(page).toHaveURL(task)
})

test('Removing an Ask Inhouse card after visiting a task leaves the card to do', async ({ fx, page }) => {
  await open(page, fx)
  const chip = composer(page).locator('[data-composer-about]')
  const nav = page.getByRole('navigation', { name: 'Main' })
  await dock(page).getByRole('button', { name: 'Ask Inhouse', exact: true }).click()
  await expect(chip).toContainText(`About: ${DISPUTE}`)
  await expect(field(page)).toHaveValue(DISPUTE_ASK)

  // Visit a task and come back: the attached card is still in the composer.
  await page.getByRole('complementary', { name: 'Sidebar' }).getByRole('group', { name: 'Recent tasks' }).locator('[data-chat-row]').first().click()
  await expect(page).toHaveURL(/#\/chats\/(?!new$|all$)[^/]+$/)
  await nav.getByRole('button', { name: 'Today', exact: true }).click()
  await expect(page).toHaveURL(/#\/today$/)
  await expect(chip).toContainText(`About: ${DISPUTE}`)
  await expect(field(page)).toHaveValue(DISPUTE_ASK)

  // Removing the chip only drops the card: it is still to do, never marked asked in that task.
  await chip.getByRole('button', { name: 'Remove the card from this question' }).click()
  await expect(chip).toHaveCount(0)
  await expect(field(page)).toHaveValue('')
  await expect(page.getByRole('tab', { name: /^Handled today/ })).toBeDisabled()
  await expect(page.getByRole('tab', { name: /^To do/ })).toHaveText('To do6')
  await expect(frontCard(page)).toHaveAttribute('aria-label', DISPUTE)
  await expect(page.getByRole('img', { name: '0 of 6 handled today' })).toBeVisible()
})

test("dark: partly checked: the amber notice names the tool it couldn't read, and its cards are gone", async ({ fx, page }) => {
  await open(page, fx, 'dark', 'Partly checked')
  const notice = page.locator('[data-tool-notice=stripe]')
  await expect(notice.getByRole('status')).toHaveText(/^Stripe wasn't read at \d{1,2}:\d\d\s[AP]M, so payment checks were skipped\.$/)
  // The check's own line stays: the rest of it ran.
  await expect(page.locator('[data-check-line]')).toHaveText(/^Checked 7:30\sAM\. Next at 11:30\sAM\.$/)
  await expect(ringCards(page)).toHaveCount(5)
  await expect(h1(page)).toContainText('5 things need you today.')
  await expect(page.locator('[data-today-stake]')).toHaveText('$1,847.94')
  await expect(page.locator('main [data-finding="dispute"]')).toHaveCount(0)
  await shot(page, 'today-ring-partly-dark')
  await notice.getByRole('button', { name: 'Check again' }).click()
  await expect(page.locator('[data-toast]').filter({ hasText: 'The morning check is running now' })).toBeVisible()
})

test('The last card set aside hands over to the scene, with the same composer', async ({ fx, page }) => {
  await open(page, fx)
  await page.evaluate(() => { (window as unknown as { composerEl: Element | null }).composerEl = document.querySelector('[data-composer]') })
  for (const title of RING) await setAsideOnToday(page, title, 'Done')
  await expect(page.locator('[data-ring-stage]')).toHaveCount(0)
  await expect(page.locator('[data-scene=handled]')).toBeVisible()
  expect(await page.evaluate(() => (window as unknown as { composerEl: Element | null }).composerEl === document.querySelector('[data-composer]')), 'the same composer').toBe(true)
})

test('What a later check changed: NEW and MOVED UP on the card, when it was found, and every tool behind it', async ({ fx, page }) => {
  await open(page, fx)
  await turnTo(page, UNSHIPPED)
  const front = frontCard(page).locator('[data-ring-front-face]')
  await expect(front.locator('[data-fresh=up]')).toContainText('Moved Up')
  await expect(front.getByRole('button', { name: 'How I found this, from Shopify and ShipBob', exact: true })).toBeVisible()
  await turnTo(page, REFUNDS)
  await expect(front.locator('[data-fresh=new]')).toContainText('New')
  await front.locator('[data-fresh=new]').hover()
  await expect(page.getByRole('tooltip')).toHaveText(/^New since the 7:30\sAM check$/)
  await expect(front.locator('[data-clock]')).toHaveText(/Found at 7:30\sAM$/)
  await front.getByRole('button', { name: 'How I found this, from Shopify, Loop and Gorgias', exact: true }).click()
  const back = page.locator('[data-ring-back]')
  await expect(back.locator('[data-source-row]')).toHaveCount(3)
  // A card read across tools shows its found rows on the back too.
  await expect(back.locator('dl')).toHaveCount(1)
  await expect(back.locator('[data-found-line]')).toHaveText(/^First found at the 7:30\sAM check\. Read only, nothing was changed\.$/)
  await shot(page, 'today-ring-sources')
})

test('Undo walks back through the visit, newest first, from its button and from the keyboard, after the composer opened too', async ({ fx, page }) => {
  await open(page, fx)
  const undo = hint(page).getByRole('button', { name: 'Undo', exact: true })
  for (const title of [DISPUTE, UNSHIPPED, NEGATIVE]) await setAsideOnToday(page, title, 'Done')
  await expect(hint(page)).toContainText(`Done: ${NEGATIVE}.`)
  await expect(hint(page).locator('[data-undo-count]')).toHaveText(/^· 3 to undo, or press (⌘Z|Ctrl\+Z)$/)
  // Opening the composer, and leaving it, keeps the history.
  await field(page).click()
  // While typing, the keys are the field's own.
  await page.keyboard.press('ControlOrMeta+z')
  await page.keyboard.press('Escape')
  await page.locator('h1').click()
  await expect(hint(page).locator('[data-undo-count]')).toContainText('3 to undo')
  await undo.click()
  await expect(frontCard(page)).toHaveAttribute('aria-label', NEGATIVE)
  await expect(hint(page)).toContainText(`Done: ${UNSHIPPED}.`)
  await page.keyboard.press('ControlOrMeta+z')
  await expect(frontCard(page)).toHaveAttribute('aria-label', UNSHIPPED)
  await expect(hint(page).locator('[data-undo-count]')).toHaveCount(0)
  await page.keyboard.press('ControlOrMeta+z')
  await expect(ringCards(page)).toHaveCount(6)
  await expect(hint(page)).toHaveText('1 of 6. Drag to spin, or use the arrow keys.')
})

test('Handled today: the switch by keyboard, the stamps, Bring back to To do, and a band dot that opens it on its card', async ({ fx, page }) => {
  await open(page, fx)
  await setAsideOnToday(page, DISPUTE, 'Done')
  await setAsideOnToday(page, NEGATIVE, 'Tomorrow')
  await setAsideOnToday(page, REFUNDS, 'Not a problem')
  const [todo, handled] = [page.getByRole('tab', { name: /^To do/ }), page.getByRole('tab', { name: /^Handled today/ })]
  await expect(handled).toHaveText('Handled today3')
  await todo.focus()
  await page.keyboard.press('ArrowRight')
  await expect(handled).toBeFocused()
  await expect(handled).toHaveAttribute('aria-selected', 'true')
  // Newest first.
  await expect(ringCards(page)).toHaveCount(3)
  await expect(frontCard(page)).toHaveAttribute('aria-label', REFUNDS)
  await expect(frontCard(page).locator('[data-band-chip]')).toHaveText('Not a problem')
  // Found by a later check, but handled: no NEW beside the stamp, so the area still fits.
  await expect(page.locator('main [data-fresh]')).toHaveCount(0)
  await expect(dock(page).locator('[data-dock-note]')).toHaveText(/^Not a problem at \d{1,2}:\d\d\s[AP]M$/)
  await expect(hint(page)).toHaveText('1 of 3 handled. Bring any of them back to To do.')
  await shot(page, 'today-ring-handled')
  // Bringing one back stays here, on the next card.
  await dock(page).getByRole('button', { name: 'Bring back to To do' }).click()
  await expect(ringCards(page)).toHaveCount(2)
  await expect(frontCard(page)).toHaveAttribute('aria-label', NEGATIVE)
  await expect(frontCard(page).locator('[data-band-chip]')).toHaveText('Back Tomorrow')

  await page.getByRole('tablist', { name: "Today's cards" }).getByRole('tab', { selected: true }).focus()
  await page.keyboard.press('ArrowLeft')
  await expect(todo).toHaveAttribute('aria-selected', 'true')
  await expect(ringCards(page)).toHaveCount(4)
  await bandDots(page).getByRole('button', { name: `${DISPUTE}, done. Open Handled today`, exact: true }).click()
  await expect(frontCard(page)).toHaveAttribute('aria-label', DISPUTE)
  await expect(frontCard(page).locator('[data-band-chip]')).toHaveText('Done')
  // The last one back returns to To do.
  await dock(page).getByRole('button', { name: 'Bring back to To do' }).click()
  await dock(page).getByRole('button', { name: 'Bring back to To do' }).click()
  await expect(todo).toHaveAttribute('aria-selected', 'true')
  await expect(handled).toBeDisabled()
  await expect(ringCards(page)).toHaveCount(6)
})

test('Reduced motion: nothing in the ring, its dock or its line slides or turns', async ({ fx, page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await open(page, fx)
  const moving = await page.locator('main').evaluate(el => [...el.querySelectorAll('[data-ring-stage] *, [data-ring-stage], [data-ring-hint]'), el.querySelector('[data-ring-stage]')!.parentElement!]
    .filter(e => getComputedStyle(e).transitionDuration.split(',').some(x => parseFloat(x) > 0.001) && getComputedStyle(e).transitionProperty !== 'none')
    .map(e => `${e.tagName.toLowerCase()}.${e.className}: ${getComputedStyle(e).transitionProperty}`))
  expect(moving).toEqual([])
})

test('The low stock card: its stock to today and on to the day it is gone, between the facts and the number', async ({ fx, page }) => {
  await open(page, fx)
  await turnTo(page, RUNOUT)
  const chart = frontCard(page).getByRole('img', { name: 'Stock fell from 38 to 12 since Nov 8 and reaches zero on Nov 20.' })
  await expect(chart).toBeVisible()
  await expect(frontCard(page).locator('[data-card-detail]')).toHaveText('Fieldhouse Goods takes 4 days to deliver, so an order placed today lands just in time. 1 other item needs an order too.')
  await expect(chart.locator('text')).toHaveText(['12 left today', 'Nov 8', 'Nov 16', 'Nov 20'])
  await expect(page.locator('[data-card-chart]')).toHaveCount(1)
  // Layout boxes, which the card's place in the 3D ring doesn't change: the detail whole, the line, the number, the suggestion.
  const room = await frontCard(page).locator('[data-ring-front-face]').evaluate(el => {
    const at = (sel: string) => { const e = el.querySelector<HTMLElement>(sel)!; return { top: e.offsetTop, bottom: e.offsetTop + e.offsetHeight } }
    const detail = el.querySelector<HTMLElement>('[data-card-detail]')!
    const last = el.querySelector<HTMLElement>('[data-fix-note]')!
    const room = at('[data-card-room]'), number = el.querySelector<HTMLElement>('[data-card-lead]')!.parentElement!
    return {
      whole: detail.scrollHeight <= detail.clientHeight, chart: el.querySelector<HTMLElement>('[data-card-chart]')!.offsetHeight, room: room.bottom - room.top,
      clear: number.offsetTop >= room.bottom, inside: last.offsetTop + last.offsetHeight <= el.clientHeight,
    }
  })
  expect(room).toMatchObject({ whole: true, chart: room.room, clear: true, inside: true })
  expect(room.chart).toBeGreaterThanOrEqual(46)
  await shot(page, 'today-stock-chart')
})

// Longer words than the sample's, put into the demo's bundle for this test alone: the tightest card a check can write (a
// two-line title, a three-line detail, a two-line suggestion and a value on two lines), and on the next card a long
// product name with its code and a reason too long for three lines.
const LONG = {
  title: 'A chargeback on a large wholesale order is due in two days',
  reason: 'Damaged or defective',
  product: 'Ridge Compass (P4-0089)',
  tooLong: 'Damaged or defective on arrival, with the outer box crushed in transit',
}
const SWAPS = [
  [DISPUTE, LONG.title],
  ['Order #1042 was disputed as not received; the reply window closes Nov 18.',
    'Order #1042 was disputed as not received by the buyer; the bank closes the reply window on Nov 18 and keeps the money if nothing is sent.'],
  ['Send the tracking proof for #1042 before Nov 18.', 'Send the tracking proof and the signed delivery note for #1042 before Nov 18.'],
  ['Not received', LONG.reason],
  ['None yet', LONG.product],
  ['#1001, Oct 17', LONG.tooLong],
] as const

test('Long facts: a value takes two lines, nothing runs off the card, and one still cut off says itself in full', async ({ fx, page }) => {
  const swapped = new Set<string>()
  await page.route('**/*.js', async route => {
    const response = await route.fetch()
    let body = await response.text()
    for (const [from, to] of SWAPS) {
      if (!body.includes(from)) continue
      body = body.replaceAll(from, to)
      swapped.add(from)
    }
    await route.fulfill({ response, body })
  })
  await open(page, fx)
  expect([...swapped].sort()).toEqual(SWAPS.map(([from]) => from).sort())
  // The rest of the scripts load untouched, so none is still being read here when the test ends.
  await page.unrouteAll({ behavior: 'wait' })

  const face = () => frontCard(page).locator('[data-ring-front-face]')
  const value = (text: string) => face().locator('[data-fact-value]').filter({ hasText: text })
  const clipped = (text: string) => value(text).evaluate(el => el.scrollHeight > el.clientHeight)
  // Counted from where the words land: a value's line height is `normal`, which is no number.
  const lines = (text: string) => value(text).evaluate(el => {
    const words = document.createRange()
    words.selectNodeContents(el)
    return new Set([...words.getClientRects()].map(r => Math.round(r.top))).size
  })
  // Layout boxes, which the card's place in the 3D ring doesn't change: every block in turn, none over the next or past the face.
  const fits = () => face().evaluate(el => {
    const card = el as HTMLElement
    const blocks = [...card.children].map(c => c as HTMLElement).filter(c => getComputedStyle(c).position !== 'absolute')
    const overlaps = blocks.some((c, i) => i > 0 && c.offsetTop < blocks[i - 1]!.offsetTop + blocks[i - 1]!.offsetHeight - 1)
    const inside = blocks.every(c => c.offsetTop + c.offsetHeight <= card.clientHeight)
    const tops = new Set([...card.querySelectorAll<HTMLElement>('[data-fact-value]')].map(v => v.offsetTop))
    return { overlaps, inside, aligned: tops.size === 1 }
  })
  // The detail gives up whole lines, never part of one.
  const cutThroughALine = () => face().locator('[data-card-detail]').evaluate(el => {
    const line = parseFloat(getComputedStyle(el).lineHeight)
    const n = el.clientHeight / line
    return Math.round(n) < 1 || Math.abs(n - Math.round(n)) * line > 1.5
  })

  await expect(frontCard(page)).toHaveAttribute('aria-label', LONG.title)
  await expect.poll(() => lines(LONG.reason)).toBe(2)
  await expect.poll(() => clipped(LONG.reason)).toBe(false)
  await expect.poll(fits).toEqual({ overlaps: false, inside: true, aligned: true })
  await expect.poll(cutThroughALine).toBe(false)
  await shot(page, 'long-facts-tightest')

  await turnTo(page, UNSHIPPED)
  await atRest(page)
  await expect.poll(() => clipped(LONG.product)).toBe(false)
  await expect.poll(() => clipped(LONG.tooLong)).toBe(true)
  await expect.poll(fits).toEqual({ overlaps: false, inside: true, aligned: true })
  await expect.poll(cutThroughALine).toBe(false)
  await value(LONG.tooLong).hover()
  await expect(page.getByRole('tooltip')).toHaveText(LONG.tooLong)
  await shot(page, 'long-facts-cut')
})

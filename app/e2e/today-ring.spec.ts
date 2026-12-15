// Today's ring of finding cards on a computer (the approved board, Final), on the demo's Busy morning: six findings across
// Shopify and Stripe in all three bands. It would fail if:
//  - the header lost its date, greeting, freshness line, Approvals line, money at stake (the live cards' amounts, with
//    the unpriced ones named), progress ring or band dots, or they disagreed with the cards left;
//  - a card weren't the board's 400 x 388 slab on a 460px stage, side cards were reachable by keyboard or a screen
//    reader, or a card that wraps round swept across the front instead of going round the back;
//  - drag, the arrow keys, the arrows, a band dot or a click on a side card didn't bring the right card to the front;
//  - the flip didn't show where the card came from, its rule and what the check saw, or focus was lost on the way;
//  - Tomorrow, Not a problem or Done didn't set the card aside with its own words and an Undo that brings it back;
//  - Ask Inhouse sent at once instead of attaching the card and its short question to the composer, the open composer
//    overlapped the ring, or a send left Today instead of starting its chat in the background;
//  - a tool the check couldn't read had no amber notice naming it, or its cards still showed;
//  - the last card set aside left an empty ring instead of handing over, or remounted the composer;
//  - reduced motion still turned, tilted or slid anything.
// The strings are the sample data's (src/agent/sample-data/today-scenes.json), written out: a spec reads no app module.
// The shots go to the run's artifacts for a side-by-side with the board.
import type { Page } from '@playwright/test'
import { expect, test, type Fx } from './support/fx.js'
import { atRest, fontsReady } from './states.js'
import { bandDots, dock, frontCard, ringCards, setAsideOnToday } from './support/today-ring.js'

const DISPUTE = 'A chargeback is due in 2 days'
/** The dispute card's one short question, which its Ask Inhouse puts in the composer. */
const DISPUTE_ASK = 'Help me answer the chargeback on #1042 before Dec 16.'
const UNSHIPPED = 'Paid orders still not shipped'
const NEGATIVE = 'A product has negative stock'
const RETURNS = 'Returns open with no progress'
const REFUNDS = 'Refunds doubled on one product'
const RUNOUT = 'A best seller runs out in 4 days'
/** The ring's order: now, today, this week. */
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

for (const theme of ['dark', 'light'] as const) {
  test(`${theme}: the board at 1440 x 900: the header, the ring, the dock and its line`, async ({ fx, page }) => {
    await open(page, fx, theme)
    await expect(page.locator('[data-today-date]')).toHaveText(/^(Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day, [A-Z][a-z]+ \d{1,2}$/)
    await expect(h1(page)).toHaveText(/^Good (morning|afternoon|evening), Sam\.6 things need you today\.$/)
    await expect(page.locator('[data-check-line]')).toHaveText(/^Checked \d{1,2}:\d\d\s[AP]M\. Next check tomorrow at 6:00\sAM\.$/)
    await expect(page.locator('[data-approvals-line]')).toContainText('waiting for you')
    await expect(page.locator('[data-today-stake]')).toHaveText('$5,555.58')
    await expect(page.locator('[data-today-side]')).toContainText('at stake, plus 1 not priced')
    await expect(page.getByRole('img', { name: '0 of 6 handled today' })).toContainText('0/6')
    await expect(bandDots(page)).toContainText('NOW')
    await expect(bandDots(page)).toContainText('TODAY')
    await expect(bandDots(page)).toContainText('THIS WEEK')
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
    expect(Math.round((await stage(page).boundingBox())!.height)).toBe(460)
    for (const side of await page.locator('main [data-finding]:not([data-front])').all()) await expect(side).toHaveAttribute('aria-hidden', 'true')
    for (const b of await page.locator('main [data-finding]:not([data-front]) button').all()) await expect(b).toHaveAttribute('tabindex', '-1')

    // The front card, top to bottom.
    const front = frontCard(page).locator('[data-ring-front-face]')
    for (const text of ['NOW', 'Money', 'How I found this', 'Order', '#1042', 'Not received', 'Reply by', 'Dec 16', '$189.00', 'Closes in 2 days', 'Send the tracking proof for #1042 before Dec 16.'])
      await expect(front).toContainText(text)
    await expect(hint(page)).toHaveText('1 of 6. Drag to spin, or use the arrow keys.')
    await expect(hint(page)).toHaveAttribute('aria-live', 'polite')

    // Nothing overlaps: the header over the card, the dock over the composer.
    expect((await box(page, '[data-today-header]')).y + (await box(page, '[data-today-header]')).height).toBeLessThanOrEqual(card.y)
    const actions = await dock(page).boundingBox()
    expect(actions!.y + actions!.height).toBeLessThanOrEqual((await composer(page).boundingBox())!.y)
    await shot(page, `today-ring-${theme}`)
  })
}

test('Turning: the arrow keys, the arrows, a band dot, a side card and a drag; a card that wraps goes round the back', async ({ fx, page }) => {
  await open(page, fx)
  await stage(page).focus()
  await page.keyboard.press('ArrowRight')
  await expect(frontCard(page)).toHaveAttribute('aria-label', UNSHIPPED)
  await expect(hint(page)).toHaveText('2 of 6. Drag to spin, or use the arrow keys.')
  await page.keyboard.press('ArrowLeft')
  // Back past the first card wraps to the last: the card three to the right goes on round the back, never across the front.
  const returnsAt = () => page.locator('[data-finding="openreturns"]').evaluate(el => (el as HTMLElement).style.transform)
  expect(await returnsAt()).toContain('rotateY(120deg)')
  await page.keyboard.press('ArrowLeft')
  await expect(frontCard(page)).toHaveAttribute('aria-label', RUNOUT)
  await expect(hint(page)).toHaveText('6 of 6. Drag to spin, or use the arrow keys.')
  expect(await returnsAt()).toContain('rotateY(240deg)')

  await page.getByRole('button', { name: 'Turn on' }).click()
  await expect(frontCard(page)).toHaveAttribute('aria-label', DISPUTE)
  await page.getByRole('button', { name: 'Turn back' }).click()
  await expect(frontCard(page)).toHaveAttribute('aria-label', RUNOUT)

  await bandDots(page).getByRole('button', { name: REFUNDS, exact: true }).click()
  await expect(frontCard(page)).toHaveAttribute('aria-label', REFUNDS)
  await expect(bandDots(page).getByRole('button', { name: REFUNDS, exact: true })).toHaveAttribute('aria-current', 'true')

  // A side card is one click (by its own hidden button) to the front.
  await page.locator(`button[aria-label="Turn to: ${RETURNS}"]`).click()
  await expect(frontCard(page)).toHaveAttribute('aria-label', RETURNS)

  // A drag of about 260px to the left turns the ring on by one card (0.18° a px, snapped on release); the click the
  // release makes isn't a click on the card under it.
  await atRest(page)
  const s = (await stage(page).boundingBox())!
  await page.mouse.move(s.x + s.width / 2 + 130, s.y + 200)
  await page.mouse.down()
  await page.mouse.move(s.x + s.width / 2 - 30, s.y + 200, { steps: 8 })
  await page.mouse.move(s.x + s.width / 2 - 130, s.y + 200, { steps: 8 })
  await page.mouse.up()
  await expect(frontCard(page)).toHaveAttribute('aria-label', REFUNDS)
})

test('The flip: where the card came from, the rule, what the check saw, and focus kept on the way there and back', async ({ fx, page }) => {
  await open(page, fx)
  await frontCard(page).getByRole('button', { name: 'How I found this' }).focus()
  await page.keyboard.press('Enter')
  const back = page.locator('[data-ring-back]')
  await expect(back.getByRole('button', { name: 'Back to the card' })).toBeFocused()
  for (const text of ['HOW I FOUND THIS', 'Stripe · Disputes', 'Read 3 open disputes', 'The rule: open disputes with a reply due in the next 7 days.', 'Opened', 'Dec 2', 'Reply due', 'Dec 16, 11:59 PM', 'Carrier status', 'Delivered Nov 28', 'Checked 6:01 AM. Read only, nothing was changed.'])
    await expect(back).toContainText(text)
  await shot(page, 'today-ring-back')
  await page.keyboard.press('Enter')
  await expect(frontCard(page).getByRole('button', { name: 'How I found this' })).toBeFocused()

  // The same on a card that isn't the first: focus stays on that card both ways, never on a hidden side card.
  await page.getByRole('button', { name: 'Turn on' }).click()
  await page.getByRole('button', { name: 'Turn on' }).click()
  await expect(frontCard(page)).toHaveAttribute('aria-label', NEGATIVE)
  await frontCard(page).getByRole('button', { name: 'How I found this' }).focus()
  await page.keyboard.press('Enter')
  await expect(frontCard(page).locator('[data-ring-back]').getByRole('button', { name: 'Back to the card' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(frontCard(page).getByRole('button', { name: 'How I found this' })).toBeFocused()

  // A turn with the stage focused unflips the card and leaves focus on the stage, so the keys keep turning it.
  await frontCard(page).getByRole('button', { name: 'How I found this' }).click()
  await stage(page).focus()
  await page.keyboard.press('ArrowRight')
  await expect(frontCard(page)).toHaveAttribute('aria-label', RETURNS)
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
  await expect(page.locator('[data-today-stake]')).toHaveText('$5,366.58')
  await expect(bandDots(page).getByRole('button', { name: `${DISPUTE}, done`, exact: true })).toBeDisabled()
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
  expect(Math.round((await hint(page).boundingBox())!.height)).toBe(0)
  const actions = (await dock(page).boundingBox())!
  expect(actions.y + actions.height).toBeLessThanOrEqual((await composer(page).boundingBox())!.y)
  await shot(page, 'today-ring-ask')

  // Asking again takes the card back out.
  await dock(page).getByRole('button', { name: 'In the composer', exact: true }).click()
  await expect(composer(page).locator('[data-composer-about]')).toHaveCount(0)
  await expect(field(page)).toHaveValue('')

  // Sent: Today stays, the box empties, and the line under the ring says where the answer goes.
  await dock(page).getByRole('button', { name: 'Ask Inhouse', exact: true }).click()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/#\/today$/)
  await expect(field(page)).toHaveValue('')
  await expect(composer(page).locator('[data-composer-about]')).toHaveCount(0)
  await expect(hint(page)).toHaveText('Asked. The answer opens in a new chat.')
  await expect(frontCard(page)).toHaveAttribute('aria-label', DISPUTE)
  // Its chat started in the background, in Recent tasks; it holds the question, with the card's facts as its quote.
  const started = page.getByRole('group', { name: 'Recent tasks' }).locator('[data-chat-row]').filter({ hasText: /chargeback/i })
  await expect(started).toHaveCount(1)
  await started.locator('[data-chat-open]').click()
  await expect(page).toHaveURL(/#\/chats\/(?!new$|all$)[^/]+$/)
  const log = page.getByRole('log', { name: 'Conversation' })
  await expect(log.locator('[data-chat-msg]:not([data-answer])').filter({ hasText: DISPUTE_ASK })).toHaveCount(1)
  await expect(log).toContainText(DISPUTE)
})

for (const theme of ['dark', 'light'] as const) {
  test(`${theme}: partly checked: the amber notice names the tool it couldn't read, and its cards are gone`, async ({ fx, page }) => {
    await open(page, fx, theme, 'Partly checked')
    const notice = page.locator('[data-check-line=amber]')
    await expect(notice.getByRole('status')).toHaveText(/^Stripe wasn't read at \d{1,2}:\d\d\s[AP]M, so payment checks were skipped\.$/)
    await expect(page.locator('[data-check-line]:not([data-check-line=amber])')).toHaveCount(0)
    await expect(ringCards(page)).toHaveCount(5)
    await expect(h1(page)).toContainText('5 things need you today.')
    await expect(page.locator('[data-today-stake]')).toHaveText('$5,366.58')
    await expect(page.locator('main [data-finding="dispute"]')).toHaveCount(0)
    await shot(page, `today-ring-partly-${theme}`)
    await notice.getByRole('button', { name: 'Check Stripe again' }).click()
    await expect(page.locator('[data-toast]').filter({ hasText: 'The morning check is running now' })).toBeVisible()
  })
}

test('The last card set aside hands over to the scene, with the same composer', async ({ fx, page }) => {
  await open(page, fx)
  await page.evaluate(() => { (window as unknown as { composerEl: Element | null }).composerEl = document.querySelector('[data-composer]') })
  for (const title of RING) await setAsideOnToday(page, title, 'Done')
  await expect(page.locator('[data-ring-stage]')).toHaveCount(0)
  await expect(page.locator('[data-today-scene]')).toBeVisible()
  expect(await page.evaluate(() => (window as unknown as { composerEl: Element | null }).composerEl === document.querySelector('[data-composer]')), 'the same composer').toBe(true)
})

test('Reduced motion: nothing in the ring, its dock or its line slides or turns', async ({ fx, page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await open(page, fx)
  const moving = await page.locator('main').evaluate(el => [...el.querySelectorAll('[data-ring-stage] *, [data-ring-stage], [data-ring-hint]'), el.querySelector('[data-ring-stage]')!.parentElement!]
    .filter(e => getComputedStyle(e).transitionDuration.split(',').some(x => parseFloat(x) > 0.001) && getComputedStyle(e).transitionProperty !== 'none')
    .map(e => `${e.tagName.toLowerCase()}.${e.className}: ${getComputedStyle(e).transitionProperty}`))
  expect(moving).toEqual([])
})

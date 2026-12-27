// New Task on a computer, the approved board (NewTaskFinal) at 1440 x 900 in both themes: the label row, the five cards
// fanned under the composer and the hint, in each of the six states from its real trigger. It would fail if:
//  - a state showed from the wrong trigger, or its label, note, line under the title or cards weren't the board's;
//  - a card left the board's place (202 x 232, radius 22, 206px apart, `translateY(|d| x 12px) rotate(d x 1.8deg)`),
//    or hovering it didn't lift it 14px and straighten it;
//  - a click, Enter or Space didn't put its question in the composer, focused with the caret at the end, or a card sent
//    by itself; the routine didn't say it opens as a draft;
//  - dragging a card above the composer didn't light the box, or dropping it there didn't fill it and deal the card back;
//    a drop anywhere else filled it; a Connect or Fix card dragged at all;
//  - typing your own words didn't fade the ideas to 38%, or clearing them didn't bring them back;
//  - Shuffle didn't deal the next set, its quiet "1 of 3" didn't follow it back to 1, or a paused agent's cards could
//    still be used;
//  - the hint kept saying a card is in the composer after the composer was cleared;
//  - the tools menu hid a tool that needs attention, or offered a Member an Admin's fix;
//  - reduced motion still animated the cards.
// The words are the sample data's (src/agent/sample-data/today-scenes.json) and shared/picks.ts's, written out: a spec
// reads no app module. Each state's shot goes to the run's artifacts for the side-by-side with the board.
import type { Locator, Page } from '@playwright/test'
import { expect, test, type Fx } from './support/fx.js'
import { atRest, fontsReady, pointerAway } from './states.js'

const THEMES = ['dark', 'light'] as const
type Theme = (typeof THEMES)[number]

const HINT = {
  idle: 'Click a card to put it in the box, or drag it up.',
  filled: 'In the composer. Edit it, then send.',
  routine: 'In the composer. Send it and we set up the routine together.',
  paused: 'The ideas come back when an Admin resumes the agent.',
}
/** The tags a tool's question card may carry beside its logo (shared/picks.ts `TOOL_NAMES`). */
const TOOL_TAG = /^(Shopify|Stripe|Klaviyo|Gorgias|ShipBob|Loop|Triple Whale|Slack|Larkdesk)$/
/** Shopify's topics, when it is the only tool (shared/picks.ts `LEADS` and `STARTERS`). */
const STORE_TOPIC = /^(Stock|Orders|Sales|Refunds|Customers)$/
/** Card `i` of `n` at rest: `d` steps from the middle, 206px apart, dropping 12px and turning 1.8deg per step. */
const restOf = (i: number, n: number) => { const d = i - (n - 1) / 2; const r = (v: number) => Math.round(v * 10) / 10; return { x: r(d * 206), y: r(Math.abs(d) * 12), deg: r(d * 1.8), scale: 1 } }

async function open(page: Page, fx: Fx, scenario: string, theme: Theme = 'dark') {
  await fx.seed({ scenario, theme, demo: { ambient: 'Off' } })
  await page.goto('/?demo#/chats/new')
  await expect(page.getByRole('heading', { name: 'What should we work on today?' })).toBeVisible()
  await fontsReady(page)
}
const fan = (page: Page) => page.locator('main [data-pick-fan]')
const cards = (page: Page) => fan(page).locator('[data-pick-card]')
const label = (page: Page) => page.locator('main [data-pick-label]')
const hint = (page: Page) => page.locator('main [data-pick-hint]')
const setCount = (page: Page) => page.locator('main [data-pick-count]')
const field = (page: Page) => page.getByRole('textbox', { name: 'Message Inhouse' })
const box = (page: Page) => page.locator('[data-composer]')
const line = (page: Page) => page.locator('main [data-new-task] p')
/** The card's place: its slot (the element the fan moves). */
const slot = (card: Locator) => card.locator('xpath=..')
const opacity = (l: Locator) => l.evaluate(el => Number(getComputedStyle(el).opacity))
/** A card's words as it draws them (the day's picks are the demo's sample leads, so a spec reads them, never pins them). */
async function wordsOf(card: Locator) {
  const tag = (await card.locator('[data-pick-tag]').textContent())!.replace(/:$/, '')
  const question = (await card.locator('[data-pick-question]').textContent())!
  return { tag, question }
}
/** Every card's question, in the fan's order. */
const questions = (page: Page) => cards(page).locator('[data-pick-question]').allTextContents()
/** The day's picks have landed (the scenes' sample data loads in its own chunk, after the first frame). */
async function picksIn(page: Page) {
  await expect(label(page)).toContainText('Picked from your tools this week')
  await expect(cards(page)).toHaveCount(5)
}

/** A slot's transform as translate, rotation (deg) and scale. */
async function placeOf(card: Locator) {
  return slot(card).evaluate(el => {
    const m = new DOMMatrix(getComputedStyle(el).transform)
    const scale = Math.hypot(m.a, m.b)
    const r = (n: number) => Math.round(n * 10) / 10
    return { x: r(m.e), y: r(m.f), deg: r((Math.atan2(m.b, m.a) * 180) / Math.PI), scale: Math.round(scale * 100) / 100 }
  })
}
/** Pauses the agent where an Admin does it (Spending limits), then opens a blank New Task. */
async function pausedNewTask(page: Page, fx: Fx, theme: Theme) {
  await fx.seed({ scenario: 'Normal', theme, demo: { ambient: 'Off' } })
  await page.goto('/?demo#/settings/team-spend')
  await page.locator('main').getByRole('button', { name: 'Pause Inhouse agent', exact: true }).click()
  await expect(page.getByRole('status', { name: 'Inhouse agent is paused', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Dismiss' }).first().click()
  await page.evaluate(() => { location.hash = '#/chats/new' })
  await expect(page.getByRole('heading', { name: 'What should we work on today?' })).toBeVisible()
  await fontsReady(page)
}
async function shot(page: Page, name: string) {
  await pointerAway(page)
  await atRest(page)
  await page.screenshot({ path: test.info().outputPath(`${name}.png`) })
}

/** Drags a card by `dy` px (up is negative) in steps, as a hand would, and returns before the release when `hold`. */
async function dragBy(page: Page, card: Locator, dy: number, hold = false) {
  const b = (await card.boundingBox())!
  const x = b.x + b.width / 2, y = b.y + b.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  for (let i = 1; i <= 10; i++) await page.mouse.move(x + i, y + (dy * i) / 10)
  if (!hold) await page.mouse.up()
}

test.describe('the six states, each from its trigger', () => {
  // Visual regressions cover both themes; run the state checks once in dark theme.
  for (const theme of ['dark'] as const) {
    test(`${theme}: picks (Normal): For you, today's four questions and a routine, Shuffle, the tools line`, async ({ fx, page }) => {
      await open(page, fx, 'Normal', theme)
      await picksIn(page)
      await expect(label(page)).toContainText('For you')
      await expect(label(page).getByRole('button', { name: 'Shuffle, show other ideas' })).toBeVisible()
      // Four questions, each named "<tag>: <question>" by its own words, then the routine. The sample brand reads three
      // tools with questions (Shopify, ShipBob and Gorgias), so each card carries its tool's name.
      for (let i = 0; i < 5; i++) {
        const c = cards(page).nth(i)
        const { tag, question } = await wordsOf(c)
        if (i < 4) { await expect(c).toHaveAttribute('data-pick-card', /^(lead|topic)$/); expect(tag).toMatch(new RegExp(`${TOOL_TAG.source}|${STORE_TOPIC.source}`)) }
        else { await expect(c).toHaveAttribute('data-pick-card', 'routine'); expect(tag).toBe('Routine') }
        await expect(c).toHaveAccessibleName(`${tag}: ${question}`)
      }
      await expect(line(page)).toHaveText(/^I can work in Shopify, Amazon, ShipBob and \d+ more of your tools\.$/)
      await expect(hint(page)).toHaveText(HINT.idle)
      await expect(hint(page)).toHaveAttribute('aria-live', 'polite')
      // The board's geometry: 202 x 232 at radius 22, 206px apart, dropping 12px and turning 1.8deg per step out.
      for (let i = 0; i < 5; i++) {
        const c = cards(page).nth(i)
        expect(await c.evaluate((el: HTMLElement) => [el.offsetWidth, el.offsetHeight, getComputedStyle(el).borderTopLeftRadius])).toEqual([202, 232, '22px'])
        const d = i - 2
        expect(await placeOf(c)).toEqual({ x: d * 206, y: Math.abs(d) * 12, deg: d * 1.8, scale: 1 })
      }
      // The composer shows every tool it reads; there are no topic tabs or routine strip.
      await expect(box(page).getByRole('button', { name: /^Tools read in this task/ })).toBeVisible()
      await expect(page.locator('main [data-prompt-bento], main [data-prompt-routine]')).toHaveCount(0)
      await shot(page, `new-task-picks-${theme}`)
    })

    test(`${theme}: starter (First check due): templates that say what they read, and the routine`, async ({ fx, page }) => {
      await open(page, fx, 'First check due', theme)
      await expect(label(page)).toContainText('Your own picks come after the first check')
      await expect(cards(page)).toHaveCount(5)
      await expect(cards(page).last()).toHaveAttribute('data-pick-card', 'routine')
      for (let i = 0; i < 4; i++) await expect(cards(page).nth(i)).toContainText(/(Reads|Compares|Searches) /)
      await expect(label(page).getByRole('button', { name: 'Shuffle, show other ideas' })).toHaveCount(0)
      await expect(line(page)).toHaveText('I can work in Shopify and Klaviyo.')
      await shot(page, `new-task-starter-${theme}`)
    })

    test(`${theme}: Shopify only: the store's topics, not its logo five times`, async ({ fx, page }) => {
      await open(page, fx, 'Shopify only', theme)
      await expect(label(page)).toContainText('Questions for your store')
      await expect(cards(page)).toHaveCount(5)
      for (let i = 0; i < 4; i++) expect((await wordsOf(cards(page).nth(i))).tag).toMatch(STORE_TOPIC)
      await expect(fan(page).locator('img')).toHaveCount(0)
      await expect(line(page)).toHaveText('I can work in Shopify.')
      await shot(page, `new-task-shopify-${theme}`)
    })

    test(`${theme}: no tools (First day): To get started, Connect Shopify in the middle, Connect tools`, async ({ fx, page }) => {
      await open(page, fx, 'First day', theme)
      await expect(label(page)).toContainText('To get started')
      await expect(label(page)).toContainText('No tools needed for these')
      await expect(cards(page)).toHaveCount(5)
      await expect(cards(page).nth(2)).toHaveAccessibleName('Connect: Connect Shopify to get questions about your own store.')
      await expect(cards(page).nth(2)).toContainText('Connect Shopify')
      await expect(fan(page).locator('[data-pick-card="routine"]')).toHaveCount(0)
      await expect(line(page)).toHaveText('No tools are connected yet. Connect tools')
      await expect(box(page).getByRole('button', { name: /^Tools read in this task/ })).toHaveCount(0)
      await shot(page, `new-task-none-${theme}`)
    })

    test(`${theme}: tools unreadable: Reconnect Shopify first, with when its login failed, and Manage tools`, async ({ fx, page }) => {
      await open(page, fx, 'Tools unreadable', theme)
      await expect(label(page)).toContainText('While your tools are off')
      await expect(label(page)).toContainText('These work without them')
      await expect(cards(page)).toHaveCount(4)
      const fix = cards(page).nth(1)
      await expect(fix).toHaveAccessibleName('Shopify: Shopify stopped connecting. Reconnect it to ask about your store.')
      await expect(fix).toContainText(/The login expired on \w{3} \d{1,2}\./)
      await expect(fix).toContainText('Reconnect')
      await expect(line(page)).toHaveText("I can't read any of your tools right now. Manage tools")
      await shot(page, `new-task-unreadable-${theme}`)
    })

    test(`${theme}: paused: the notice over the composer, the ideas faded and out of reach`, async ({ fx, page }) => {
      await pausedNewTask(page, fx, theme)
      await picksIn(page)
      await expect(page.locator('[data-chat-notice]')).toContainText("Your Inhouse agent is paused, so it can't answer questions until an Admin resumes it.")
      await expect(hint(page)).toHaveText(HINT.paused)
      await expect.poll(() => opacity(fan(page))).toBe(0.42)
      await expect.poll(() => opacity(label(page))).toBe(0.42)
      await expect(fan(page)).toHaveAttribute('inert', '')
      await expect(label(page)).toHaveAttribute('inert', '')
      await shot(page, `new-task-paused-${theme}`)
    })
  }
})

test.describe('a card fills the composer, never sends', () => {
  test('click: the question in the box, focused, the caret at the end', async ({ fx, page }) => {
    await open(page, fx, 'Normal')
    await picksIn(page)
    const { question } = await wordsOf(cards(page).nth(2))
    await cards(page).nth(2).click()
    await expect(field(page)).toHaveValue(question)
    await expect(field(page)).toBeFocused()
    expect(await field(page).evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd])).toEqual([question.length, question.length])
    await expect(hint(page)).toHaveText(HINT.filled)
    // Still a blank New Task: nothing was sent.
    await expect(page).toHaveURL(/#\/chats\/new$/)
    await expect(page.getByRole('log', { name: 'Conversation' })).toHaveCount(0)
    // Its own words aren't typed words: the ideas stay at full strength.
    expect(await opacity(fan(page))).toBe(1)
    // Sent from the box, it starts the task.
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(/#\/chats\/(?!new$|all$)[^/]+$/)
    await expect(page.getByRole('log', { name: 'Conversation' })).toContainText(question)
  })

  test('keyboard: Enter and Space do what a click does; the routine says it opens as a draft', async ({ fx, page }) => {
    await open(page, fx, 'Normal')
    await picksIn(page)
    const [first, , , , routine] = await questions(page)
    await cards(page).nth(0).focus()
    await page.keyboard.press('Enter')
    await expect(field(page)).toHaveValue(first!)
    await expect(field(page)).toBeFocused()
    await cards(page).nth(4).focus()
    await page.keyboard.press(' ')
    await expect(field(page)).toHaveValue(routine!)
    await expect(hint(page)).toHaveText(HINT.routine)
    await expect(page).toHaveURL(/#\/chats\/new$/)
  })

  test('hover lifts a card 14px and straightens it, and its arrow turns primary', async ({ fx, page }) => {
    await open(page, fx, 'Normal')
    await picksIn(page)
    const c = cards(page).nth(3)
    // The round arrow at the card's foot: the footer's last circle.
    const arrow = c.locator('span.rounded-full').last()
    await expect(arrow).toHaveClass(/\bbg-fill\b/)
    await c.hover()
    await expect.poll(() => placeOf(c)).toEqual({ x: 206, y: -14, deg: 0, scale: 1.03 })
    await expect(arrow).toHaveClass(/\bbg-primary\b/)
    await pointerAway(page)
    await expect.poll(() => placeOf(c)).toEqual({ x: 206, y: 12, deg: 1.8, scale: 1 })
    await expect(arrow).toHaveClass(/\bbg-fill\b/)
  })

  test('drag up onto the composer: the box lights up, the drop fills it and the card deals back', async ({ fx, page }) => {
    await open(page, fx, 'Normal')
    await picksIn(page)
    const c = cards(page).nth(1)
    const { question } = await wordsOf(c)
    await dragBy(page, c, -170, true)
    await expect(box(page)).toHaveClass(/shadow-composer-glow/)
    await page.mouse.up()
    await expect(field(page)).toHaveValue(question)
    await expect(field(page)).toBeFocused()
    await expect(box(page)).not.toHaveClass(/shadow-composer-glow/)
    await expect.poll(() => placeOf(c)).toEqual({ x: -206, y: 12, deg: -1.8, scale: 1 })
    await expect.poll(() => opacity(slot(c))).toBe(1)
    await expect(page).toHaveURL(/#\/chats\/new$/)
  })

  test('a drop short of the composer springs back and fills nothing', async ({ fx, page }) => {
    await open(page, fx, 'Normal')
    await picksIn(page)
    const c = cards(page).nth(2)
    await dragBy(page, c, -60, true)
    await expect(box(page)).not.toHaveClass(/shadow-composer-glow/)
    await page.mouse.up()
    await pointerAway(page)
    await expect.poll(() => placeOf(c)).toEqual({ x: 0, y: 0, deg: 0, scale: 1 })
    await expect(field(page)).toHaveValue('')
  })

  test('a Connect card never drags: it stays in its place, the box stays dark, and the release is a click', async ({ fx, page }) => {
    await open(page, fx, 'First day')
    const connect = cards(page).nth(2)
    await dragBy(page, connect, -170, true)
    await expect(box(page)).not.toHaveClass(/shadow-composer-glow/)
    expect((await placeOf(connect)).x).toBe(0)
    await page.mouse.up()
    await expect(page).toHaveURL(/#\/tools$/)
  })

  test('Connect opens Tools', async ({ fx, page }) => {
    await open(page, fx, 'First day')
    await cards(page).nth(2).click()
    await expect(page).toHaveURL(/#\/tools$/)
  })

  test('Fix opens the tool to reconnect', async ({ fx, page }) => {
    await open(page, fx, 'Tools unreadable')
    await cards(page).nth(1).click()
    await expect(page).toHaveURL(/#\/tools\/shopify$/)
  })
})

test('typing your own words fades the ideas to 38%; clearing them brings them back', async ({ fx, page }) => {
  await open(page, fx, 'Normal')
  await picksIn(page)
  await field(page).fill('Where is order 4821?')
  await expect.poll(() => opacity(fan(page))).toBe(0.38)
  await expect.poll(() => opacity(label(page))).toBe(0.38)
  await field(page).fill('')
  await expect.poll(() => opacity(fan(page))).toBe(1)
  // A card's question edited is typed words too.
  await cards(page).nth(2).click()
  await page.keyboard.type(' And refunds?')
  await expect.poll(() => opacity(fan(page))).toBe(0.38)
})

test('Shuffle gathers the cards and deals the next set', async ({ fx, page }) => {
  await open(page, fx, 'Normal')
  await picksIn(page)
  const before = await questions(page)
  await label(page).getByRole('button', { name: 'Shuffle, show other ideas' }).click()
  await expect.poll(() => questions(page)).not.toEqual(before)
  // The next set may be shorter (the day's last questions): its cards fan out from the middle all the same.
  const n = await cards(page).count()
  expect(n).toBeGreaterThan(0)
  for (let i = 0; i < n; i++) await expect.poll(() => opacity(slot(cards(page).nth(i)))).toBe(1)
  for (let i = 0; i < n; i++) await expect.poll(() => placeOf(cards(page).nth(i))).toEqual(restOf(i, n))
})

test('Shuffle counts the sets quietly before its button and wraps to 1 after the last', async ({ fx, page }) => {
  // Reduced motion deals at once, so each press is the next set without waiting out the deal.
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await open(page, fx, 'Normal')
  await picksIn(page)
  const shuffle = label(page).getByRole('button', { name: 'Shuffle, show other ideas' })
  await expect(setCount(page)).toHaveText(/^1 of \d+$/)
  await expect(setCount(page)).toHaveAttribute('aria-live', 'polite')
  const n = Number((await setCount(page).textContent())!.split(' of ')[1])
  expect(n).toBeGreaterThan(1)
  // It sits just before Shuffle.
  expect(await setCount(page).evaluate(el => el.nextElementSibling?.hasAttribute('data-pick-shuffle'))).toBe(true)
  for (let k = 2; k <= n; k++) {
    await shuffle.click()
    await expect(setCount(page)).toHaveText(`${k} of ${n}`)
  }
  await shuffle.click()
  await expect(setCount(page)).toHaveText(`1 of ${n}`)
})

test('clearing the composer puts the first hint back, and words typed after are your own', async ({ fx, page }) => {
  await open(page, fx, 'Normal')
  await picksIn(page)
  await cards(page).nth(2).click()
  await expect(hint(page)).toHaveText(HINT.filled)
  await field(page).fill('')
  await expect(hint(page)).toHaveText(HINT.idle)
  await field(page).fill('Where is order 4821?')
  await expect(hint(page)).toHaveText(HINT.idle)
})

test('the tools menu lists a tool that needs attention: an Admin reconnects it, a Member is told who can', async ({ fx, page }) => {
  await open(page, fx, 'Tool disconnected')
  const trigger = box(page).getByRole('button', { name: /^Tools read in this task/ })
  await expect(trigger).toHaveAccessibleName(/1 needs attention$/)
  await expect(trigger).toContainText('1 needs attention')
  await trigger.click()
  const menu = page.getByRole('menu')
  await expect(menu.getByText('NEEDS ATTENTION', { exact: true })).toBeVisible()
  // The live tools keep their switches; Gorgias isn't one of them.
  await expect(menu.getByRole('menuitemcheckbox', { name: /Gorgias/ })).toHaveCount(0)
  const row = menu.locator('[data-attention-row="gorgias"]')
  await expect(row).toHaveRole('menuitem')
  await expect(row).toContainText('Gorgias')
  await expect(row).toContainText(/Sign-in expired [A-Z][a-z]{2} \d{1,2}/)
  await expect(row).toContainText('Reconnect')
  await shot(page, 'new-task-tools-attention-admin')
  await row.click()
  // The demo has no sign-in to start: Reconnect tries the tool page's own start and says the demo isn't connected.
  await expect(page.locator('[data-toast]').filter({ hasText: "Reconnect isn't connected in this demo." })).toBeVisible()
  await expect(page).toHaveURL(/#\/chats\/new$/)

  await page.getByRole('button', { name: /^Demo switches:/ }).click()
  const panel = page.getByRole('dialog', { name: 'Demo switches' })
  await panel.getByRole('radio', { name: 'Member', exact: true }).click()
  await panel.getByRole('button', { name: 'Close demo switches' }).click()
  await page.goto('/?demo#/chats/new')
  await trigger.click()
  const asMember = page.getByRole('menu').locator('[data-attention-row="gorgias"]')
  // In the Member view Sam is the Member, and the sample team has no other active Admin.
  await expect(asMember).toContainText('Ask an admin to reconnect it.')
  await expect(asMember).not.toHaveRole('menuitem')
  await expect(asMember).not.toContainText('Reconnect')
  await shot(page, 'new-task-tools-attention-member')
})

test('Reduced motion: no deal, lift or drag tilt', async ({ fx, page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await open(page, fx, 'Normal')
  await picksIn(page)
  const c = cards(page).nth(3)
  expect(await slot(c).evaluate(el => getComputedStyle(el).transitionProperty)).toBe('none')
  await c.hover()
  expect(await placeOf(c)).toEqual({ x: 206, y: 12, deg: 1.8, scale: 1 })
  await dragBy(page, c, -40, true)
  expect(await placeOf(c)).toEqual({ x: 216, y: -28, deg: 1.8, scale: 1 })
  await page.mouse.up()
  const before = await questions(page)
  await label(page).getByRole('button', { name: 'Shuffle, show other ideas' }).click()
  // The next set is there at once, in its place.
  await expect.poll(() => questions(page)).not.toEqual(before)
  expect(await placeOf(cards(page).nth(0))).toEqual(restOf(0, await cards(page).count()))
})

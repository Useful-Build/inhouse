// Today with no finding cards, at 1440 in both themes: each scene from its demo scenario, with the board's
// (TodayScene.dc.html) numbers where a part's size is the point. It would fail if:
//  - a scene's header said the wrong thing (a running check "all caught up", All handled the quiet day's words, a stopped
//    or paused check an amber notice repeating its card's button, day one or the load error no status line);
//  - a scenario showed the wrong scene, or a scene lost its own parts (the checking card's sources and count, the clear
//    day's receipt with the real count of checks, the handled list's tallies and Undo, day one's steps and example,
//    the stopped card's two actions, the paused card's way back, the load error's Try again);
//  - a figure, a "Worth a look" row, a question still open or a "Try asking" chip sent at once instead of putting its
//    question in the composer for the person to send;
//  - Undo on a handled card didn't say it's back on Today, or the tallies kept counting it;
//  - reduced motion still turned the spinners or swept the dimmed cards.
// The strings are the sample data's (src/agent/sample-data/today-scenes.json, scenarios.json) and the board's copy,
// written out: a spec reads no app module. Each scene's shot goes to the run's artifacts for a side-by-side with its board.
import type { Page } from '@playwright/test'
import { expect, test, type Fx } from './support/fx.js'
import { atRest, fontsReady, pointerAway } from './states.js'

type Theme = 'dark' | 'light'
async function open(page: Page, fx: Fx, scenario: string, theme: Theme = 'dark') {
  await page.emulateMedia({ colorScheme: theme })
  await fx.seed({ scenario, theme, demo: { ambient: 'Off' } })
  await page.goto('/?demo#/today')
}
const scene = (page: Page, name: string) => page.locator(`[data-scene="${name}"]`)
const h1 = (page: Page) => page.getByRole('heading', { level: 1 })
/** The header's status line under the headline (the dot and its words). */
const status = (page: Page) => page.locator('[data-today-header] [data-check-line]')
const field = (page: Page) => page.getByRole('textbox', { name: 'Ask Inhouse' })
const shot = async (page: Page, name: string) => {
  await fontsReady(page)
  await pointerAway(page)
  await atRest(page)
  await page.screenshot({ path: test.info().outputPath(`${name}.png`), animations: 'disabled' })
}
/** A part's size and its corner, as the board sets them. */
const box = async (page: Page, selector: string) => {
  const el = page.locator(selector).first()
  const b = (await el.boundingBox())!
  return { width: Math.round(b.width), radius: await el.evaluate(e => getComputedStyle(e).borderTopLeftRadius) }
}

for (const theme of ['dark', 'light'] as const) {
  test(`${theme}: Checking now: the live card with each source, the count found, and the dimmed cards either side`, async ({ fx, page }) => {
    await open(page, fx, 'Checking now', theme)
    // The header says the check is running and since when, never that the day is done.
    await expect(h1(page)).toHaveText(/^Good (morning|afternoon|evening), Sam\.Checking your store now\.$/)
    await expect(status(page)).toHaveText(/^Started 6:00\sAM\. Usually done in about 2 minutes\.$/)
    await expect(page.locator('[data-check-line=amber]')).toHaveCount(0)
    const card = page.locator('[data-scene-card=checking]')
    await expect(card).toContainText('CHECKING NOW')
    await expect(card).toContainText('Reading your store')
    await expect(card).toContainText('2 of 4')
    await expect(card.locator('[data-source]')).toHaveCount(4)
    expect(await card.locator('[data-source]').evaluateAll(els => els.map(e => e.getAttribute('data-source')))).toEqual(['done', 'done', 'reading', 'waiting'])
    await expect(card.locator('[data-source]').nth(0)).toContainText('214 orders since Nov 1')
    await expect(card.locator('[data-source]').nth(2)).toContainText('Shopify, reading')
    await expect(card.getByRole('status')).toContainText('1 found')
    expect(await box(page, '[data-scene-card=checking]')).toEqual({ width: 440, radius: '26px' })
    await expect(scene(page, 'checking').locator('[data-card-face][aria-hidden=true]')).toHaveCount(2)
    await shot(page, `${theme}-scene-checking`)
  })

  test(`${theme}: Clear day: the receipt with every check, the figures and Worth a look, each putting its question in the composer`, async ({ fx, page }) => {
    await open(page, fx, 'Quiet day', theme)
    await expect(h1(page)).toContainText("You're all caught up.")
    await expect(status(page)).toHaveText(/^Checked \d{1,2}:\d\d\s[AP]M\. Next check tomorrow at 6:00\sAM\.$/)
    const receipt = page.locator('[data-scene-card=clear]')
    await expect(receipt).toContainText('ALL CLEAR')
    await expect(receipt).toContainText('The 6:00 AM check')
    await expect(receipt.getByRole('heading', { level: 2 })).toHaveText('I checked 8 things. None need you.')
    await expect(receipt.locator('[data-receipt]')).toHaveCount(8)
    await expect(receipt.locator('[data-receipt=late-orders]')).toContainText('Paid orders waiting to ship')
    await expect(receipt.locator('[data-receipt=late-orders]')).toContainText('3, none over 3 days')
    const figures = page.locator('[data-figures]')
    await expect(figures.locator('[data-figure=sales]')).toContainText('$48,260')
    await expect(figures.locator('[data-figure=sales]')).toContainText(/8\.4%\s*on last week/)
    await expect(figures.locator('[data-figure=waiting]')).toContainText('23 orders')
    await expect(figures.locator('[data-figure=refunds]')).toContainText('2.1% of sales')
    expect(await box(page, '[data-scene-card=clear]')).toMatchObject({ radius: '26px' })
    await shot(page, `${theme}-scene-clear`)

    // A figure's question goes into the composer for the person to send; nothing is asked yet.
    await figures.locator('[data-figure=sales]').click()
    await expect(field(page)).toHaveValue(/^What changed in sales this week/)
    await expect(page.getByRole('log', { name: 'Conversation' })).toHaveCount(0)
    const look = page.locator('[data-worth-a-look]')
    await expect(look.getByRole('button')).toHaveCount(2)
    await look.getByRole('button').first().click()
    await expect(field(page)).toHaveValue('Which products will sell out in the next 14 days?')
  })

  test(`${theme}: All handled: the tallies, a row per card with Undo, and how many come back tomorrow`, async ({ fx, page }) => {
    await open(page, fx, 'All handled', theme)
    await expect(h1(page)).toContainText("That's everything for today.")
    await expect(status(page)).toHaveText(/^Checked \d{1,2}:\d\d\s[AP]M\. Next check tomorrow at 6:00\sAM\.$/)
    const card = page.locator('[data-scene-card=handled]')
    await expect(card.getByRole('heading', { level: 2 })).toHaveText('You worked through all 6 cards')
    await expect(card).toContainText('Last one at 9:42')
    await expect(card.locator('[data-tally=done]')).toContainText('3')
    await expect(card.locator('[data-tally=snoozed]')).toContainText('2')
    await expect(card.locator('[data-tally=dismissed]')).toContainText('1')
    await expect(card.locator('[data-handled]')).toHaveCount(6)
    await expect(card).toContainText('2 cards come back at 6:00')
    expect(await box(page, '[data-scene-card=handled]')).toEqual({ width: 760, radius: '26px' })
    await shot(page, `${theme}-scene-handled`)

    // Undo: the row says it's back on Today, and the tallies and the header's figure stop counting it; Redo sets it aside again.
    const meter = page.locator('[data-scene-meter]')
    await expect(meter).toContainText('6 of 6')
    const first = card.locator('[data-handled]').first()
    await first.getByRole('button', { name: /^Undo: / }).click()
    await expect(first).toHaveAttribute('data-reason', 'back')
    await expect(first).toContainText('Back on Today')
    await expect(card.locator('[data-tally=done]')).toContainText('2')
    await expect(meter).toContainText('5 of 6')
    await first.getByRole('button', { name: /^Redo: / }).click()
    await expect(first).toHaveAttribute('data-reason', 'done')
    await expect(card.locator('[data-tally=done]')).toContainText('3')
    await expect(meter).toContainText('6 of 6')
  })

  test(`${theme}: Day one: the steps with Connect on the first, the example morning and the questions that need no tools`, async ({ fx, page }) => {
    await open(page, fx, 'First day', theme)
    await expect(status(page)).toHaveText('Two steps, then your first check runs on its own.')
    const setup = page.locator('[data-setup]')
    await expect(setup).toContainText('GET READY')
    await expect(setup.locator('[data-setup-step]')).toHaveCount(3)
    // The demo's day one: the store is being connected (today, as its Tools row says) and the team is in.
    await expect(setup.locator('[data-setup-step=store]')).toHaveAttribute('data-state', 'connecting')
    await expect(setup.locator('[data-setup-step=store]')).toContainText('Connecting today')
    await expect(setup.locator('[data-setup-step=check]')).toContainText('After Shopify')
    await expect(setup.locator('[data-setup-step=team]')).toContainText('Done')
    const example = page.getByRole('region', { name: 'What a morning looks like' })
    await expect(example).toContainText('Each morning I read your store and put what needs you here.')
    await expect(example.getByRole('list', { name: 'What the morning check looks for' }).getByRole('listitem')).toHaveCount(8)
    await shot(page, `${theme}-scene-first`)

    const chip = page.getByRole('button', { name: 'What do you need from me to get set up?' })
    await chip.click()
    await expect(field(page)).toHaveValue('What do you need from me to get set up?')
  })

  test(`${theme}: Check stopped: what stopped, Run the check now and View routine, beside the cards still open`, async ({ fx, page }) => {
    await open(page, fx, 'Check failed', theme)
    // A plain amber line says what happened; the card's own button is the one way to run it again.
    await expect(status(page)).toHaveText(/^The 6:00\sAM check stopped at \d{1,2}:\d\d\s[AP]M\.$/)
    await expect(page.locator('[data-check-line=amber]')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Run the check again' })).toHaveCount(0)
    const card = page.locator('[data-scene-card=failed]')
    await expect(card).toContainText('CHECK STOPPED')
    await expect(card.getByRole('heading', { level: 2 })).toHaveText("The 6:00 AM check didn't finish")
    await expect(card.locator('[data-stop-row="Last full check"]')).toBeVisible()
    await expect(card.getByRole('button', { name: 'View routine' })).toBeVisible()
    const keep = page.locator('[data-keep]')
    await expect(keep.getByRole('button')).toHaveCount(3)
    await expect(keep).toContainText('STILL OPEN FROM')
    await expect(page.locator('main')).not.toContainText(/caught up/i)
    await shot(page, `${theme}-scene-failed`)

    await card.getByRole('button', { name: 'Run the check now' }).click()
    await expect(card.getByRole('button', { name: 'Checking now' })).toBeVisible()
    await expect(page.locator('[data-toast]').filter({ hasText: 'The morning check is running now' })).toBeVisible()
  })

  test(`${theme}: Store disconnected: checks paused, Reconnect Shopify and Open Tools, and what still works`, async ({ fx, page }) => {
    await open(page, fx, 'Store disconnected', theme)
    await expect(page.locator('[data-check-line=amber]')).toHaveCount(0)
    await expect(page.locator('[data-today-header]').getByRole('button', { name: 'Open Tools' })).toHaveCount(0)
    const card = page.locator('[data-scene-card=paused]')
    await expect(card).toContainText('CHECKS PAUSED')
    await expect(card.getByRole('heading', { level: 2 })).toHaveText("I can't read your store until Shopify is back")
    await expect(card.locator('[data-stop-row=Paused]')).toContainText('8 morning checks')
    await expect(card.getByRole('button', { name: 'Reconnect Shopify' })).toBeVisible()
    // The sample brand reads no other tool with questions (Amazon, ShipBob, Xero, Gorgias, Meta Ads and the two helpdesks
    // connected by address have none), so there's nothing to ask beside the card, and it stands alone in the middle.
    await expect(card.locator('[data-stop-row="Still working"]')).toContainText('Amazon, ShipBob, Xero and 4 more')
    await expect(page.locator('[data-keep]')).toHaveCount(0)
    await shot(page, `${theme}-scene-paused`)

    await card.getByRole('button', { name: 'Open Tools' }).click()
    await expect(page).toHaveURL(/#\/tools/)
  })

  test(`${theme}: Couldn't load: one centred card with Try again`, async ({ fx, page }) => {
    await open(page, fx, "Couldn't load", theme)
    await expect(status(page)).toHaveText("Couldn't reach Inhouse.")
    const card = page.locator('[data-scene-card=error]')
    await expect(card).toHaveRole('alert')
    await expect(card.getByRole('heading', { level: 2 })).toHaveText("Couldn't load today's cards")
    expect(await box(page, '[data-scene-card=error]')).toEqual({ width: 520, radius: '26px' })
    await shot(page, `${theme}-scene-error`)
    await expect(card.getByRole('button', { name: 'Try again' })).toBeVisible()
  })
}

test('First check due: the store step is done and the team is the step to do', async ({ fx, page }) => {
  await open(page, fx, 'First check due')
  const setup = page.locator('[data-setup]')
  await expect(setup.locator('[data-setup-step=store]')).toHaveAttribute('data-state', 'done')
  await expect(setup.locator('[data-setup-step=store]')).toContainText('Done')
  await expect(setup.locator('[data-setup-step=check]')).toContainText('Due at 6:00')
  await expect(setup.getByRole('button', { name: 'Connect Shopify' })).toHaveCount(0)
})

test('Reduced motion: the spinners stand still and the dimmed cards are not swept', async ({ fx, page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await open(page, fx, 'Checking now')
  const card = page.locator('[data-scene-card=checking]')
  await expect(card).toBeVisible()
  const spins = await scene(page, 'checking').locator('.scene-spin').evaluateAll(els => els.map(e => getComputedStyle(e).animationName))
  expect(spins.length).toBeGreaterThan(0)
  expect(spins.every(n => n === 'none')).toBe(true)
  const sweeps = await scene(page, 'checking').locator('.scene-shimmer').evaluateAll(els => els.map(e => getComputedStyle(e, '::after').animationName))
  expect(sweeps).toEqual(['none', 'none'])
})

test('A narrow window: the clear day stacks its columns and every figure fits its tile', async ({ fx, page }) => {
  await page.setViewportSize({ width: 1024, height: 900 })
  await open(page, fx, 'Quiet day')
  const receipt = page.locator('[data-scene-card=clear]')
  const figures = page.locator('[data-figures]')
  await expect(figures.locator('[data-figure]')).toHaveCount(3)
  const r = (await receipt.boundingBox())!, f = (await figures.boundingBox())!
  expect(f.y, 'the figures sit under the receipt').toBeGreaterThanOrEqual(r.y + r.height)
  const cut = await figures.locator('[data-figure]').evaluateAll(els => els.filter(e => e.scrollWidth > e.clientWidth).map(e => e.getAttribute('data-figure')))
  expect(cut).toEqual([])
})

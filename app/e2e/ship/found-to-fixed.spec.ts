// Ship spec for "From found to fixed", on the demo build at 1440x900: a problem on Today fixed with one approval, a fix that
// stops halfway, and the two settings behind it (the Slack morning summary, what the agent may change in Shopify). Each
// test is titled `S<n>: ...` (the card before its clip), in words for someone who doesn't build software. today-fix.spec.ts
// checks the same screens in depth; this one is made to be watched, so it rests the pointer (`look`) on what matters.
import { expect, test, type Fx } from '../support/fx.js'
import type { Locator, Page } from '@playwright/test'
import { dock, frontCard, turnTo } from '../support/today-ring.js'

const OVERSELL = 'Trail Shell Jacket (M, Olive) is oversold by 5'
const NEGATIVE = 'A product has negative stock'
const main = (page: Page) => page.getByRole('main')
const log = (page: Page) => page.getByRole('log', { name: 'Conversation' })
const named = (page: Page, cards: Locator, title: string) => cards.filter({ has: page.getByRole('heading', { name: title, exact: true }) })
const waiting = (page: Page, title: string) => named(page, log(page).locator('[data-action-card="waiting"]'), title)
const note = (page: Page) => frontCard(page).locator('[data-fix-note]')
/** The reel's pause after every action is what gives the eye time, so resting on something is how it stays on screen. */
const look = (at: Locator) => at.hover()

async function start(page: Page, fx: Fx, scenario: 'Normal' | 'Busy morning', hash: string) {
  await page.emulateMedia({ colorScheme: 'light' })
  await fx.seed({ scenario, theme: 'light', demo: { ambient: 'Off' } })
  await page.goto(`/?demo${hash}`)
}

/** Today's Handled cards, with this problem closed and what was counted. */
async function handled(page: Page, title: string, line: string) {
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Today', exact: true }).click()
  await page.getByRole('tab', { name: /^Handled today/ }).click()
  await expect(frontCard(page)).toHaveAttribute('aria-label', title)
  await expect(frontCard(page).locator('[data-band-chip]')).toHaveText('CLOSED')
  await expect(note(page)).toContainText(line)
  await look(note(page))
}

test('S1: Your agent found a problem. You ask for a change, approve once and it is done', async ({ fx, page }) => {
  await start(page, fx, 'Normal', '#/today')
  await expect(frontCard(page)).toHaveAttribute('aria-label', OVERSELL)
  await look(note(page))
  await dock(page).getByRole('button', { name: 'Stop overselling', exact: true }).click()

  const first = waiting(page, '2 changes in Shopify')
  await expect(first.locator('[data-step]')).toHaveCount(2)
  await look(first.locator('[data-step="2"]'))
  await first.getByRole('button', { name: 'Change something' }).click()
  await first.getByRole('textbox', { name: 'What should change?' }).fill('Hold the big order too, so nobody packs it')
  await first.getByRole('button', { name: 'Send change' }).click()

  // The new version is one card again, with the hold added.
  const next = waiting(page, '3 changes in Shopify')
  await expect(next.locator('[data-step-title]').nth(2)).toHaveText(/^Hold order /)
  await next.locator('[data-step="2"] button[aria-expanded]').click()
  await expect(next.locator('[data-step="2"] [data-item]')).toHaveCount(5)
  await next.getByRole('button', { name: 'Approve all 3 steps' }).click()
  await expect(log(page)).toContainText("That's done.", { timeout: 15_000 })
  await handled(page, OVERSELL, 'All 7 changes done.')
})

test('S2: A fix that stops halfway says what was done, what failed and what never ran', async ({ fx, page }) => {
  await start(page, fx, 'Busy morning', '#/today')
  await expect(frontCard(page)).toBeVisible()
  await turnTo(page, NEGATIVE)
  await dock(page).getByRole('button', { name: 'Try again' }).click()
  await waiting(page, '3 changes in Shopify').getByRole('button', { name: 'Approve all 3 steps' }).click()

  const stopped = named(page, log(page).locator('[data-action-card="failed"]'), '3 changes in Shopify')
  await expect(stopped).toContainText('1 of 3 steps is done. 1 was only partly done. 1 didn’t run.', { timeout: 15_000 })
  await expect(stopped.locator('[data-step-word]')).toHaveText([/Done$/, /Partly done$/, /Didn't run$/])
  await look(stopped.locator('[data-step="2"] [data-step-why]'))
  await look(stopped.locator('[data-step="3"] [data-step-why]'))

  // Only what is left is asked for, on a new card.
  const left = waiting(page, '2 changes in Shopify')
  await look(left.getByRole('heading'))
  await left.getByRole('button', { name: 'Approve all 2 steps' }).click()
  await expect(log(page)).toContainText("That's done.", { timeout: 15_000 })
  await handled(page, NEGATIVE, 'All 6 changes done.')
})

test('S3: You choose where the morning summary goes, and what your agent may change in Shopify', async ({ fx, page }) => {
  await start(page, fx, 'Normal', '#/settings/team-slack')
  await expect(page.getByRole('heading', { level: 1, name: 'Notifications', exact: true })).toBeVisible()
  await main(page).getByRole('combobox', { name: 'Morning summary: Off', exact: true }).click()
  await page.getByRole('option', { name: '#ops-alerts', exact: true }).click()
  const ask = page.getByRole('dialog', { name: 'Post the morning summary in #ops-alerts?' })
  await expect(ask).toContainText('It posts once a day without asking')
  await look(ask.getByRole('heading'))
  await ask.getByRole('button', { name: 'Post it there' }).click()
  await expect(main(page).getByRole('combobox', { name: 'Morning summary: #ops-alerts', exact: true })).toBeVisible()
  await look(main(page).locator('[data-setting="Morning summary"]'))

  await page.evaluate(() => { location.hash = '#/settings/team-ceiling' })
  await expect(page.getByRole('heading', { level: 1, name: 'Shopify', exact: true })).toBeVisible()
  await main(page).getByRole('button', { name: 'Show all 24', exact: true }).click()
  const changes = main(page).locator('[data-permission-group="write"]')
  await expect(changes.getByRole('listitem')).toHaveCount(24)
  for (const action of ['Stop overselling', 'Allow overselling', 'Pause selling', 'Resume selling', 'Hold orders', 'Release order holds']) {
    await expect(changes.getByRole('radiogroup', { name: `Permission for ${action}`, exact: true })).toBeVisible()
  }
  await look(changes.getByText('Stop overselling', { exact: true }))
  await look(changes.getByText('Release order holds', { exact: true }))
})

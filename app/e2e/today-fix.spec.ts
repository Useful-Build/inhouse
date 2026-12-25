// A problem fixed from Today, in the demo: the card's button, the task it opens, "Change something" on the approval card,
// and what Today says once the changes went out. It would fail if:
//  - the button didn't open a task with a card to answer, a second press made a second task, or the card didn't say where the
//    fix stands;
//  - the whole fix weren't one card with one answer that counts its steps, or offered Always allow or Undo;
//  - a step hid anything it changes, couldn't be opened from the keyboard, or said nothing while it ran;
//  - a fix that stopped halfway read as done, hid why, or didn't offer what was left;
//  - Change something lost the words, sent something out, or brought no new version;
//  - the finished card stayed to do, or Today said anything but the counted line;
//  - an agent that answered with nothing to change read as a failure, or took the person's own answers away;
//  - a teammate's fix linked to their private task, a stopped one couldn't be started again, or a missing step had no way to take it;
//  - the form or the dock failed axe, or left the keyboard on the page.
// The strings are the sample data's (src/agent/sample-data/fixes.json), written out: a spec reads no app module.
import AxeBuilder from '@axe-core/playwright'
import type { Locator, Page } from '@playwright/test'
import { expect, test, type Fx } from './support/fx.js'
import { atRest, fontsReady } from './states.js'
import { dock, frontCard, turnTo } from './support/today-ring.js'
import { openRequest } from './support/approvals.js'

const OVERSELL = 'Trail Shell Jacket (M, Olive) is oversold by 5'
const NEGATIVE = 'A product has negative stock'
const LOW_STOCK = 'Ridge 30L Pack runs out in 9 days'
const log = (page: Page) => page.getByRole('log', { name: 'Conversation' })
const cardOf = (page: Page, title: string) => log(page).locator('[data-action-card="waiting"]').filter({ has: page.getByRole('heading', { name: title, exact: true }) })
const step = (card: Locator, n: number) => card.locator(`[data-step="${n}"]`)
/** The button that opens a step. */
const opener = (card: Locator, n: number) => step(card, n).locator('button[aria-expanded]')
const note = (page: Page) => frontCard(page).locator('[data-fix-note]')
/** The note's words alone: its icon is drawn from a word too. */
const noteWords = (page: Page) => note(page).locator(':scope > span').last()
const today = (page: Page) => page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Today', exact: true })
const shot = async (page: Page, name: string) => { await atRest(page); await page.screenshot({ path: test.info().outputPath(`${name}.png`) }) }
const axe = async (page: Page) => {
  await atRest(page)
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
  expect(violations.map(v => `${v.id}: ${v.nodes.map(n => n.target.join(' ')).join(', ')}`)).toEqual([])
}

async function open(page: Page, fx: Fx, scenario: 'Normal' | 'Busy morning', theme: 'light' | 'dark' = 'light') {
  await page.emulateMedia({ colorScheme: theme })
  await fx.seed({ scenario, theme, demo: { ambient: 'Off' } })
  await page.goto('/?demo#/today')
  await expect(frontCard(page)).toBeVisible()
  await fontsReady(page)
  await atRest(page)
}

for (const theme of ['light', 'dark'] as const) {
  test(`${theme}: press, card, change something, approve, counted result`, async ({ fx, page }) => {
    await open(page, fx, 'Normal', theme)
    await turnTo(page, OVERSELL)
    await expect(page.locator('[data-ring-hint]')).toContainText('Nothing changes until you approve it.')
    await axe(page)
    await shot(page, `fix-ready-${theme}`)
    await dock(page).getByRole('button', { name: 'Stop overselling', exact: true }).click()
    await expect(page).toHaveURL(/#\/chats\/c_fix/)
    const task = page.url()

    await expect(page.getByRole('banner').getByText(`Fix: ${OVERSELL}`, { exact: true })).toBeVisible()
    const first = cardOf(page, '2 changes in Shopify')
    await expect(first.locator('[data-card-kicker]')).toHaveText('One approval covers all 2 steps')
    await expect(first.locator('[data-card-actions] button')).toHaveText(['Approve all 2 steps', 'Change something', 'No'])
    await expect(first.locator('[data-step-title]')).toHaveText(['Stop overselling Trail Shell Jacket, M, Olive', 'Tag 5 orders as “Backorder”'])
    // Today says it waits on this person, and its button opens the same task.
    await today(page).click()
    await turnTo(page, OVERSELL)
    await expect(note(page)).toContainText("It's waiting for your answer.")
    await dock(page).getByRole('button', { name: 'Review the fix' }).click()
    await expect(page).toHaveURL(task)

    await first.getByRole('button', { name: 'Change something' }).click()
    const field = first.getByRole('textbox', { name: 'What should change?' })
    await expect(field).toBeFocused()
    await axe(page)
    await shot(page, `change-something-${theme}`)
    await page.keyboard.press('Escape')
    await expect(first.getByRole('button', { name: 'Change something' })).toBeFocused()
    await page.keyboard.press('Enter')
    await field.fill('Tag the 5 orders too, so nobody packs them')
    await first.getByRole('button', { name: 'Send change' }).click()
    await expect(page.locator('[data-toast]').filter({ hasText: 'Sent back. Your Inhouse agent will draft it again.' })).toBeVisible()

    // The new version is one card too, with the hold added.
    const next = cardOf(page, '3 changes in Shopify')
    await expect(next.locator('[data-step]')).toHaveCount(3)
    await axe(page)
    await shot(page, `fix-steps-closed-${theme}`)
    // Every order the yes covers is there to read, opened from the keyboard.
    await opener(next, 2).focus()
    await page.keyboard.press('Enter')
    await expect(opener(next, 2)).toHaveAttribute('aria-expanded', 'true')
    await expect(step(next, 2).locator('[data-item]')).toHaveCount(5)
    await axe(page)
    await shot(page, `fix-steps-open-${theme}`)

    // The same card in Approvals.
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: /^Approvals/ }).click()
    const listed = page.locator('main [data-action-card="waiting"]').filter({ has: page.locator('[data-fix-steps]') })
    await openRequest(page, listed)
    await expect(listed.locator('[data-step]')).toHaveCount(3)
    await expect(listed.locator('[data-card-actions] button')).toHaveText(['Approve all 3 steps', 'Change something', 'No'])
    await axe(page)
    await shot(page, `fix-steps-approvals-${theme}`)
    await page.goBack()
    await expect(page).toHaveURL(task)

    await next.getByRole('button', { name: 'Approve all 3 steps' }).click()
    await expect(page.locator('[data-toast]').filter({ hasText: 'Approved 3 steps. They run one at a time.' })).toBeVisible()
    const card = log(page).locator('[data-action-card]').filter({ has: page.getByRole('heading', { name: '3 changes in Shopify', exact: true }) })
    await expect(card.getByRole('button', { name: /Undo/ })).toHaveCount(0)
    await expect(card).toHaveAttribute('data-action-card', 'sent', { timeout: 15_000 })
    await expect(card.locator('[data-step-word]')).toHaveText([/Done$/, /Done$/, /Done$/])
    await expect(card).toContainText('All 3 steps are done.')
    await expect(log(page)).toContainText("That's done.", { timeout: 15_000 })

    await today(page).click()
    await page.getByRole('tab', { name: /^Handled today/ }).click()
    await expect(frontCard(page)).toHaveAttribute('aria-label', OVERSELL)
    await expect(frontCard(page).locator('[data-band-chip]')).toHaveText('CLOSED')
    await expect(note(page)).toContainText('All 7 changes done.')
    await expect(dock(page).getByRole('button', { name: 'Bring back to To do' })).toHaveCount(0)
    await axe(page)
    await shot(page, `fix-done-${theme}`)
    await dock(page).getByRole('button', { name: 'Open task' }).click()
    await expect(page).toHaveURL(task)
  })
}

for (const theme of ['light', 'dark'] as const) {
  test(`${theme}: a fix that stops halfway says which step, why, and what never ran, then offers what is left`, async ({ fx, page }) => {
    await open(page, fx, 'Busy morning', theme)
    await turnTo(page, NEGATIVE)
    await dock(page).getByRole('button', { name: 'Try again' }).click()
    await expect(page).toHaveURL(/#\/chats\/c_fix/)
    await cardOf(page, '3 changes in Shopify').getByRole('button', { name: 'Approve all 3 steps' }).click()

    const card = log(page).locator('[data-action-card]').filter({ has: page.getByRole('heading', { name: '3 changes in Shopify', exact: true }) })
    await expect(card).toHaveAttribute('data-action-card', 'failed', { timeout: 15_000 })
    await expect(card.locator('[data-card-kicker]')).toHaveText('Stopped at step 2')
    await expect(card).toContainText('1 of 3 steps is done. 1 was only partly done. 1 didn’t run.')
    await expect(card.locator('[data-step-word]')).toHaveText([/Done$/, /Partly done$/, /Didn't run$/])
    // Said without opening the step.
    await expect(step(card, 2).locator('[data-step-why]')).toContainText('3 of 4 went out')
    await expect(step(card, 3).locator('[data-step-why]')).toHaveText('A step before it didn’t finish, so this one didn’t run.')
    await opener(card, 2).click()
    await expect(step(card, 2).locator('[data-item-state="failed"]')).toHaveCount(1)
    await axe(page)
    await shot(page, `fix-steps-halfway-${theme}`)

    const left = cardOf(page, '2 changes in Shopify')
    await left.getByRole('button', { name: 'Approve all 2 steps' }).click()
    await expect(log(page)).toContainText("That's done.", { timeout: 15_000 })
    await today(page).click()
    await page.getByRole('tab', { name: /^Handled today/ }).click()
    await expect(frontCard(page)).toHaveAttribute('aria-label', NEGATIVE)
    await expect(frontCard(page).locator('[data-band-chip]')).toHaveText('CLOSED')
    await expect(note(page)).toContainText('All 6 changes done.')
  })
}

for (const theme of ['light', 'dark'] as const) {
  test(`${theme}: an agent that only answered says so calmly, and the person decides`, async ({ fx, page }) => {
    await open(page, fx, 'Normal', theme)
    await turnTo(page, LOW_STOCK)
    await dock(page).getByRole('button', { name: 'Plan the reorder', exact: true }).click()
    await expect(page).toHaveURL(/#\/chats\/c_fix/)
    const task = page.url()
    await expect(log(page)).toContainText('Nothing has changed.', { timeout: 15_000 })
    await today(page).click()
    await turnTo(page, LOW_STOCK)
    await expect(noteWords(page)).toHaveText('Your Inhouse agent answered in its task. Nothing was changed.')
    await expect(note(page)).toHaveAttribute('data-fix-note', 'check_circle')
    await expect(dock(page).getByRole('button')).toHaveText([/Tomorrow$/, 'Not a problem', /Done$/, 'Open task'])
    await axe(page)
    await shot(page, `fix-answered-${theme}`)
    await dock(page).getByRole('button', { name: 'Open task' }).click()
    await expect(page).toHaveURL(task)
  })
}

test('the other states: a missing step, a teammate at work, and a stopped fix anyone can start again', async ({ fx, page }) => {
  await open(page, fx, 'Busy morning')
  await turnTo(page, 'A chargeback is due in 2 days')
  await expect(note(page)).toContainText("I'll prepare it and walk you through it.")
  await expect(dock(page).getByRole('button', { name: 'Prepare the evidence' })).toBeVisible()

  await turnTo(page, 'Paid orders still not shipped')
  await expect(noteWords(page)).toHaveText('Let your Inhouse agent write to customers in Gorgias (turn on “Create ticket” in Tools).')
  await shot(page, 'fix-missing-step')

  await turnTo(page, 'Returns open with no progress')
  await expect(note(page)).toContainText('Dana Kim is on it.')
  await expect(dock(page).getByRole('button')).toHaveText([/Done$/, 'Ask Inhouse'])
  await shot(page, 'fix-teammate')

  await turnTo(page, NEGATIVE)
  await expect(note(page)).toContainText('2 of 3 done. 1 didn’t go out.')
  await expect(dock(page).getByRole('button', { name: 'Open task' })).toHaveCount(0)
  await axe(page)
  await dock(page).getByRole('button', { name: 'Try again' }).click()
  await expect(page).toHaveURL(/#\/chats\/c_fix/)
})

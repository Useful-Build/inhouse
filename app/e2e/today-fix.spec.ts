// A problem fixed from Today, in the demo: the card's button, the task it opens, "Change something" on the approval card,
// and what Today says once the changes went out. It would fail if:
//  - the button didn't open a task with a card to answer, a second press made a second task, or the card didn't say where the
//    fix stands;
//  - Always allow were offered inside a fix;
//  - Change something lost the words, sent something out, or brought no new version;
//  - the finished card stayed to do, or Today said anything but the counted line;
//  - a teammate's fix linked to their private task, a stopped one couldn't be started again, or a missing step had no way to take it;
//  - the form or the dock failed axe, or left the keyboard on the page.
// The strings are the sample data's (src/agent/sample-data/fixes.json), written out: a spec reads no app module.
import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { expect, test, type Fx } from './support/fx.js'
import { atRest, fontsReady } from './states.js'
import { dock, frontCard, turnTo } from './support/today-ring.js'

const OVERSELL = 'Trail Shell Jacket (M, Olive) is oversold by 5'
const STOP = 'Stop overselling Trail Shell Jacket, M, Olive'
const TAG = 'Tag 5 orders as “Backorder”'
const log = (page: Page) => page.getByRole('log', { name: 'Conversation' })
const cardOf = (page: Page, title: string) => log(page).locator('[data-action-card="waiting"]').filter({ has: page.getByRole('heading', { name: title, exact: true }) })
const note = (page: Page) => frontCard(page).locator('[data-fix-note]')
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

    const first = cardOf(page, STOP)
    await expect(first.locator('[data-card-actions] button')).toHaveText(['Allow once', 'Change something', 'No'])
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

    // The new version: the same change, and the orders.
    await expect(cardOf(page, TAG)).toBeVisible()
    await cardOf(page, STOP).getByRole('button', { name: 'Allow once', exact: true }).click()
    await cardOf(page, TAG).getByRole('button', { name: 'Approve all 5', exact: true }).click()
    await expect(log(page)).toContainText("That's done.")

    await today(page).click()
    await page.getByRole('tab', { name: /^Handled today/ }).click()
    await expect(frontCard(page)).toHaveAttribute('aria-label', OVERSELL)
    await expect(frontCard(page).locator('[data-band-chip]')).toHaveText('CLOSED')
    await expect(note(page)).toContainText('All 6 changes done.')
    await expect(dock(page).getByRole('button', { name: 'Bring back to To do' })).toHaveCount(0)
    await axe(page)
    await shot(page, `fix-done-${theme}`)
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
  await expect(note(page)).toContainText('Turn on “create_ticket” for Gorgias in Tools.')
  await shot(page, 'fix-missing-step')

  await turnTo(page, 'Returns open with no progress')
  await expect(note(page)).toContainText('Dana Kim is on it.')
  await expect(dock(page).getByRole('button')).toHaveText([/Done$/, 'Ask Inhouse'])
  await shot(page, 'fix-teammate')

  await turnTo(page, 'A product has negative stock')
  await expect(note(page)).toContainText('2 of 3 done. 1 didn’t go out.')
  await expect(dock(page).getByRole('button', { name: 'Open task' })).toHaveCount(0)
  await axe(page)
  await dock(page).getByRole('button', { name: 'Try again' }).click()
  await expect(page).toHaveURL(/#\/chats\/c_fix/)
})

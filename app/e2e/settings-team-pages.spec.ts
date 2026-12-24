// Settings > Team memory and Spending limits' Pause (desktop: on a phone these team pages are read-only). Each control does
// what it says; the picks the app keeps (forgotten lines, the rule switch, pause) survive a reload and Reset demo clears
// them. Stage and plan and Run limits left the demo with its stages (decision A13, option B), as they left the product.
import { expect, test, type Fx } from './support/fx.js'
import type { Page } from '@playwright/test'

async function start(page: Page, fx: Fx, hash: string) {
  await fx.seed({})
  await page.goto('/?demo' + hash)
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
}

const main = (page: Page) => page.getByRole('main')
const toast = (page: Page, text: string) => page.locator('[data-toast]').filter({ hasText: text })
const goTo = (page: Page, tab: string) => page.evaluate(t => { location.hash = `#/settings/${t}` }, tab)
/** Reset demo (Normal comes back, Today opens). */
async function resetDemo(page: Page) {
  await page.getByRole('button', { name: /Demo switches/ }).click()
  const switches = page.getByRole('dialog', { name: 'Demo switches' })
  await switches.getByRole('button', { name: 'Reset demo' }).click()
  await expect(page.getByRole('heading', { level: 1 }).first()).toContainText('things need you today')
  await page.getByRole('button', { name: 'Close demo switches' }).click()
}

test('Team memory: the lines, rule switch and Teach are available', async ({ fx, page }) => {
  await start(page, fx, '#/settings/team-memory')
  await expect(main(page).getByText('Kestrel Supply ships in 14 days.')).toBeVisible()
  const forgets = main(page).getByRole('button', { name: 'Forget', exact: true })
  await expect(forgets).toHaveCount(7)
  for (const forget of await forgets.all()) await expect(forget).toBeEnabled()
  await expect(main(page).getByRole('switch', { name: 'Require approval for all team rules' })).toBeEnabled()
  await expect(main(page).getByRole('button', { name: 'Add in a task', exact: true })).toBeEnabled()
})

test('Team memory: Forget (with Undo) and the rule switch work, survive a reload and Reset demo clears them; Add in a task opens a task', async ({ fx, page }) => {
  await start(page, fx, '#/settings/team-memory')
  const first = 'Kestrel Supply ships in 14 days.'
  const forgets = main(page).getByRole('button', { name: 'Forget', exact: true })
  const ask = main(page).getByRole('switch', { name: 'Require approval for all team rules' })
  await expect(forgets).toHaveCount(7)
  await expect(ask).not.toBeChecked()

  // Forget takes the line away and says so; Undo brings it back.
  await forgets.first().click()
  await expect(main(page).getByText(first)).toHaveCount(0)
  await expect(forgets).toHaveCount(6)
  const forgotten = toast(page, "Forgotten. Your Inhouse agent won't use this any more.")
  await expect(forgotten).toBeVisible()
  await forgotten.getByRole('button', { name: 'Undo' }).click()
  await expect(main(page).getByText(first)).toBeVisible()
  await expect(forgets).toHaveCount(7)

  // Forget again and turn the rule switch on: both survive a reload, and the Inhouse agent page counts what is left.
  await forgets.first().click()
  await expect(forgets).toHaveCount(6)
  await ask.click()
  await expect(ask).toBeChecked()
  await page.reload()
  await expect(forgets).toHaveCount(6)
  await expect(main(page).getByText(first)).toHaveCount(0)
  await expect(ask).toBeChecked()
  await goTo(page, 'team-agent')
  await expect(main(page).getByText('Shared rules for suppliers, customers and stock. 6 saved.')).toBeVisible()

  // Reset demo brings every line and the switch back.
  await resetDemo(page)
  await goTo(page, 'team-memory')
  await expect(forgets).toHaveCount(7)
  await expect(main(page).getByText(first)).toBeVisible()
  await expect(ask).not.toBeChecked()
  await page.reload()
  await expect(forgets).toHaveCount(7)
  await expect(ask).not.toBeChecked()

  // Add in chat (the Add a team rule row) opens a new chat with the start of a rule in the field.
  await main(page).getByRole('button', { name: 'Add in a task', exact: true }).click()
  await expect(page.getByRole('textbox', { name: /^(Ask|Message) Inhouse$/ })).toHaveValue('Remember that ')
})

test('Team memory: what waits on the team\'s rules shows beside them; approving a change puts its words in place, approving a retirement takes the rule away', async ({ fx, page }) => {
  await start(page, fx, '#/settings/team-memory')
  const old = 'Reorder when a product has under 21 days of stock.', next = 'Reorder when a product has under 28 days of stock.'
  const retired = 'The Amazon rate card was last updated on Sep 30.'
  await expect(main(page).getByRole('heading', { level: 2, name: 'Pending approval' })).toBeVisible()
  await expect(main(page).getByText(`Now: ${old}`)).toBeVisible()
  await expect(main(page).getByText(`Change to: ${next}`)).toBeVisible()
  // The rule goes on counting as it is until the change is approved.
  await expect(main(page).getByText(old, { exact: true })).toBeVisible()
  await main(page).getByRole('button', { name: `Approve: Change to: ${next}`, exact: true }).click()
  await expect(toast(page, 'Approved. Your Inhouse agent will use this.')).toBeVisible()
  await expect(main(page).getByText(next, { exact: true })).toBeVisible()
  await expect(main(page).getByText(old, { exact: true })).toHaveCount(0)
  await main(page).getByRole('button', { name: `Approve: Retire: ${retired}`, exact: true }).click()
  await expect(toast(page, 'Approved. Your Inhouse agent no longer uses this.')).toBeVisible()
  await expect(main(page).getByText(retired, { exact: true })).toHaveCount(0)
  await expect(main(page).getByRole('heading', { level: 2, name: 'Pending approval' })).toHaveCount(0)
})

test('Spending cap: Pause works, survives a reload and Reset demo clears it', async ({ fx, page }) => {
  await start(page, fx, '#/settings/team-spend')
  const status = (what: 'paused' | 'running') => page.getByRole('status', { name: `Inhouse agent is ${what}`, exact: true })
  const pause = main(page).getByRole('button', { name: 'Pause Inhouse agent', exact: true })
  const resume = main(page).getByRole('button', { name: 'Resume Inhouse agent', exact: true })

  // Pause stops the agent, says so in the top bar and flips the button; Resume undoes it.
  await pause.click()
  await expect(toast(page, 'Your Inhouse agent is paused. Tasks, routines and jobs are stopped.')).toBeVisible()
  await expect(resume).toBeVisible()
  await expect(status('paused')).toBeVisible()
  await resume.click()
  await expect(toast(page, 'Your Inhouse agent is running again')).toBeVisible()
  await expect(pause).toBeVisible()
  await expect(status('paused')).toHaveCount(0)
  await pause.click()
  await expect(status('paused')).toBeVisible()

  // It survives a reload.
  await page.reload()
  await expect(resume).toBeVisible()
  await expect(status('paused')).toBeVisible()

  // Reset demo puts it back to running, and a reload keeps that.
  await resetDemo(page)
  await goTo(page, 'team-spend')
  await expect(pause).toBeVisible()
  await expect(status('paused')).toHaveCount(0)
  await page.reload()
  await expect(pause).toBeVisible()
})

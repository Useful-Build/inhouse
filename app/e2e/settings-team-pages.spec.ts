// Team memory (Plugins > Memory) and Spending limits' Pause (desktop: on a phone that team page is read-only). Each control does
// what it says; the picks the app keeps (forgotten lines, pause) survive a reload and Reset demo clears
// them. Stage and plan and Run limits left the demo with its stages (decision A13, option B), as they left the product.
import { expect, test, type Fx } from './support/fx.js'
import type { Page } from '@playwright/test'
import { main, toast, forgetsOf, goTo, resetDemo } from './support/settings.js'

async function start(page: Page, fx: Fx, hash: string) {
  await fx.seed({})
  await page.goto('/?demo' + hash)
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
}

test('Team memory: the lines and Teach are available, and the page says when a rule counts', async ({ fx, page }) => {
  await start(page, fx, '#/memory')
  await expect(main(page).getByText('Kestrel Supply ships in 14 days. Add a week in November and December, when their port is busy.')).toBeVisible()
  const forgets = forgetsOf(page)
  await expect(forgets).toHaveCount(8)
  for (const forget of await forgets.all()) await expect(forget).toBeEnabled()
  await expect(main(page).getByText('A new one, or a change, counts once an admin approves it.')).toBeVisible()
  await expect(main(page).getByRole('switch')).toHaveCount(0)
  await expect(main(page).getByRole('button', { name: 'Add in a task', exact: true })).toBeEnabled()
})

test('Team memory: Forget (with Undo) works, survives a reload and Reset demo clears it; Add in a task opens a task', async ({ fx, page }) => {
  await start(page, fx, '#/memory')
  const first = 'Kestrel Supply ships in 14 days. Add a week in November and December, when their port is busy.'
  const forgets = forgetsOf(page)
  await expect(forgets).toHaveCount(8)

  // Forget takes the line away and says so; Undo brings it back.
  await forgetsOf(page, first).click()
  await expect(main(page).getByText(first)).toHaveCount(0)
  await expect(forgets).toHaveCount(7)
  const forgotten = toast(page, "Forgotten. Inhouse won't use this any more.")
  await expect(forgotten).toBeVisible()
  await forgotten.getByRole('button', { name: 'Undo' }).click()
  await expect(main(page).getByText(first)).toBeVisible()
  await expect(forgets).toHaveCount(8)

  // Forget again: it survives a reload.
  await forgetsOf(page, first).click()
  await expect(forgets).toHaveCount(7)
  await page.reload()
  await expect(forgets).toHaveCount(7)
  await expect(main(page).getByText(first)).toHaveCount(0)

  // Reset demo brings every line back.
  await resetDemo(page)
  // Its old address, from when it was a Settings page.
  await goTo(page, 'team-memory')
  await expect(page).toHaveURL(/#\/memory$/)
  await expect(forgets).toHaveCount(8)
  await expect(main(page).getByText(first)).toBeVisible()
  await page.reload()
  await expect(forgets).toHaveCount(8)

  // Add in a task opens a new task with the start of a rule in the field.
  await main(page).getByRole('button', { name: 'Add in a task', exact: true }).click()
  await expect(page.getByRole('textbox', { name: /^(Ask|Message) Inhouse$/ })).toHaveValue('Remember for the team that ')
})

test('Team memory: what waits on the team\'s rules shows beside them; approving a change puts its words in place, approving a retirement takes the rule away', async ({ fx, page }) => {
  await start(page, fx, '#/memory')
  const old = 'Reorder when a product has under 21 days of stock.', next = 'Reorder when a product has under 28 days of stock.'
  const retired = 'The Amazon rate card was last updated on Sep 30.'
  await expect(main(page).getByRole('heading', { level: 2, name: /^Waiting for you/ })).toBeVisible()
  const change = main(page).getByRole('article').filter({ hasText: 'Change' })
  await expect(change.getByText(`Before: ${old} After: ${next}`)).toBeAttached()
  await expect(change.locator('del')).toHaveText('21')
  await expect(change.locator('ins')).toHaveText('28')
  // The rule goes on counting as it is until the change is approved.
  await expect(main(page).getByText(old, { exact: true })).toBeVisible()
  await main(page).getByRole('button', { name: `Approve: Change to: ${next}`, exact: true }).click()
  await expect(toast(page, 'Approved. Inhouse uses it in every task from now on.')).toBeVisible()
  await expect(main(page).getByText(next, { exact: true })).toBeVisible()
  await expect(main(page).getByText(old, { exact: true })).toHaveCount(0)
  await main(page).getByRole('button', { name: `Forget it: ${retired}`, exact: true }).click()
  await expect(toast(page, "Forgotten. Inhouse won't use it any more.")).toBeVisible()
  await expect(main(page).getByText(retired, { exact: true })).toHaveCount(0)
  // A new one holds a street address, so its card says so; rejected, nothing waits any more.
  const added = 'Wholesale returns go to Dock 4, 218 Harbor Road, not to ShipBob.'
  await expect(main(page).getByRole('article').filter({ hasText: added })).toContainText('Has contact details')
  await main(page).getByRole('button', { name: `Reject: ${added}`, exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Reject', exact: true }).click()
  await expect(toast(page, "Rejected. Inhouse won't use it.")).toBeVisible()
  await expect(main(page).getByRole('heading', { level: 2, name: /^Waiting for you/ })).toHaveCount(0)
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

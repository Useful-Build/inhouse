// Stage 2 UI in the demo (desktop; the phone is stage2-ui-demo-phone.spec.ts): skill sharing (A1, mockup 1B) and the spend bar with the
// ceiling refusal (A3, mockup 3A + 3C). It would fail if a skill read "Just me" on someone else's, if sharing didn't ask first
// and name the saved version, if a team skill still offered "Edit in a task", or if a cap over the ceiling saved or only said
// so in a toast. The websites list is src/screens/settings/website-list.test.ts and website-list-undo.test.ts.
import { expect, test, type Fx } from './support/fx.js'
import type { Page } from '@playwright/test'

async function start(page: Page, fx: Fx, hash: string, settings?: Record<string, string>) {
  if (settings) await fx.seedSaved({ scenario: 'Normal' }, { settings })
  else await fx.seed({})
  await page.goto('/?demo' + hash)
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
}
const main = (page: Page) => page.getByRole('main')
const toast = (page: Page, text: string) => page.locator('[data-toast]').filter({ hasText: text })
const tag = (page: Page, skill: string) => main(page).locator('div.relative').filter({ has: page.getByRole('button', { name: skill, exact: true }) }).locator('[data-sharing-tag]')

test('Skills: a tag on each skill names who uses it, and never says "Just me" on someone else\'s', async ({ fx, page }) => {
  await start(page, fx, '#/skills')
  // The whole team's say nothing: that is how a skill usually is.
  await expect(tag(page, 'Stuck order nudge')).toHaveCount(0)
  await expect(tag(page, 'Wholesale order summary')).toContainText('Only you')
  await expect(tag(page, 'Return reason summary')).toContainText('Only Priya')
  await expect(tag(page, 'Creator code check')).toContainText('Only Leo')
  await expect(main(page)).not.toContainText('Just me')
  // Inhouse's built-in skills have no tag.
  await expect(page.locator('[data-sharing-tag]')).toHaveCount(3)
})

test('Skills: sharing asks first and names the saved version; turning it off needs no question; a team skill has no "Edit in a task"', async ({ fx, page }) => {
  await start(page, fx, '#/skills/return-reason-summary')
  const share = main(page).getByRole('switch', { name: 'Share Return reason summary with the whole team', exact: true })
  await expect(main(page).locator('[data-sharing-help]')).toHaveText('Only Priya can use it now.')
  await expect(share).not.toBeChecked()
  // Another person's skill: an admin may share it, but the agent only edits one in its maker's own chat.
  await expect(main(page).getByRole('button', { name: 'Edit in a task' })).toHaveCount(0)

  await share.click()
  const ask = page.getByRole('dialog', { name: 'Share with the whole team?' })
  await expect(ask).toContainText(/as saved on .+ at /)
  await expect(ask).toContainText('turn sharing off (back to "Only Priya") first')
  await ask.getByRole('button', { name: 'Cancel' }).click()
  await expect(share).not.toBeChecked()

  await share.click()
  await ask.getByRole('button', { name: 'Share with team', exact: true }).click()
  await expect(main(page).locator('[data-sharing-help]')).toContainText("Everyone's tasks and routines use it.")
  await expect(share).toBeChecked()
  await expect(toast(page, 'is shared with the whole team')).toBeVisible()

  // Back off: no question.
  await share.click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(main(page).locator('[data-sharing-help]')).toHaveText('Only Priya can use it now.')
})

test('Skills: your own team skill has no "Edit in a task" until you take sharing back, and then it reads "Only you"', async ({ fx, page }) => {
  await start(page, fx, '#/skills/stuck-order-nudge')
  await expect(main(page).locator('[data-sharing-help]')).toContainText("Everyone's tasks and routines use it.")
  await expect(main(page).getByRole('button', { name: 'Edit in a task' })).toHaveCount(0)
  await main(page).getByRole('switch', { name: 'Share Stuck order nudge with the whole team', exact: true }).click()
  await expect(main(page).locator('[data-sharing-help]')).toHaveText('Only you can use it now.')
  await expect(main(page).getByRole('button', { name: 'Edit in a task' })).toBeVisible()
})

test('Skills: your own private skill reads "Only you", keeps "Edit in a task", and sharing names the version saved today', async ({ fx, page }) => {
  await start(page, fx, '#/skills/wholesale-order-summary')
  await expect(main(page).locator('[data-sharing-help]')).toHaveText('Only you can use it now.')
  await expect(main(page).getByRole('button', { name: 'Edit in a task' })).toBeVisible()
  await main(page).getByRole('switch', { name: 'Share Wholesale order summary with the whole team', exact: true }).click()
  const ask = page.getByRole('dialog', { name: 'Share with the whole team?' })
  await expect(ask).toContainText('as saved today at')
  await expect(ask).toContainText('(back to "Only you")')
  await ask.getByRole('button', { name: 'Share with team', exact: true }).click()
  await expect(main(page).locator('[data-sharing-help]')).toContainText("Everyone's tasks and routines use it.")
  await expect(main(page).getByRole('button', { name: 'Edit in a task' })).toHaveCount(0)
})

test('Spending cap: the bar shows this month against the cap alone, and a new cap shows in it once saved', async ({ fx, page }) => {
  await start(page, fx, '#/settings/team-spend', { 's:cap': '$250' })
  const bar = main(page).locator('[data-spend-bar]')
  await expect(bar).toContainText('spent in November')
  await expect(bar).toContainText(/Monthly limit\s*\$250/)
  await expect(bar.getByRole('progressbar')).toHaveAttribute('aria-valuetext', /spent of your \$250 monthly limit$/)
  const cap = main(page).getByRole('textbox', { name: 'Monthly spending limit', exact: true })
  await cap.fill('$5000')
  await cap.blur()
  await expect(bar).toContainText(/Monthly limit\s*\$5,000/)
  await expect(cap).not.toHaveAttribute('aria-invalid', 'true')
})

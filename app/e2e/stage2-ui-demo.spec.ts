// Stage 2 UI in the demo (desktop; the phone is stage2-ui-demo-phone.spec.ts): skill sharing (A1, mockup 1B), the websites
// list (A2, mockup 2B) and the spend bar with the ceiling refusal (A3, mockup 3A + 3C). It would fail if a skill read
// "Just me" on someone else's, if sharing didn't ask first and name the saved version, if a team skill still offered
// "Edit in a chat", if a pasted link added its path, or if a cap over the ceiling saved or only said so in a toast.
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
  await expect(tag(page, 'Stuck order nudge')).toContainText('Whole team')
  await expect(tag(page, 'Wholesale order summary')).toContainText('Only you')
  await expect(tag(page, 'Return reason summary')).toContainText('Only Priya')
  await expect(tag(page, 'Creator code check')).toContainText('Only Leo')
  await expect(main(page)).not.toContainText('Just me')
  // The Inhouse team's own skills have no tag.
  await expect(page.locator('[data-sharing-tag]')).toHaveCount(4)
})

test('Skills: sharing asks first and names the saved version; turning it off needs no question; a team skill has no "Edit in a chat"', async ({ fx, page }) => {
  await start(page, fx, '#/skills/return-reason-summary')
  const share = main(page).getByRole('switch', { name: 'Share Return reason summary with the whole team', exact: true })
  await expect(main(page).locator('[data-sharing-label]')).toHaveText('Only Priya')
  await expect(share).not.toBeChecked()
  // Another person's skill: an admin may share it, but the agent only edits one in its maker's own chat.
  await expect(main(page).getByRole('button', { name: 'Edit in a chat' })).toHaveCount(0)

  await share.click()
  const ask = page.getByRole('dialog', { name: 'Share with the whole team?' })
  await expect(ask).toContainText(/as saved on .+ at /)
  await expect(ask).toContainText('turn sharing off (back to "Only Priya") first')
  await ask.getByRole('button', { name: 'Cancel' }).click()
  await expect(share).not.toBeChecked()

  await share.click()
  await ask.getByRole('button', { name: 'Share with team', exact: true }).click()
  await expect(main(page).locator('[data-sharing-label]')).toHaveText('Whole team')
  await expect(share).toBeChecked()
  await expect(toast(page, 'is shared with the whole team')).toBeVisible()

  // Back off: no question.
  await share.click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(main(page).locator('[data-sharing-label]')).toHaveText('Only Priya')
})

test('Skills: your own team skill has no "Edit in a chat" until you take sharing back, and then it reads "Only you"', async ({ fx, page }) => {
  await start(page, fx, '#/skills/stuck-order-nudge')
  await expect(main(page).locator('[data-sharing-label]')).toHaveText('Whole team')
  await expect(main(page).getByRole('button', { name: 'Edit in a chat' })).toHaveCount(0)
  await main(page).getByRole('switch', { name: 'Share Stuck order nudge with the whole team', exact: true }).click()
  await expect(main(page).locator('[data-sharing-label]')).toHaveText('Only you')
  await expect(main(page).getByRole('button', { name: 'Edit in a chat' })).toBeVisible()
})

test('Skills: your own private skill reads "Only you", keeps "Edit in a chat", and sharing names the version saved today', async ({ fx, page }) => {
  await start(page, fx, '#/skills/wholesale-order-summary')
  await expect(main(page).locator('[data-sharing-label]')).toHaveText('Only you')
  await expect(main(page)).toContainText('Only your chats use it.')
  await expect(main(page).getByRole('button', { name: 'Edit in a chat' })).toBeVisible()
  await main(page).getByRole('switch', { name: 'Share Wholesale order summary with the whole team', exact: true }).click()
  const ask = page.getByRole('dialog', { name: 'Share with the whole team?' })
  await expect(ask).toContainText('as saved today at')
  await expect(ask).toContainText('(back to "Only you")')
  await ask.getByRole('button', { name: 'Share with team', exact: true }).click()
  await expect(main(page).locator('[data-sharing-label]')).toHaveText('Whole team')
  await expect(main(page).getByRole('button', { name: 'Edit in a chat' })).toHaveCount(0)
})

test('Websites: a list with Remove, a pasted link shows the site it adds, a bad name is refused under the field, and it survives a reload', async ({ fx, page }) => {
  await start(page, fx, '#/settings/team-agent')
  const sites = main(page).getByRole('region', { name: 'Websites it may read', exact: true })
  const field = sites.getByRole('textbox', { name: 'Add a website', exact: true })
  const add = sites.getByRole('button', { name: 'Add website', exact: true })
  await expect(sites).toContainText('northlineoutdoor.com')
  await expect(add).toBeDisabled()

  await field.fill('https://www.kestrelsupply.com/wholesale/catalog')
  // The host as pasted (www kept): the server and the runner match hosts exactly. Its bare name comes as a second row (S-27).
  await expect(sites).toContainText('Adds www.kestrelsupply.com and kestrelsupply.com')
  await add.click()
  await expect(sites.getByRole('button', { name: 'Remove www.kestrelsupply.com', exact: true })).toBeVisible()
  await expect(sites.getByRole('button', { name: 'Remove kestrelsupply.com', exact: true })).toBeVisible()
  await expect(field).toHaveValue('')

  await field.fill('https://WWW.kestrelsupply.com/other')
  await expect(sites).toContainText('www.kestrelsupply.com is already on the list.')
  await expect(add).toBeDisabled()
  await field.fill('http://10.0.0.1/admin')
  await expect(sites).toContainText('Use a website name like example.com, not an address.')
  await field.fill('https://erp.local/login')
  await expect(sites).toContainText('erp.local is a name inside a network')
  await expect(add).toBeDisabled()

  await page.reload()
  await expect(sites).toContainText('www.kestrelsupply.com')
  // Each half of the pair comes off on its own.
  await sites.getByRole('button', { name: 'Remove kestrelsupply.com', exact: true }).click()
  await expect(sites.getByRole('button', { name: 'Remove kestrelsupply.com', exact: true })).toHaveCount(0)
  await expect(sites.getByRole('button', { name: 'Remove www.kestrelsupply.com', exact: true })).toBeVisible()
  await sites.getByRole('button', { name: 'Remove ups.com', exact: true }).click()
  await expect(sites.getByRole('button', { name: 'Remove ups.com', exact: true })).toHaveCount(0)
  await expect(toast(page, 'Removed ups.com')).toBeVisible()
  // Undo puts back only ups.com, onto the list as it is now: a site added since stays.
  // dhl.com isn't in the demo's sample list (fedex.com already is).
  await field.fill('dhl.com')
  await add.click()
  await expect(sites.getByRole('button', { name: 'Remove dhl.com', exact: true })).toBeVisible()
  await toast(page, 'Removed ups.com').getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(sites.getByRole('button', { name: 'Remove ups.com', exact: true })).toBeVisible()
  await expect(sites.getByRole('button', { name: 'Remove dhl.com', exact: true })).toBeVisible()
})

test('Spending cap: the bar shows this month against the cap and the plan limit, and a cap over the limit is refused under the field', async ({ fx, page }) => {
  await start(page, fx, '#/settings/team-spend', { 's:cap': '$250', 's:cap_ceiling': '$500' })
  const bar = main(page).locator('[data-spend-bar]')
  await expect(bar).toContainText('spent in November')
  await expect(bar).toContainText(/Your cap\s*\$250/)
  await expect(bar).toContainText(/Plan allows\s*\$500/)
  await expect(bar.getByRole('progressbar')).toHaveAttribute('aria-valuetext', /spent of your \$250 cap, and your plan allows up to \$500/)

  const cap = main(page).getByRole('textbox', { name: 'Monthly cap', exact: true })
  // It says so as it's typed, before the field loses focus, and offers a way to ask for more.
  await cap.fill('$800')
  await expect(main(page)).toContainText("That's over your plan's $500, so it isn't saved.")
  await expect(cap).toHaveAttribute('aria-invalid', 'true')
  await cap.blur()
  await expect(main(page)).toContainText("That's over your plan's $500, so it isn't saved.")
  await main(page).getByRole('button', { name: 'Ask to raise it', exact: true }).click()
  const team = page.getByRole('dialog', { name: 'Your Inhouse team' })
  await expect(team.getByRole('textbox', { name: 'Details' })).toHaveValue("Please raise our plan's monthly limit. We'd like a cap of $800.")
  await page.keyboard.press('Escape')
  await expect(team).toHaveCount(0)
  // Nothing was saved: the bar still reads the old cap.
  await expect(bar).toContainText(/Your cap\s*\$250/)
  await cap.fill('$400')
  await cap.blur()
  await expect(bar).toContainText(/Your cap\s*\$400/)
  await expect(main(page)).not.toContainText("That's over your plan")
})

test('Spending cap: with no ceiling the bar has just the cap, and a cap can be anything', async ({ fx, page }) => {
  await start(page, fx, '#/settings/team-spend')
  const bar = main(page).locator('[data-spend-bar]')
  await expect(bar).toContainText('Your cap')
  await expect(bar).not.toContainText('Plan allows')
  const cap = main(page).getByRole('textbox', { name: 'Monthly cap', exact: true })
  await cap.fill('$5000')
  await cap.blur()
  await expect(main(page)).not.toContainText("That's over your plan")
})

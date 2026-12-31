// Page actions: a routine's details and actions, a skill's page and its on switch, Library sort, row menu and
// viewer stepping, and Settings' Admin confirm and field checks. Each flow reloads to prove what was saved.
import { expect, test, type Fx } from './support/fx.js'
import { showAll } from './support/show-all.js'
import type { Page } from '@playwright/test'
import { atRest } from './states.js'
import { savedMark } from './support/settings.js'

async function start(page: Page, fx: Fx, hash: string) {
  await fx.seed({ demo: { ambient: 'Always' } })
  await page.goto('/?demo' + hash)
}
const shot = async (page: Page, name: string) => { await atRest(page); await page.screenshot({ path: test.info().outputPath(`${name}.png`) }) }
const toast = (page: Page, text: string) => page.locator('[data-toast]').filter({ hasText: text })

test("Routines: a team routine's row shows its last run's tools, write and waiting question", async ({ fx, page }) => {
  await start(page, fx, '#/routines')
  const amazon = page.getByRole('listitem').filter({ has: page.getByRole('button', { name: 'Amazon payout check', exact: true }) })
  await expect(amazon).toContainText('3 tools · Posts to Slack')
  await expect(amazon.getByRole('img', { name: 'Uses Amazon, Xero and Slack' })).toBeVisible()
  const refund = page.getByRole('listitem').filter({ has: page.getByRole('button', { name: 'Refund ticket watch', exact: true }) })
  await expect(refund).toContainText('Waiting on Dana to answer a question')
})

test("Routines: a run's deep link survives a reload, and Back walks run, routine, list", async ({ fx, page }) => {
  const hash = '#/routines/routine-amazon-payout-check/runs/rc_amazon-payout-check-0'
  await start(page, fx, hash)
  const run = page.getByRole('dialog', { name: 'Amazon payout check' })
  await expect(run.locator('[data-run-report]')).toContainText('The settlement for Oct 30 to Nov 12 paid $18,420.')
  await expect.poll(() => page.evaluate(() => location.hash)).toBe(hash)
  await page.reload()
  await expect(page.getByRole('dialog', { name: 'Amazon payout check' }).locator('[data-run-report]')).toContainText('The settlement for Oct 30 to Nov 12 paid $18,420.')
  await expect.poll(() => page.evaluate(() => location.hash)).toBe(hash)
  await page.getByRole('dialog', { name: 'Amazon payout check' }).getByRole('button', { name: 'Amazon payout check', exact: true }).click()
  const routine = page.getByRole('dialog', { name: 'Amazon payout check' })
  await expect.poll(() => page.evaluate(() => location.hash)).toBe('#/routines/routine-amazon-payout-check')
  await expect(routine.getByRole('list', { name: 'Last runs' })).toBeVisible()
  await routine.getByRole('button', { name: 'Close' }).click()
  await expect.poll(() => page.evaluate(() => location.hash)).toBe('#/routines')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('heading', { level: 1, name: 'Routines' })).toBeVisible()
})

// The built-in check's turn answers with Today's cards, not words: its run opens with a report written from those cards.
test("Routines: the built-in check's run opens with a report that names each card it found", async ({ fx, page }) => {
  await start(page, fx, '#/routines')
  await page.getByRole('button', { name: 'Morning check', exact: true }).click()
  const sheet = page.getByRole('dialog', { name: 'Morning check' })
  await sheet.getByRole('list', { name: 'Last runs' }).getByRole('button', { name: /Found 5 things/ }).click()
  const report = sheet.locator('[data-run-report]')
  await expect(report).toContainText('I checked Shopify, Gorgias and ShipBob and found 5 things for Today.')
  await expect(report.getByRole('listitem')).toHaveCount(5)
  await expect(report.getByRole('listitem').first()).toContainText('Trail Shell Jacket (M, Olive) is oversold by 5')
  await expect(report.getByRole('listitem').first()).toContainText('Next: Stop overselling the Olive M variant')
  await expect(sheet).not.toContainText("This run didn't write a report.")
  await sheet.getByRole('button', { name: 'Ask about this' }).click()
  await expect(page.locator('[data-composer]')).toContainText('found 5 things for Today')
})

// The built-in check's sheet says what it reads in one folded line. An Admin opens it and switches a tool off for the
// check; a Member opens the same line and reads the list.
test("Routines: the built-in check's Reads opens folded, an Admin switches a tool off, it stays off after a reload, and a Member only reads the list", async ({ fx, page }) => {
  await start(page, fx, '#/routines')
  const row = page.getByRole('listitem').filter({ has: page.getByRole('button', { name: 'Morning check', exact: true }) })
  await expect(row.getByRole('img', { name: 'Reads Shopify, ShipBob and Gorgias' })).toBeVisible()
  await page.getByRole('button', { name: 'Morning check', exact: true }).click()
  const sheet = page.getByRole('dialog', { name: 'Morning check' })
  const fold = sheet.getByRole('button', { name: /^Reads(\s*\d+ off)?$/ })
  const reads = sheet.getByRole('list', { name: 'Tools this check reads' })
  // Folded as the sheet opens: one line, nothing off to say, no list, and Last runs in view.
  await expect(fold).toHaveAttribute('aria-expanded', 'false')
  await expect(fold).toHaveAccessibleName('Reads')
  // The folded line shows the logos the routine's row shows: the store and the two tools the check has kinds for. The
  // sample brand's Amazon, Xero and Meta Ads are connected for tasks, and the check never reads them.
  const stack = sheet.locator('[data-check-reads-logos] > *')
  await expect(stack).toHaveCount(3)
  const logoCount = await stack.count()
  await expect(reads).toHaveCount(0)
  await expect(sheet.getByRole('switch', { name: /in this check$/ })).toHaveCount(0)
  await expect(sheet.getByRole('list', { name: 'Last runs' })).toBeInViewport()
  // It opens from the keyboard, and the button names the region it opened.
  await fold.focus()
  await page.keyboard.press('Enter')
  await expect(fold).toHaveAttribute('aria-expanded', 'true')
  const region = await fold.getAttribute('aria-controls')
  expect(region).toBeTruthy()
  await expect(sheet.locator(`[id="${region}"]`).getByRole('list', { name: 'Tools this check reads' })).toBeVisible()
  // With every tool on, one row for each logo on the routine's row. The store is always read and has no switch; the tools the check can leave out each have one, on.
  await expect(reads.getByRole('listitem')).toHaveCount(logoCount)
  await expect(reads.getByRole('listitem')).toHaveText(['ShopifyAlways read', 'Gorgias', 'ShipBob'])
  await expect(reads.getByRole('switch')).toHaveCount(2)
  await expect(reads.getByRole('listitem').filter({ hasText: /Amazon|Xero|Meta Ads/ })).toHaveCount(0)
  await expect(reads.locator('[data-check-read="shopify"]').getByRole('switch')).toHaveCount(0)
  const gorgias = reads.getByRole('switch', { name: 'Read Gorgias in this check' })
  await expect(gorgias).toBeChecked()
  await gorgias.click()
  await expect(gorgias).not.toBeChecked()
  await expect(toast(page, 'This check stops reading Gorgias at its next run.')).toBeVisible()
  await expect(reads.getByRole('switch', { name: 'Read ShipBob in this check' })).toBeChecked()
  await expect(fold).toHaveAccessibleName(/^Reads\s*1 off$/)
  // It folds again on a click, and the folded line still says one tool is left out.
  await fold.click()
  await expect(fold).toHaveAttribute('aria-expanded', 'false')
  await expect(reads).toHaveCount(0)
  await expect(fold).toHaveAccessibleName(/^Reads\s*1 off$/)
  await expect(stack).toHaveCount(2)
  // The routine's row stops counting it.
  await sheet.getByRole('button', { name: 'Close' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const rowLogos = row.getByRole('img', { name: 'Reads Shopify and ShipBob' })
  await expect(rowLogos).toBeVisible()
  await expect(rowLogos.locator('> *')).toHaveCount(2)
  await expect(row).toContainText('2 tools')

  await page.reload()
  await page.getByRole('button', { name: 'Morning check', exact: true }).click()
  await expect(fold).toHaveAttribute('aria-expanded', 'false')
  await expect(fold).toHaveAccessibleName(/^Reads\s*1 off$/)
  await fold.click()
  await expect(sheet.getByRole('switch', { name: 'Read Gorgias in this check' })).not.toBeChecked()
  await expect(sheet.getByRole('switch', { name: 'Read ShipBob in this check' })).toBeChecked()

  // A Member gets the same line, folded again though it was left open, and reads where each tool stands with no switch to try.
  await sheet.getByRole('button', { name: 'Close' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.getByRole('button', { name: /^Demo switches:/ }).click()
  const panel = page.getByRole('dialog', { name: 'Demo switches' })
  await panel.getByRole('radio', { name: 'Member', exact: true }).click()
  await panel.getByRole('button', { name: 'Close demo switches' }).click()
  await expect(panel).toHaveCount(0)
  await page.getByRole('button', { name: 'Morning check', exact: true }).click()
  await expect(fold).toHaveAttribute('aria-expanded', 'false')
  await expect(fold).toHaveAccessibleName(/^Reads\s*1 off$/)
  await fold.click()
  await expect(reads.getByRole('listitem')).toHaveText(['ShopifyAlways read', 'GorgiasOff', 'ShipBobRead'])
  await expect(reads.getByRole('switch')).toHaveCount(0)
  await expect(sheet.locator('[data-check-reads]')).toContainText('Only admins can change what this check reads.')
})

test("Routines: what the agent was told opens from the routine's sheet and from its card in the task, as plain text", async ({ fx, page }) => {
  await start(page, fx, '#/routines')
  await page.getByRole('button', { name: 'Amazon payout check', exact: true }).click()
  const sheet = page.getByRole('dialog', { name: 'Amazon payout check' })
  const fold = sheet.getByRole('button', { name: 'What the agent was told' })
  const told = sheet.getByRole('region', { name: 'What the agent was told: Amazon payout check' })
  await expect(fold).toHaveAttribute('aria-expanded', 'false')
  await expect(told).toHaveCount(0)
  // By keyboard: the fold opens, and the next Tab lands on the text, so a long one scrolls.
  await fold.focus()
  await page.keyboard.press('Enter')
  await expect(fold).toHaveAttribute('aria-expanded', 'true')
  await expect(told).toContainText("Read yesterday's Amazon payouts and the matching bank lines in Xero.")
  await expect(told).toContainText('If every payout matches, say so in one line and post nothing.')
  await page.keyboard.press('Tab')
  await expect(told).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Enter')
  await expect(told).toHaveCount(0)
  // A built-in check runs no instruction of its own, so its sheet offers none.
  await sheet.getByRole('button', { name: 'Close' }).click()
  await page.getByRole('button', { name: 'Morning check', exact: true }).click()
  const check = page.getByRole('dialog', { name: 'Morning check' })
  await expect(check.getByRole('list', { name: 'Last runs' })).toBeVisible()
  await expect(check.getByRole('button', { name: 'What the agent was told' })).toHaveCount(0)

  // The card in the task that made a routine offers the same, under its switch.
  await page.goto('/?demo#/chats/stuck')
  const card = page.locator('[data-routine-card]').filter({ hasText: 'Stuck orders check' })
  await expect(card.getByRole('switch', { name: 'Stuck orders check on or off' })).toBeVisible()
  await card.getByRole('button', { name: 'What the agent was told' }).click()
  await expect(card.getByRole('region', { name: 'What the agent was told: Stuck orders check' })).toContainText("Only read. Don't change an order or message a customer.")
})

test("Activity: a routine run's line opens its report", async ({ fx, page }) => {
  await start(page, fx, '#/activity')
  await showAll(page, page.locator('button[data-activity-row]'))
  await page.locator('button[data-activity-row]').filter({ hasText: 'Saved the weekly numbers report' }).click()
  const sheet = page.getByRole('dialog')
  await sheet.getByRole('button', { name: 'Open run report' }).click()
  const run = page.getByRole('dialog', { name: 'Weekly numbers report' })
  await expect(run.locator('[data-run-report]')).toContainText('$61,840')
  await expect.poll(() => page.evaluate(() => location.hash)).toBe('#/routines/routine-weekly-numbers-report/runs/rc_weekly-numbers-report-0')
})

// A run's line opens what the run wrote. The run is the team's to read, so there's nowhere to type; Ask about
// this starts the person's own chat with the report as its quote.
test("Routines: a run opens its report, read-only, and Ask about this starts the person's own chat with it", async ({ fx, page }) => {
  await start(page, fx, '#/routines')
  const name = 'Amazon payout check'
  await page.getByRole('button', { name, exact: true }).click()
  const sheet = page.getByRole('dialog', { name })
  const open = () => sheet.getByRole('list', { name: 'Last runs' }).getByRole('button', { name: /Found a \$1,240 gap/ }).click()
  await open()
  await expect(sheet.locator('[data-run-meta]')).toContainText('Finished')
  await expect(sheet.locator('[data-run-report]')).toContainText('The settlement for Oct 30 to Nov 12 paid $18,420.')
  await expect(sheet.getByRole('textbox')).toHaveCount(0)
  await shot(page, 'routine-run')

  // Back shows the routine again, with focus on the sheet's heading.
  await sheet.getByRole('button', { name, exact: true }).click()
  await expect(sheet.getByRole('list', { name: 'Last runs' })).toBeVisible()
  await expect(sheet.getByRole('heading', { name, exact: true })).toBeFocused()

  await open()
  await sheet.getByRole('button', { name: 'Ask about this' }).click()
  await expect(sheet).toHaveCount(0)
  // A new chat: the report is the composer's quote, and nothing is sent until the person asks.
  const composer = page.locator('[data-composer]')
  await expect(composer).toContainText('Replying to Inhouse agent')
  await expect(composer).toContainText('The settlement for Oct 30 to Nov 12 paid $18,420.')
  await expect(composer.getByRole('textbox')).toHaveValue('')
})

test('Routines: details, Pause, Run now, Delete with confirm and Undo, and all of it survives a reload', async ({ fx, page }) => {
  await start(page, fx, '#/routines')
  await expect(page.getByRole('heading', { level: 1, name: 'Routines' })).toBeVisible()
  const name = 'Amazon payout check'
  // The row says whether it's on; its switch is in the sheet.
  const status = page.getByRole('listitem').filter({ has: page.getByRole('button', { name, exact: true }) }).locator('[data-routine-status]')
  await expect(status).toHaveText('On')

  // The row opens its details: schedule, what it does, last runs and the actions.
  await page.getByRole('button', { name, exact: true }).click()
  let sheet = page.getByRole('dialog', { name })
  await expect(sheet).toBeVisible()
  await expect(sheet).toContainText('Compares each Amazon payout with what Xero expected.')
  await expect(sheet).toContainText('Every day at 6:00 AM')
  await expect(sheet.getByRole('list', { name: 'Last runs' })).toContainText('Found a $1,240 gap')
  await shot(page, 'routine-sheet')

  // The sheet's On switch pauses it: the toast says so and the switch is off.
  const sheetSwitch = sheet.getByRole('switch', { name: `${name} on or off` })
  await expect(sheetSwitch).toBeChecked()
  await sheetSwitch.click()
  await expect(toast(page, `Paused ${name}`)).toBeVisible()
  await expect(sheetSwitch).not.toBeChecked()
  await expect(sheet).toContainText("Off. It won't run until you turn it on.")

  // Run now adds a line at the top of the last runs.
  await sheet.getByRole('button', { name: 'Run now' }).click()
  await expect(toast(page, `${name} is running now`)).toBeVisible()
  await expect(sheet.getByRole('list', { name: 'Last runs' }).getByRole('listitem').first()).toContainText('Run now')
  await page.keyboard.press('Escape')
  await expect(sheet).toHaveCount(0)
  // Focus goes back to the row that opened the sheet.
  await expect(page.getByRole('button', { name, exact: true })).toBeFocused()
  await expect(status).toHaveText('Off')
  // The Close button gives focus back too.
  await page.getByRole('button', { name: 'Monday reorder list', exact: true }).click()
  await page.getByRole('dialog', { name: 'Monday reorder list' }).getByRole('button', { name: 'Close' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Monday reorder list', exact: true })).toBeFocused()

  // A Morning check run links to its steps.
  await page.getByRole('button', { name: 'Morning check', exact: true }).click()
  sheet = page.getByRole('dialog', { name: 'Morning check' })
  await sheet.getByRole('button', { name: 'Steps', exact: true }).first().click()
  await expect(page.getByRole('dialog', { name: /What your Inhouse agent did/ })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)

  // Delete from the row menu asks first; Cancel keeps it, Delete removes it, Undo brings it back.
  const actions = page.getByRole('button', { name: `Actions for ${name}` })
  await actions.click()
  await page.getByRole('menu', { name: 'Routine actions' }).getByRole('menuitem', { name: 'Delete' }).click()
  const ask = page.getByRole('dialog', { name: 'Delete routine' })
  await expect(ask).toContainText(`Delete ${name}?`)
  await shot(page, 'routine-delete-confirm')
  await ask.getByRole('button', { name: 'Cancel' }).click()
  await expect(ask).toHaveCount(0)
  await expect(page.getByRole('button', { name, exact: true })).toBeVisible()
  await actions.click()
  await page.getByRole('menu', { name: 'Routine actions' }).getByRole('menuitem', { name: 'Delete' }).click()
  await page.getByRole('dialog', { name: 'Delete routine' }).getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(page.getByRole('button', { name, exact: true })).toHaveCount(0)
  await toast(page, `Deleted ${name}`).getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(page.getByRole('button', { name, exact: true })).toBeVisible()

  // A built-in check can always come back, and its confirm says so.
  await page.getByRole('button', { name: 'Actions for Morning check' }).click()
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  await expect(page.getByRole('dialog', { name: 'Delete routine' })).toContainText('You can restore it from this page at any time.')
  await page.getByRole('dialog', { name: 'Delete routine' }).getByRole('button', { name: 'Cancel' }).click()
  // That menu fades out: the next row's is the only one once it has gone.
  await expect(page.getByRole('menu')).toHaveCount(0)

  // Delete another one for good, then reload: the pause, the run and the delete were all saved.
  await page.getByRole('button', { name: 'Actions for Weekly numbers report' }).click()
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  await page.getByRole('dialog', { name: 'Delete routine' }).getByRole('button', { name: 'Delete', exact: true }).click()
  await page.reload()
  await expect(page.getByRole('heading', { level: 1, name: 'Routines' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Weekly numbers report', exact: true })).toHaveCount(0)
  await expect(status).toHaveText('Off')
  await page.getByRole('button', { name, exact: true }).click()
  await expect(page.getByRole('dialog', { name }).getByRole('list', { name: 'Last runs' }).getByRole('listitem').first()).toContainText('Run now')
  await shot(page, 'routine-after-reload')
})

test("Skills: a skill's page, its instructions and its questions", async ({ fx, page }) => {
  await start(page, fx, '#/skills')
  const name = 'Reorder check'
  await page.getByRole('button', { name, exact: true }).click()
  // The row opens the skill's own page, with a link the app keeps.
  await expect(page).toHaveURL(/#\/skills\/reorder-check$/)
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible()
  await expect(page.getByRole('main')).toContainText("Works out how much to reorder and flags what runs out before a delivery lands.")
  await expect(page.getByRole('complementary', { name: 'About this skill' })).toContainText('12 times')
  // The instructions read as a document: its sections are headings, the frontmatter isn't shown.
  const instructions = page.getByRole('article', { name: 'Instructions' })
  await expect(instructions.getByRole('heading', { level: 2, name: 'Ground rules' })).toBeVisible()
  await expect(instructions).not.toContainText('name: reorder-check')
  await expect(page.getByRole('region', { name: 'Try asking' }).getByRole('button')).toHaveCount(3)
  await shot(page, 'skill-page')
  await page.getByRole('button', { name: 'Do we need to reorder the Summit Fleece?' }).click()
  await expect(page.getByRole('main')).toContainText('Use the "Reorder check" skill: Do we need to reorder the Summit Fleece?')
})

const cards = (page: Page) => page.getByRole('list', { name: 'Files' }).getByRole('listitem')
/** Each card's file name, read from its menu button ("Actions for <name>"). */
const names = (page: Page) => cards(page).getByRole('button', { name: /^Actions for / })
  .evaluateAll(els => els.map(e => e.getAttribute('aria-label')!.replace(/^Actions for /, '')))

test('Library: sort by name, delete from a row menu with Undo, step the viewer with the arrow keys in a tab', async ({ fx, page }) => {
  await start(page, fx, '#/library')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('All files')
  await showAll(page, cards(page))
  const total = await cards(page).count()

  // Sort by name, in every view.
  await page.getByRole('combobox', { name: 'Sort: Newest' }).click()
  await page.getByRole('option', { name: 'Name' }).click()
  await showAll(page, cards(page))
  const byName = await names(page)
  expect(byName).toHaveLength(total)
  // Known first and last names from the sample data, not the page's own comparator.
  expect(byName.slice(0, 3)).toEqual(['amazon-fee-breakdown.csv', 'amazon-fee-reimbursement-case.pdf', 'amazon-payout-check.csv'])
  expect(byName.slice(-3)).toEqual(['weekly-numbers-week-46.xlsx', 'weekly-ops-report-week-45.pdf', 'weekly-ops-report-week-46.pdf'])
  await page.getByRole('radiogroup', { name: 'View' }).getByRole('radio', { name: 'List' }).click()
  expect(await names(page)).toEqual(byName)
  await shot(page, 'library-list-by-name')

  // Delete one file from its row menu; Undo brings it back.
  const victim = 'amazon-payout-check.csv'
  const row = cards(page).filter({ hasText: victim })
  await row.hover()
  await row.getByRole('button', { name: `Actions for ${victim}` }).click()
  const menu = page.getByRole('menu', { name: 'File actions' })
  // Each item's name, not its text: the icon glyph is part of the text but hidden from the name.
  const items = menu.getByRole('menuitem')
  await expect(items).toHaveCount(4)
  for (const [i, n] of ['Open', 'Download', 'Open Routines', 'Delete'].entries()) await expect(items.nth(i)).toHaveAccessibleName(n)
  await shot(page, 'library-row-menu')
  await menu.getByRole('menuitem', { name: 'Delete' }).click()
  await expect(cards(page)).toHaveCount(total - 1)
  await expect(cards(page).filter({ hasText: victim })).toHaveCount(0)
  // Focus moves to the next file in the list.
  const next = byName[byName.indexOf(victim) + 1]
  await expect(cards(page).filter({ hasText: next }).getByRole('button').first()).toBeFocused()
  await toast(page, 'Deleted 1 file').getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(cards(page)).toHaveCount(total)

  // Sort with a search: only the matches, in each sort's order.
  const search = page.getByRole('searchbox', { name: 'Search library' })
  await search.fill('week-4')
  expect(await names(page)).toEqual(['returns-summary-week-46.pdf', 'weekly-numbers-week-46.xlsx', 'weekly-ops-report-week-45.pdf', 'weekly-ops-report-week-46.pdf'])
  await page.getByRole('combobox', { name: 'Sort: Name' }).click()
  await page.getByRole('option', { name: 'Size' }).click()
  expect(await names(page)).toEqual(['weekly-ops-report-week-46.pdf', 'weekly-ops-report-week-45.pdf', 'returns-summary-week-46.pdf', 'weekly-numbers-week-46.xlsx'])
  await page.getByRole('combobox', { name: 'Sort: Size' }).click()
  await page.getByRole('option', { name: 'Oldest' }).click()
  expect(await names(page)).toEqual(['weekly-ops-report-week-45.pdf', 'weekly-ops-report-week-46.pdf', 'returns-summary-week-46.pdf', 'weekly-numbers-week-46.xlsx'])
  await search.fill('')
  await page.getByRole('combobox', { name: 'Sort: Oldest' }).click()
  await page.getByRole('option', { name: 'Name' }).click()

  // The viewer steps through the Code tab, in name order, and stops at either end.
  await page.getByRole('radiogroup', { name: 'View' }).getByRole('radio', { name: 'Gallery' }).click()
  await page.getByRole('radiogroup', { name: 'File type' }).getByRole('radio', { name: /^Code \d+$/ }).click()
  const code = await names(page)
  expect(code.length).toBeGreaterThanOrEqual(3)
  await cards(page).filter({ hasText: code[0] }).click()
  const viewer = (n: string) => page.getByRole('dialog', { name: `File: ${n}` })
  await expect(viewer(code[0])).toBeVisible()
  await expect(viewer(code[0]).getByRole('button', { name: 'Previous file' })).toBeDisabled()
  for (const n of code.slice(1)) {
    await page.keyboard.press('ArrowRight')
    await expect(viewer(n)).toBeVisible()
  }
  const last = code[code.length - 1]
  await expect(viewer(last).getByRole('button', { name: 'Next file' })).toBeDisabled()
  await page.keyboard.press('ArrowRight')
  await expect(viewer(last)).toBeVisible()
  await shot(page, 'library-viewer-last-code-file')
  await page.keyboard.press('ArrowLeft')
  await expect(viewer(code[code.length - 2])).toBeVisible()
  await viewer(code[code.length - 2]).getByRole('button', { name: 'Previous file' }).click()
  await expect(viewer(code[code.length - 3])).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('Settings: removing Admin asks first and Cancel keeps it; a wrong Monthly spending limit shows why and isn\'t saved', async ({ fx, page }) => {
  await start(page, fx, '#/settings/team-members')
  // The only admin's role isn't a choice, so another one comes first. Making someone an admin asks nothing.
  await expect(page.getByRole('combobox', { name: 'Leo Park: Member' })).toBeVisible()
  await expect(page.getByRole('combobox', { name: /^Sam Mercer: / })).toHaveCount(0)
  await page.getByRole('combobox', { name: 'Leo Park: Member' }).click()
  await page.getByRole('option', { name: 'Admin' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('combobox', { name: 'Leo Park: Admin' })).toBeVisible()

  await page.getByRole('combobox', { name: 'Sam Mercer: Admin' }).click()
  // A member is an Admin or a Member (no "Approver" role or label): the list offers those two.
  await expect(page.getByRole('option', { name: 'Approver' })).toHaveCount(0)
  await page.getByRole('option', { name: 'Member' }).click()
  const ask = page.getByRole('dialog', { name: 'Stop being an admin?' })
  await expect(ask).toBeVisible()
  await shot(page, 'settings-remove-admin')
  await ask.getByRole('button', { name: 'Cancel' }).click()
  await expect(ask).toHaveCount(0)
  await expect(page.getByRole('combobox', { name: 'Sam Mercer: Admin' })).toBeVisible()
  // Escape cancels too.
  await page.getByRole('combobox', { name: 'Sam Mercer: Admin' }).click()
  await page.getByRole('option', { name: 'Member' }).click()
  await expect(page.getByRole('dialog', { name: 'Stop being an admin?' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('combobox', { name: 'Sam Mercer: Admin' })).toBeVisible()

  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Spending' }).click()
  const cap = page.getByRole('textbox', { name: 'Monthly limit' })
  const before = await cap.inputValue()
  await cap.fill('lots')
  await cap.blur()
  await expect(page.getByText('Enter an amount above $0, like $300.')).toBeVisible()
  await expect(cap).toHaveAttribute('aria-invalid', 'true')
  await expect(savedMark(page, 'Monthly limit')).toHaveCount(0)
  await shot(page, 'settings-cap-error')
  await page.reload()
  await expect(page.getByRole('textbox', { name: 'Monthly limit' })).toHaveValue(before)
  await page.getByRole('textbox', { name: 'Monthly limit' }).fill('-5')
  await page.getByRole('textbox', { name: 'Monthly limit' }).blur()
  await expect(page.getByText('Enter an amount above $0, like $300.')).toBeVisible()
  await page.getByRole('textbox', { name: 'Monthly limit' }).fill('320')
  await expect(page.getByText('Enter an amount above $0, like $300.')).toHaveCount(0)
  await page.getByRole('textbox', { name: 'Monthly limit' }).blur()
  await expect(savedMark(page, 'Monthly limit')).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Monthly limit' })).toHaveValue('$320')
  await page.reload()
  await expect(page.getByRole('textbox', { name: 'Monthly limit' })).toHaveValue('$320')

  // Exponents, hex and absurd amounts are refused; Enter saves like leaving the field, in a tidy two-decimal form.
  const field = page.getByRole('textbox', { name: 'Monthly limit' })
  for (const bad of ['1e3', '0x10', '300.555']) {
    await field.fill(bad)
    await field.press('Enter')
    await expect(page.getByText('Enter an amount above $0, like $300.')).toBeVisible()
  }
  await field.fill('5000000')
  await field.press('Enter')
  await expect(page.getByText('Enter an amount up to $100,000.')).toBeVisible()
  await field.fill('1,300.5')
  await field.press('Enter')
  await expect(field).toHaveValue('$1300.50')
  await expect(field).toBeFocused()
  await expect(savedMark(page, 'Monthly limit')).toBeVisible()
  await page.reload()
  await expect(page.getByRole('textbox', { name: 'Monthly limit' })).toHaveValue('$1300.50')

  // Leaving the page saves what was typed, and its "Saved" doesn't follow the person there or wait for them to come back.
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'General' }).click()
  const brand = page.getByRole('textbox', { name: 'Brand name' })
  await brand.fill('Northline Trail')
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: /Today/ }).click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(/need you/) // Today is drawn
  await expect(toast(page, 'Saved')).toHaveCount(0)
  await page.evaluate(() => { location.hash = '#/settings/team-general' })
  await expect(brand).toHaveValue('Northline Trail')
  await expect(page.locator('[data-saved]')).toHaveCount(0)
})

test('Library: deleting the last search match moves focus to the search box', async ({ fx, page }) => {
  await start(page, fx, '#/library')
  const victim = 'kestrel-delivery-times.png'
  const search = page.getByRole('searchbox', { name: 'Search library' })
  await search.fill(victim)
  await expect(cards(page)).toHaveCount(1)
  const row = cards(page).filter({ hasText: victim })
  await row.hover()
  await row.getByRole('button', { name: `Actions for ${victim}` }).click()
  await page.getByRole('menu', { name: 'File actions' }).getByRole('menuitem', { name: 'Delete' }).click()
  await expect(page.getByText(`No files match "${victim}".`)).toBeVisible()
  await expect(search).toBeFocused()
})

test('Routines: Cancel on a delete asked from the details gives focus back to the routine row', async ({ fx, page }) => {
  await start(page, fx, '#/routines')
  const name = 'Monday reorder list'
  const open = page.getByRole('button', { name, exact: true })
  await open.click()
  // Delete sits in the panel's "···" menu (UI plan 3).
  await page.getByRole('dialog', { name }).getByRole('button', { name: `More for ${name}` }).click()
  await page.getByRole('menu', { name: 'More routine actions' }).getByRole('menuitem', { name: 'Delete' }).click()
  const ask = page.getByRole('dialog', { name: 'Delete routine' })
  await expect(ask).toContainText(`Delete ${name}?`)
  await ask.getByRole('button', { name: 'Cancel' }).click()
  await expect(ask).toHaveCount(0)
  await expect(open).toBeFocused()
})

// State that has to survive or reverse: an approval sent at once across a reload and in two tabs, Reset, and Pause with its Undo.
import { expect, fxFor, test, type Fx } from './support/fx.js'
import type { Page } from '@playwright/test'
import { everything } from './page-text.js'
import { draftRows, openDraft } from './support/approvals.js'

async function start(page: Page, fx: Fx, scenario = 'Normal', hash = '#/today', fakeClock = false) {
  // The send and the toasts run on app timers: a test that waits for them installs the clock first (time keeps flowing) and adds app time with runFor.
  if (fakeClock) await page.clock.install()
  await fx.seed({ scenario, demo: { ambient: 'Always', animateMark: true } })
  await page.goto('/?demo' + hash)
}

const badge = (page: Page) => page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: /Approvals/ })
/**
 * The demo's agent requests wait on Sam too, beside the drafts: two questions, two batches, a teammate's refund, four ask
 * cards (three of them alike), a tag card asking again after its permission was removed, one that needs a check, a write on
 * a tool nobody has reviewed and an image that costs credits. A teammate's own ask isn't Sam's to answer.
 */
const ASKS = 13
// Drafts wait on Approvals: each names the finding it fixes in the list.
const waits = (page: Page, title: string) => draftRows(page).filter({ hasText: title })
/** What went out, as Activity lists it. */
const posted = (page: Page) => page.locator('button[data-activity-row]').filter({ hasText: 'Posted to #ops-alerts for Dana' })
const go = (page: Page, hash: string) => page.evaluate(h => { location.hash = h }, hash)
// The payout's post to #ops-alerts in Slack: a draft that goes out at once, with no Undo (#726: the Kestrel
// reorder, which these checks used before, is a finding now, as no tool sends a purchase order).
const POST = 'Amazon paid out $1,240 less than expected'
const sentToast = (page: Page) => page.getByRole('status').filter({ hasText: 'Posted to #ops-alerts for Dana' })

/** Approve the payout's post from its card. It goes out at once: returns the sent toast. */
async function approvePost(page: Page) {
  await (await openDraft(page, POST)).getByRole('button', { name: 'Approve and post', exact: true }).click()
  const sent = sentToast(page)
  await expect(sent).toBeVisible()
  return sent
}

test('Act: an approved post goes out at once with no Undo, and a reload keeps it sent', async ({ fx, page }) => {
  await start(page, fx, 'Normal', '#/approvals', true)
  const sent = await approvePost(page)
  await expect(sent.getByRole('button', { name: 'Undo', exact: true })).toHaveCount(0)
  await expect(badge(page)).toContainText(String(2 + ASKS))
  await expect(waits(page, POST)).toHaveCount(0)

  await page.reload()
  await expect(draftRows(page)).toHaveCount(2)
  await expect(waits(page, POST)).toHaveCount(0)
  await expect(badge(page)).toContainText(String(2 + ASKS))
  await go(page, '#/activity')
  await expect(posted(page)).toBeVisible()
  await page.screenshot({ path: test.info().outputPath('state-reload-sent.png') })
})

// Pause lives on the Spending limits page (the demo has no Run stage, whose top bar had it, since decision A13).
test('Pause, then Undo in the toast, puts Inhouse agent back to running', async ({ fx, page }) => {
  await start(page, fx, 'Normal', '#/settings/team-spend')
  await page.locator('main').getByRole('button', { name: 'Pause Inhouse agent', exact: true }).click()
  await expect(page.getByRole('status', { name: 'Inhouse agent is paused', exact: true })).toBeVisible()

  const toast = page.getByRole('status').filter({ hasText: 'Inhouse agent is paused. Tasks, routines and jobs are stopped.' })
  await expect(toast).toBeVisible()
  await toast.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(page.getByRole('status', { name: 'Inhouse agent is paused', exact: true })).toHaveCount(0)
  await expect(page.locator('main').getByRole('button', { name: 'Pause Inhouse agent', exact: true })).toBeVisible()
})

test('Act: Reset demo after an approval puts the draft back, waiting, with nothing new sent', async ({ fx, page }) => {
  await start(page, fx, 'Normal', '#/approvals', true)
  await approvePost(page)
  await expect(badge(page)).toContainText(String(2 + ASKS))

  await page.getByRole('button', { name: /Demo switches/ }).click()
  await page.getByRole('button', { name: 'Reset demo', exact: true }).click()
  await expect(badge(page)).toContainText(String(3 + ASKS))
  // Reset demo lands on Today: the draft waits on Approvals again.
  await page.getByRole('button', { name: 'Close demo switches' }).click()
  await page.evaluate(() => { location.hash = '#/approvals' })
  await expect(waits(page, POST)).toBeVisible()

  await page.clock.runFor(11_000)
  await expect(badge(page)).toContainText(String(3 + ASKS))
  // Nothing approved after the reset, so no post is listed.
  await go(page, '#/activity')
  await expect(page.locator('button[data-activity-row]').first()).toBeVisible()
  await expect(posted(page)).toHaveCount(0)
})

test('Act: two tabs, an approval in one shows as sent in the other', async ({ fx, page, context }) => {
  // Only page A seeds storage. Page B joins the same browser context and must not clear it.
  await start(page, fx, 'Normal', '#/approvals', true)
  const other = await context.newPage()
  await other.goto('/?demo#/approvals')
  await expect(waits(other, POST)).toBeVisible()

  await approvePost(page)
  await expect(waits(other, POST)).toHaveCount(0)
  await go(other, '#/activity')
  await expect(posted(other)).toBeVisible()
  await other.screenshot({ path: test.info().outputPath('state-two-tabs-sent.png') })
})

test('Deep links: an unknown page lands on Today and an unknown tool on the Tools list, with no extra history entries', async ({ fx, page, context, baseURL }) => {
  const historyLength = (p: Page) => p.evaluate(() => history.length)
  const hash = (p: Page) => p.evaluate(() => location.hash)

  // Cold loads of a stale link end with the same history as a clean link.
  await start(page, fx, 'Normal', '#/today')
  await expect(page.getByRole('heading', { level: 1 })).toContainText('3 things need you today.')
  const reference = await context.newPage()
  await start(reference, fxFor(reference, baseURL), 'Normal', '#/today')
  await expect(reference.getByRole('heading', { level: 1 })).toContainText('3 things need you today.')
  const clean = await historyLength(reference)

  const nope = await context.newPage()
  await start(nope, fxFor(nope, baseURL), 'Normal', '#/nope')
  await expect(nope.getByRole('heading', { level: 1 })).toContainText('3 things need you today.')
  await expect.poll(() => hash(nope)).toBe('#/today')
  expect(await historyLength(nope)).toBe(clean)

  const bogus = await context.newPage()
  await start(bogus, fxFor(bogus, baseURL), 'Normal', '#/tools/bogus')
  await expect(bogus.getByRole('radio', { name: 'Tools', exact: true, checked: true })).toBeVisible()
  await expect.poll(() => hash(bogus)).toBe('#/tools')
  expect(await historyLength(bogus)).toBe(clean)

  // Typing a stale link in the running app: the move itself is one entry, tidying it adds none.
  const before = await historyLength(page)
  await page.evaluate(() => { location.hash = '#/nope' })
  await expect.poll(() => hash(page)).toBe('#/today')
  await expect(page.getByRole('heading', { level: 1 })).toContainText('3 things need you today.')
  expect(await historyLength(page)).toBe(before + 1)

  await page.evaluate(() => { location.hash = '#/tools/bogus' })
  await expect.poll(() => hash(page)).toBe('#/tools')
  await expect(page.getByRole('radio', { name: 'Tools', exact: true, checked: true })).toBeVisible()
  expect(await historyLength(page)).toBe(before + 2)
})

test('Chats: New chat right after asking leaves the new chat empty, and the old answer never shows up', async ({ fx, page }) => {
  await start(page, fx, 'Normal', '#/today', true)
  // Its task opens; New Task right after it still opens a blank one.
  await page.getByRole('textbox', { name: 'Ask Inhouse' }).fill('Why did refunds jump this week?')
  await page.keyboard.press('Enter')
  await page.getByRole('button', { name: 'New Task' }).click()

  await page.clock.runFor(3000)
  await expect(page.getByRole('heading', { name: 'What should we work on today?' })).toBeVisible()
  await expect(page.getByText('Refund requests rose')).toHaveCount(0)
  // The old user bubble must be gone (the blank chat's sample questions don't ask this one).
  // (The sidebar lists the first chat under Recent chats, which is right.)
  await expect(page.locator('main').getByText('Why did refunds jump this week?')).toHaveCount(0)
  await expect(page.getByRole('status').filter({ hasText: 'Reading' })).toHaveCount(0)
  await page.screenshot({ path: test.info().outputPath('state-new-chat-empty.png') })
})

test('Saved storage holding old values (persona name, morning email settings, removed message ids) loads cleanly', async ({ page, fx }) => {
  const problems: string[] = []
  page.on('console', m => { if (m.type() === 'error' || (m.type() === 'warning' && m.text().startsWith('Inhouse demo'))) problems.push(`${m.type()}: ${m.text()}`) })
  page.on('pageerror', e => problems.push(`pageerror: ${e.message}`))
  // The saved state the app reads now, holding values earlier versions saved.
  await fx.seedSaved({ demo: { ambient: 'When Ava works', animateMark: true } }, {
    approved: {}, sent: {}, undone: {}, edits: {}, paused: null, requestedTools: {}, requestedSkills: {}, toolPaused: {}, forgot: {},
    toggles: { 'n:email': true, 'n:weekend': false, 'n:slack': true },
    settings: { 'n:email': 'Email and Slack', 'n:at': '07:00', 'n:weekend': 'Off', 't:name': 'Ava', 't:signs': 'The Northline team' },
    routinesExtra: [], skillsExtra: [], teamRequests: [], readNotices: {},
    libraryDeleted: { 'm-10': true, 'm-11': true, 'm-12': true, 'm-13': true, 'm-14': true, 'm-17': true },
    setAside: {}, routinesDeleted: {}, routineRuns: [], chatTitles: {}, chatPinned: {}, chatDeleted: {},
  })
  await page.goto('/?demo#/today')
  await expect(page.getByRole('heading', { level: 1 })).toContainText('3 things need you today.')

  // The old dot sweep value maps to the renamed option instead of falling back to Always.
  await page.getByRole('button', { name: /^Demo switches:/ }).click()
  await expect(page.getByRole('radiogroup', { name: 'Dot sweep' }).getByRole('radio', { name: 'When working' })).toHaveAttribute('aria-checked', 'true')
  await page.getByRole('button', { name: 'Close demo switches' }).click()

  // Ids that no longer exist change nothing: every file is still there.
  await page.evaluate(() => { location.hash = '#/library' })
  // 36 since PR-6 added the sample HTML dashboard, weekly-numbers-dashboard.html.
  await expect(page.getByRole('radio', { name: /^All 36/ })).toBeVisible()

  for (const [hash, heading] of [
    ['#/settings/you-general', 'General'], ['#/settings/you-permissions', 'Auto-approvals'], ['#/settings/team-agent', 'Inhouse agent'],
    ['#/settings/team-spend', 'Spending limits'], ['#/activity', 'Approvals'], ['#/routines', 'Routines'],
  ]) {
    await page.evaluate(h => { location.hash = h }, hash)
    await expect(page.getByRole('heading', { level: 1, name: heading, exact: true }), `${hash} did not render`).toBeVisible()
    // Activity shares its title with Needs you: the switch says which one shows.
    if (hash === '#/activity') await expect(page.getByRole('radio', { name: 'Activity', exact: true, checked: true })).toBeVisible()
    expect(await everything(page), hash).not.toMatch(/\bAva\b|morning email/i)
  }
  await page.reload()
  await expect(page.getByRole('heading', { level: 1, name: 'Routines' })).toBeVisible()
  // It was read, not ignored: the old settings are still in the saved state.
  expect((await fx.saved()).demo.settings?.['n:at']).toBe('07:00')
  expect(problems, 'console errors on a start from the old values').toEqual([])
})

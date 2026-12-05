// State that has to survive or reverse: the 10 s send hold across a reload, Undo, Reset, and Pause with its Undo.
import { expect, fxFor, test, type Fx } from './support/fx.js'
import type { Page } from '@playwright/test'
import { everything } from './page-text.js'

async function start(page: Page, fx: Fx, scenario = 'Normal', hash = '#/today', fakeClock = false) {
  // The 10 s hold and the toasts run on app timers: a test that waits for them installs the clock first (time keeps flowing) and adds app time with runFor.
  if (fakeClock) await page.clock.install()
  await fx.seed({ scenario, demo: { ambient: 'Always', animateMark: true } })
  await page.goto('/?demo' + hash)
}

const badge = (page: Page) => page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: /Approvals/ })
/**
 * The demo's agent cards wait on Sam too, beside the drafts: two batches and a teammate's refund (Stage 1 M3-U), two ask
 * cards and one that needs a check (the demo catch-up's PR 1), the two questions that wait (PR 3) and a write on a tool nobody has reviewed
 * (Stage 1 M4-U2b). A teammate's own ask isn't Sam's to answer.
 */
const ASKS = 9
// Drafts are on Approvals since the Today redesign (build 1): each names the finding it fixes on its About row.
const card = (page: Page, title: string) => page.locator('main [data-slot=card]').filter({ has: page.locator('[data-about]', { hasText: title }) })
/** Approvals' Approved today list: an approval in its hold says "going out", one that went says what it did and "sent". */
const approved = (page: Page) => page.locator('section[aria-labelledby=approved-today]')
// The payout's post to #ops-alerts in Slack: a draft with the 10 s hold and no Undo after it (#726: the Kestrel reorder,
// which these checks used before, is a finding now, as no tool sends a purchase order).
const POST = 'Amazon paid out $1,240 less than expected'
const sentToast = (page: Page) => page.getByRole('status').filter({ hasText: 'Posted to #ops-alerts for Dana' })

/** Approve the payout's post from its card. Returns the "goes out in 10 seconds" toast. */
async function approvePost(page: Page) {
  await card(page, POST).getByRole('button', { name: 'Approve and post', exact: true }).click()
  const toast = page.getByRole('status').filter({ hasText: 'Approved. It goes out in 10 seconds.' })
  await expect(toast).toBeVisible()
  return toast
}

test('Act: a reload during the 10 s hold still sends the post, and Undo is gone', async ({ fx, page }) => {
  await start(page, fx, 'Normal', '#/approvals', true)
  await approvePost(page)
  await page.clock.runFor(3000)
  await page.reload()
  await expect(approved(page)).toContainText('going out')
  await expect(card(page, POST)).toHaveCount(0)

  const sent = sentToast(page)
  await page.clock.fastForward(10_000)
  await expect(sent).toBeVisible()
  await expect(sent.getByRole('button', { name: 'Undo', exact: true })).toHaveCount(0)
  await expect(approved(page)).not.toContainText('going out')
  await expect(approved(page)).toContainText('Posted to #ops-alerts for Dana')
  await expect(approved(page)).toContainText(/Sam · \d{1,2}:\d\d\s[AP]M · sent/)
  await expect(approved(page).getByRole('button', { name: 'Undo', exact: true })).toHaveCount(0)
  await page.screenshot({ path: test.info().outputPath('state-reload-sent.png') })
})

test('Act: Undo in the toast during the hold cancels the send', async ({ fx, page }) => {
  await start(page, fx, 'Normal', '#/approvals', true)
  const toast = await approvePost(page)
  await expect(badge(page)).toContainText(String(2 + ASKS))
  await toast.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(badge(page)).toContainText(String(3 + ASKS))
  await expect(card(page, POST).getByRole('button', { name: 'Approve and post', exact: true })).toBeVisible()

  await page.clock.runFor(11_000)
  await expect(badge(page)).toContainText(String(3 + ASKS))
  await expect(card(page, POST).getByRole('button', { name: 'Approve and post', exact: true })).toBeVisible()
  await expect(sentToast(page)).toHaveCount(0)
  await expect(card(page, POST)).not.toContainText('Approved by Sam')
})

// Pause lives on the Spending cap page (the demo has no Run stage, whose top bar had it, since decision A13).
test('Pause, then Undo in the toast, puts Inhouse agent back to running', async ({ fx, page }) => {
  await start(page, fx, 'Normal', '#/settings/team-spend')
  await page.locator('main').getByRole('button', { name: 'Pause Inhouse agent', exact: true }).click()
  await expect(page.getByRole('status', { name: 'Inhouse agent is paused', exact: true })).toBeVisible()

  const toast = page.getByRole('status').filter({ hasText: 'Inhouse agent is paused. Chats, routines and jobs are stopped.' })
  await expect(toast).toBeVisible()
  await toast.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(page.getByRole('status', { name: 'Inhouse agent is paused', exact: true })).toHaveCount(0)
  await expect(page.locator('main').getByRole('button', { name: 'Pause Inhouse agent', exact: true })).toBeVisible()
})

test('Act: Reset demo during the hold clears the approval and nothing is sent', async ({ fx, page }) => {
  await start(page, fx, 'Normal', '#/approvals', true)
  await approvePost(page)
  await expect(badge(page)).toContainText(String(2 + ASKS))

  await page.getByRole('button', { name: /Demo switches/ }).click()
  await page.getByRole('button', { name: 'Reset demo', exact: true }).click()
  await expect(badge(page)).toContainText(String(3 + ASKS))
  // Reset demo lands on Today: the draft waits on Approvals again.
  await page.getByRole('button', { name: 'Close demo switches' }).click()
  await page.evaluate(() => { location.hash = '#/approvals' })
  await expect(card(page, POST).getByRole('button', { name: 'Approve and post', exact: true })).toBeVisible()

  await page.clock.runFor(11_000)
  await expect(badge(page)).toContainText(String(3 + ASKS))
  await expect(sentToast(page)).toHaveCount(0)
})

test('Act: two tabs, closing the one that started the hold still sends the post, and the other tab says so', async ({ fx, page, context }) => {
  // Only page A seeds storage. Page B joins the same browser context and must not clear it.
  // The clock belongs to the context, so tab B shares it with tab A.
  await start(page, fx, 'Normal', '#/approvals', true)
  await approvePost(page)

  const other = await context.newPage()
  await other.goto('/?demo#/approvals')
  await expect(approved(other)).toContainText('going out')

  await page.clock.runFor(2000)
  await page.close()

  const sent = sentToast(other)
  await other.clock.fastForward(10_000)
  await expect(sent).toBeVisible()
  await expect(approved(other)).not.toContainText('going out')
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
  await expect(bogus.getByRole('heading', { level: 1 })).toHaveText('Tools')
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
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Tools')
  expect(await historyLength(page)).toBe(before + 2)
})

test('Chats: New chat right after asking leaves the new chat empty, and the old answer never shows up', async ({ fx, page }) => {
  await start(page, fx, 'Normal', '#/today', true)
  await page.getByRole('textbox', { name: 'Ask Inhouse' }).fill('Why did refunds jump this week?')
  await page.keyboard.press('Enter')
  await page.getByRole('button', { name: 'New chat' }).click()

  await page.clock.runFor(3000)
  await expect(page.getByRole('heading', { name: 'What should we look into?' })).toBeVisible()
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
  // 36 since PR-6 (S-20) added the sample HTML dashboard, weekly-numbers-dashboard.html.
  await expect(page.getByRole('radio', { name: /^All 36/ })).toBeVisible()

  for (const [hash, heading] of [
    ['#/settings/you-general', 'General'], ['#/settings/you-permissions', 'Always allowed'], ['#/settings/team-agent', 'Inhouse agent'],
    ['#/settings/team-spend', 'Spending cap'], ['#/activity', 'Activity'], ['#/routines', 'Routines'],
  ]) {
    await page.evaluate(h => { location.hash = h }, hash)
    await expect(page.getByRole('heading', { level: 1, name: heading, exact: true }), `${hash} did not render`).toBeVisible()
    expect(await everything(page), hash).not.toMatch(/\bAva\b|morning email/i)
  }
  await page.reload()
  await expect(page.getByRole('heading', { level: 1, name: 'Routines' })).toBeVisible()
  // It was read, not ignored: the old settings are still in the saved state.
  expect((await fx.saved()).demo.settings?.['n:at']).toBe('07:00')
  expect(problems, 'console errors on a start from the old values').toEqual([])
})

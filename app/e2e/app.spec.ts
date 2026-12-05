// End-to-end checks for the app as a whole.
// Each test starts from a clean demo state in a given scenario. The demo has no stages (decision A13), as the product.
import { expect, fxFor, test } from './support/fx.js'
import type { Page } from '@playwright/test'
import { atRest } from './states.js'
import { openTraceFrom } from './support/steps.js'

async function start(page: Page, scenario = 'Normal', hash = '#/today') {
  await fxFor(page, undefined).seed({ scenario, demo: { ambient: 'Always', animateMark: true } })
  await page.goto('/?demo' + hash)
}

const badge = (page: Page) => page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: /Approvals/ })
/**
 * The demo's agent cards wait on Sam too, beside the drafts: two batches and a teammate's refund (Stage 1 M3-U), two ask
 * cards and one that needs a check (the demo catch-up's PR 1), the two questions that wait (PR 3) and a write on a tool nobody has reviewed
 * (Stage 1 M4-U2b). A teammate's own ask isn't Sam's to answer.
 */
const ASKS = 9
const card = (page: Page, title: string) => page.getByRole('article').filter({ hasText: title })

// #726: the demo shows only what the product does. The Kestrel reorder is a finding (no draft: no tool sends a
// purchase order), the payout post goes to #ops-alerts in Slack (10 s hold, then final), the restock keeps Undo.
// Today redesign, build 1: Today lists only findings and points to Approvals, where the drafts wait with the agent's cards.
const draftCard = (page: Page, finding: string) => page.locator('main [data-slot=card]').filter({ has: page.locator('[data-about]', { hasText: finding }) })
test('Today: a finding offers no approval; Approvals: the Slack post holds 10 s then is final, the restock keeps Undo, counts agree', async ({ page }) => {
  await start(page)
  await expect(page.getByRole('heading', { level: 1 })).toContainText('3 things need you today.')
  await expect(badge(page)).toContainText(String(3 + ASKS))
  // The line to Approvals counts what the badge does; questions wait too, so it says "for you".
  await expect(page.locator('[data-approvals-line]')).toContainText(`${3 + ASKS} waiting for you`)
  // Today never shows a draft or a decision button.
  await expect(card(page, 'Amazon paid out $1,240 less than expected')).toHaveCount(0)
  await expect(page.getByRole('main').getByRole('button', { name: /^Approve/ })).toHaveCount(0)

  // A finding: what Inhouse noticed and its suggestion, with no Approve on the card or in its window.
  const kestrel = card(page, 'Ridge 30L Pack runs out in 9 days')
  await expect(kestrel).toContainText('Suggested: reorder 600 from Kestrel Supply today')
  await kestrel.click({ position: { x: 12, y: 12 } })
  const panel = page.getByRole('dialog')
  await expect(panel).toContainText('Your Inhouse agent suggests')
  await expect(panel.getByRole('button', { name: /^Approve/ })).toHaveCount(0)
  await page.screenshot({ path: test.info().outputPath('today-finding-panel.png') })
  await page.keyboard.press('Escape')

  // The payout post, in Approvals: one tap, a 10 s hold with Undo, then final.
  await page.locator('[data-approvals-line]').click()
  await expect(page.getByRole('heading', { level: 1, name: 'Approvals' })).toBeVisible()
  const payout = draftCard(page, 'Amazon paid out $1,240 less than expected')
  await expect(payout).toContainText('Post to #ops-alerts in Slack')
  await payout.getByRole('button', { name: 'Approve and post', exact: true }).click()
  const toast = page.getByRole('status').filter({ hasText: 'Approved. It goes out in 10 seconds.' })
  await expect(toast).toBeVisible()
  await expect(toast.getByRole('button', { name: 'Undo', exact: true })).toBeVisible()
  await expect(badge(page)).toContainText(String(2 + ASKS))
  await expect(payout).toHaveCount(0)
  // In its hold, the post waits under Approved today: who approved it, when, and that it's going out.
  const approvedToday = page.getByRole('region', { name: 'Approved today' })
  await expect(approvedToday).toContainText(/Approved: .*Sam · \d{1,2}:\d\d\s[AP]M · going out/)
  await page.screenshot({ path: test.info().outputPath('today-hold.png') })
  await expect(page.getByRole('status').filter({ hasText: 'Posted to #ops-alerts for Dana' })).toBeVisible({ timeout: 12_000 })
  // Then final: the row says what went out, and it's no longer going out.
  await expect(approvedToday).toContainText('Posted to #ops-alerts for Dana')
  await expect(approvedToday).toContainText(/Sam · \d{1,2}:\d\d\s[AP]M · sent/)
  await expect(approvedToday).not.toContainText('going out')

  // Low risk and reversible: one tap, Undo stays.
  const returns = draftCard(page, '11 returns are not restocked')
  await returns.getByRole('button', { name: 'Approve and restock', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: '11 units restocked on Shopify' })).toBeVisible()
  await expect(badge(page)).toContainText(String(1 + ASKS))
  await expect(page.locator('main [data-about]')).toHaveCount(1)
  await expect(approvedToday).toContainText('11 units restocked on Shopify')
  await expect(page.locator('main').getByRole('button', { name: 'Undo', exact: true })).toHaveCount(1)
  await page.screenshot({ path: test.info().outputPath('act-approvals.png'), fullPage: true })

  await page.getByRole('button', { name: /^Notifications/ }).click()
  await expect(page.getByText('1 draft is waiting for your approval.')).toBeVisible()
})

test('Chat: the stuck-orders question always gives the same table and a 6-step, 9.4 s trace', async ({ page }) => {
  await start(page)
  await page.getByRole('textbox', { name: 'Ask Inhouse' }).fill('Which orders are stuck over 3 days?')
  await page.keyboard.press('Enter')
  await expect(page.locator('[data-composer]').getByRole('button', { name: 'Stop' })).toBeVisible()
  const chat = page.locator('main')
  // A question from Today starts a chat of its own, so the table shows once. Its answer is the same table the
  // Stuck orders chat holds.
  await expect(chat.getByText('3 orders · $556')).toHaveCount(1, { timeout: 6_000 })
  await expect(chat.getByText('Not picked at ShipBob')).toHaveCount(1)
  await page.screenshot({ path: test.info().outputPath('chat-stuck.png') })

  // The steps line counts the steps shown while it ran (U-02: two tool reads); the trace window holds all six, under its root.
  const line = chat.locator('[data-steps] > button').last()
  await expect(line).toContainText('2 steps')
  await openTraceFrom(line)
  const trace = page.getByRole('dialog', { name: /What your Inhouse agent did/ })
  await expect(trace.getByTestId('trace-row')).toHaveCount(7)
  await expect(trace).toContainText('Which orders are stuck over 3 days?')
  await expect(trace).toContainText('9.4s')
  await expect(trace).not.toContainText(/Haiku|Sonnet|Opus|token/i)
  await page.screenshot({ path: test.info().outputPath('trace-plain.png') })
  await trace.getByRole('radio', { name: 'Technical' }).click()
  await expect(trace).toContainText('Tokens')
  await expect(trace).toContainText('18.2k')
  await trace.getByRole('button', { name: 'Replay', exact: true }).click()
  await atRest(page)
  await page.screenshot({ path: test.info().outputPath('trace-replay.png') })
})

test('Chat: Stop ends a run and says nothing was changed', async ({ page }) => {
  await page.clock.install() // time keeps flowing; runFor adds app time on top, so no real sleep
  await start(page, 'Normal', '#/chats')
  await page.getByRole('textbox', { name: 'Message Inhouse' }).fill('Why did refunds jump this week?')
  await page.keyboard.press('Enter')
  await page.locator('[data-composer]').getByRole('button', { name: 'Stop' }).click()
  await expect(page.getByText('You stopped your Inhouse agent. Nothing was changed.')).toBeVisible()
  await page.clock.runFor(30_000)
  await expect(page.getByText(/Refund requests rose from 14/)).toHaveCount(0)
})

// S-38 demo parity: the product agent finds a Library file with library_search and reads it after library_get; the demo
// answers the same ask from the sample price list in its Library, with the trace naming both steps.
test('Chat: "use the price list I uploaded" answers from the Library file', async ({ page }) => {
  await page.clock.install()
  await start(page, 'Normal', '#/chats')
  await page.getByRole('textbox', { name: 'Message Inhouse' }).fill('Use the price list I uploaded: what do we pay for the Summit Fleece?')
  await page.keyboard.press('Enter')
  await page.clock.runFor(30_000)
  await expect(page.getByText(/From the Kestrel price list in the Library \(kestrel-price-list-nov\.pdf\)/)).toBeVisible()
  await expect(page.getByText(/the Summit Fleece \$12\.00/)).toBeVisible()
  await page.screenshot({ path: test.info().outputPath('library-price-answer.png') })
})

// The demo has no Run stage since decision A13: what the agent handled by itself in Run is gone from it, and Pause is
// checked from the one view there is, where it lives on the Spending cap page (the top bar shows Resume once paused).
test('Pause stops routines', async ({ page }) => {
  await start(page, 'Normal', '#/settings/team-spend')
  await page.locator('main').getByRole('button', { name: 'Pause Inhouse agent', exact: true }).click()
  await expect(page.getByRole('status', { name: 'Inhouse agent is paused', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Resume', exact: true })).toBeVisible()
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Routines' }).click()
  // On the Routines page itself: the top bar's status also reads "Paused" now.
  await expect(page.getByRole('main').getByText('Paused', { exact: true }).first()).toBeVisible()
  await page.screenshot({ path: test.info().outputPath('paused-routines.png'), fullPage: true })
})

test('Tool disconnected: banner, Gorgias question fails with Try again', async ({ page }) => {
  await start(page, 'Tool disconnected')
  await expect(page.getByRole('alert')).toContainText('Gorgias is disconnected.')
  await page.getByRole('textbox', { name: 'Ask Inhouse' }).fill('What are customers saying in Gorgias tickets?')
  await page.keyboard.press('Enter')
  await expect(page.getByText(/I couldn't read Gorgias/)).toBeVisible({ timeout: 5_000 })
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible()
  await page.screenshot({ path: test.info().outputPath('disconnected-error.png') })
})

test('Usage totals agree in every breakdown', async ({ page }) => {
  await start(page, 'Normal', '#/usage')
  await expect(page.getByText('$78.40').first()).toBeVisible()
  for (const tab of ['Person', 'Job', 'Model', 'Tool']) {
    await page.getByRole('radiogroup', { name: 'Break down by' }).getByRole('radio', { name: tab, exact: true }).click()
    const rows = await page.locator('[data-usage-row]').evaluateAll(els => els.map(e => ({
      cost: Number((e.getAttribute('data-cost') ?? '0')), conv: Number(e.getAttribute('data-conv') ?? '0'),
    })))
    expect(rows.length).toBeGreaterThan(0)
    expect(Math.round(rows.reduce((a, r) => a + r.cost, 0) * 100) / 100).toBe(78.4)
    expect(rows.reduce((a, r) => a + r.conv, 0)).toBe(412)
  }
})

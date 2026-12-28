// Ship spec for "Worth it", on the demo build at 1440x900: an order made in time, a No the check learns from, what the work
// achieved, approvals in a minute and the first check. Each test is titled `S<n>: ...` (the card before its clip). The
// screens' own specs check them in depth; this one is made to be watched, so it rests the pointer (`look`) on what matters.
import { expect, test, type Fx } from '../support/fx.js'
import { openRequest, said } from '../support/approvals.js'
import type { Locator, Page } from '@playwright/test'

type Scenario = NonNullable<NonNullable<Parameters<Fx['seed']>[0]>['scenario']>
const front = (page: Page) => page.locator('main article[data-front]')
const dock = (page: Page) => page.getByRole('toolbar', { name: 'Card actions' })
const look = (at: Locator) => at.hover({ timeout: 10_000 })

async function start(page: Page, fx: Fx, scenario: Scenario, hash: string) {
  await page.emulateMedia({ colorScheme: 'light' })
  await fx.seed({ scenario, theme: 'light', demo: { ambient: 'Off' } })
  await page.goto(`/?demo${hash}`)
}
async function turnTo(page: Page, card: string) {
  await page.getByRole('group', { name: 'Cards by band' }).getByRole('button', { name: card, exact: true }).click()
  await expect(page.locator(`main article[data-front][aria-label="${card}"]`)).toBeVisible()
}

test('S1: Stock is ordered in time. The card says when, how many and what it costs, and shows the sum', async ({ fx, page }) => {
  await start(page, fx, 'Busy morning', '#/today')
  await turnTo(page, 'Canvas Day Pack runs out Nov 20')
  for (const fact of ['Today, Nov 16', '96 units', '$2,160']) await expect(front(page)).toContainText(fact, { useInnerText: true })
  await look(front(page).getByText('96 units').first())
  await front(page).getByRole('button', { name: 'How I found this' }).click()
  const sum = page.locator('[data-reorder-sum]')
  await expect(sum).toContainText('Short by')
  await look(sum.getByText('Short by'))
})

test('S2: One yes makes the purchase order and the message to send. Nothing goes to the supplier', async ({ fx, page }) => {
  await start(page, fx, 'Busy morning', '#/today')
  await turnTo(page, 'Canvas Day Pack runs out Nov 20')
  await dock(page).getByRole('button', { name: 'Prepare the order' }).click()
  const log = page.getByRole('log', { name: 'Conversation' })
  const card = log.locator('[data-action-card="waiting"]')
  await expect(card.getByRole('heading', { name: 'Order 96 units from Fieldhouse Goods' })).toBeVisible({ timeout: 15_000 })
  await expect(card).toContainText('Nothing is sent to the supplier.')
  const approve = card.getByRole('button', { name: /^Approve/ })
  await look(approve)
  await approve.click()
  await expect(log.getByText('PO-1 is ready, and nothing was sent.').first()).toBeVisible({ timeout: 15_000 })
  const copy = log.locator('[data-md-message]').getByRole('button', { name: 'Copy message' })
  await expect(copy).toBeEnabled({ timeout: 20_000 })
  await look(copy)
})

test('S3: "Not a problem" asks why, and the reason becomes a rule once you confirm it', async ({ fx, page }) => {
  await start(page, fx, 'Busy morning', '#/today')
  await turnTo(page, 'Paid orders still not shipped')
  await dock(page).getByRole('button', { name: 'Not a problem', exact: true }).click()
  await front(page).getByRole('button', { name: 'The customer asked us to wait' }).click()
  await look(front(page).locator('[data-rule-sentence]'))
  await front(page).getByRole('button', { name: 'Save the rule' }).click()
  const hint = page.locator('[data-ring-hint]')
  await expect(hint).toContainText('Rule saved.')
  await hint.getByRole('button', { name: 'See the rules' }).click()
  const rule = page.getByRole('dialog', { name: 'Rules for the check' }).locator('[data-check-rule]').filter({ hasText: 'Ignore orders a customer asked us to hold in late orders' })
  await expect(rule).toBeVisible()
  await look(rule)
})

test('S4: Results says what the work achieved, and a number opens the records behind it', async ({ fx, page }) => {
  await start(page, fx, 'Normal', '#/today')
  const line = page.locator('[data-last-week]')
  await look(line)
  await line.getByRole('button', { name: 'Open Results' }).click()
  await page.getByRole('radio', { name: 'Month', exact: true }).click()
  await page.getByRole('button', { name: 'Earlier month' }).click()
  await expect(page.locator('[data-results-sentence]')).toHaveText('2 fixes came back.')
  const fixes = page.locator('[data-results-figure=held]').getByRole('button')
  await expect(fixes).toContainText('8 of 11')
  await fixes.click()
  const held = page.getByRole('dialog').locator('[data-results-row]')
  await expect(held).toHaveCount(8)
  await look(held.first())
})

test('S5: Approvals in a minute. Like requests take one answer, and you can leave one out', async ({ fx, page }) => {
  await start(page, fx, 'Normal', '#/approvals')
  await expect(page.locator('[data-section=answer]').first()).toBeVisible()
  const group = page.locator('[data-like-group]')
  await openRequest(page, group)
  await group.getByRole('button', { name: 'Leave out: Add a tag to order 4519' }).click()
  await expect(group.locator('[data-card-caption]')).toContainText('Covers the 2 listed here.')
  const approve = group.getByRole('button', { name: 'Approve all 2', exact: true })
  await look(approve)
  await approve.click()
  await expect(said(page)).toContainText('2 requests went out.', { timeout: 15_000 })
  await look(said(page))
})

test('S6: Once Shopify is connected, the first check is about to start', async ({ fx, page }) => {
  await start(page, fx, 'First check due', '#/today')
  await expect(page.locator('[data-setup-step=store]')).toHaveAttribute('data-state', 'done')
  const step = page.locator('[data-setup-step=check]')
  await expect(step).toContainText('Starting soon')
  await look(step)
})

test('S7: While it runs, Today shows what it reads and what it found', async ({ fx, page }) => {
  await start(page, fx, 'Checking now', '#/today')
  const card = page.locator('[data-scene-card=checking]')
  await expect(card).toContainText('2 of 5 tools')
  await expect(card.getByRole('status')).toContainText('1 found so far', { useInnerText: true })
  await look(card.getByRole('status'))
})

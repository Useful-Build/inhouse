// Ship spec for the approval card redesign: the sentence card with its meta line, the answers as ink and quiet buttons
// with one caption under them, the press that sends it out at once, and its fold into the chat's steps row; the same
// card on Approvals; a run report's Drafted approvals row, and the card for a call that spends. Recorded at 1440x900 and 390x844. State is seeded
// through fx, and each page is opened by its hash.
import { expect, test, type Fx } from '../support/fx.js'
import type { Page } from '@playwright/test'

const WHOLESALE = 'Add a tag to order 4512'
const POST = 'Post to #ops-alerts in Slack'
const SPEND = 'Generate 1 image for 0.15 credits'
const log = (page: Page) => page.getByRole('log', { name: 'Conversation' })
const cardIn = (page: Page, title: string) =>
  page.locator('[data-action-card]').filter({ has: page.getByRole('heading', { name: title, exact: true }) })
const toast = (page: Page, text: string) => page.locator('[data-toast]').filter({ hasText: text })

async function start(page: Page, fx: Fx, hash: string, theme: 'light' | 'dark' = 'light') {
  await page.emulateMedia({ colorScheme: theme })
  await fx.seed({ scenario: 'Normal', theme })
  await page.goto(`/?demo${hash}`)
}

test('S1: In a chat, the card shows its meta line, rows and answers, and Allow once sends it out once before it folds into the steps row', async ({ fx, page }) => {
  await start(page, fx, '#/chats/order-tags')
  const card = cardIn(page, WHOLESALE)
  await expect(card).toBeVisible()
  await card.scrollIntoViewIfNeeded()
  await expect(card.locator('[data-card-meta]')).toContainText('Shopify')
  await expect(card.locator('[data-card-kicker]')).toHaveText('Your Inhouse agent asks first')
  await expect(card.locator('[data-card-meta] [data-card-time]')).toBeVisible()
  await expect(card.locator('[data-card-rows]')).toContainText('Wholesale')
  const answers = card.locator('[data-answers] button')
  await expect(answers).toHaveText(['Allow once', 'Always allow', 'Change something', 'No'])
  // One caption under the answers explains the answer the pointer is on; by default it is what Always allow covers.
  const caption = card.locator('[data-card-caption]')
  await expect(caption).toHaveText('Always allow covers tagging orders “Wholesale”, up to 50 a day, 5 orders at a time. Other tags still ask.')
  await card.getByRole('button', { name: 'Allow once', exact: true }).hover()
  await expect(caption).toHaveText('Just this one. It asks again next time.')

  await card.getByRole('button', { name: 'Allow once', exact: true }).click()
  await expect(toast(page, "Allowed once. It's going out now.")).toBeVisible()
  // The demo sends it on the next read, then the card holds its last words and folds into its turn's steps.
  await expect(card).toHaveCount(0, { timeout: 15_000 })
  const row = log(page).locator('[data-answer]').filter({ hasText: "Order 4512 is Harbor & Pine's restock" }).locator('[data-steps]')
  await expect(row).toHaveAttribute('data-folded', 'true')
  await expect(row.getByRole('button', { name: /^Worked for/ })).toBeVisible()
  await row.getByRole('button', { name: /^Worked for/ }).click()
  const step = row.locator('[data-fold-card]').filter({ hasText: `Asked you to approve: ${WHOLESALE}` })
  await expect(step).toHaveCount(1)
  await expect(step.locator('[data-fold-outcome]')).toContainText('Sent.')
})

test('S2: In a chat, No strikes the card, says nothing goes out, and folds into the steps row', async ({ fx, page }) => {
  await start(page, fx, '#/chats/order-tags')
  const card = cardIn(page, WHOLESALE)
  await expect(card).toBeVisible()
  await card.scrollIntoViewIfNeeded()
  await card.getByRole('button', { name: 'No', exact: true }).click()
  await expect(toast(page, 'Not approved. Nothing goes out.')).toBeVisible()
  await expect(card).toHaveCount(0, { timeout: 10_000 })
  const row = log(page).locator('[data-answer]').filter({ hasText: "Order 4512 is Harbor & Pine's restock" }).locator('[data-steps]')
  await expect(row).toHaveAttribute('data-folded', 'true')
  await row.getByRole('button', { name: /^Worked for/ }).click()
  const step = row.locator('[data-fold-card]').filter({ hasText: `Asked you to approve: ${WHOLESALE}` })
  await expect(step).toHaveCount(1)
  await expect(step.locator('[data-fold-outcome]')).toContainText('You said no. Nothing went out.')
})

test('S3: On Approvals the card keeps its meta line, caption and answers, and Always allow sends it out once', async ({ fx, page }) => {
  await start(page, fx, '#/approvals')
  await expect(page.getByRole('heading', { level: 1, name: 'Approvals' })).toBeVisible()
  await expect(page.getByRole('heading', { level: 2, name: /^Needs your approval/ })).toBeVisible()
  await expect(page.getByRole('heading', { level: 2, name: /^Waiting on your team/ })).toBeVisible()
  const card = cardIn(page, POST)
  await expect(card).toBeVisible()
  await card.scrollIntoViewIfNeeded()
  await expect(card.locator('[data-card-meta]')).toContainText('Slack')
  await expect(card.locator('[data-card-kicker]')).toHaveText('Your Inhouse agent asks first')
  const answers = card.locator('[data-answers] button')
  await expect(answers).toHaveText(['Always allow', 'Allow once', 'Change something', 'No'])
  await expect(card.locator('[data-card-caption]')).toHaveText('Always allow covers posting to #ops-alerts, up to 50 a day.')
  await card.getByRole('button', { name: 'Always allow', exact: true }).click()
  await expect(toast(page, "Allowed. Your Inhouse agent won't ask next time.")).toBeVisible()
  await expect(card).toHaveAttribute('data-action-card', 'sent', { timeout: 15_000 })
  await expect(card.locator('[data-card-kicker]')).toHaveText('Done')
  await expect(card.locator('[data-card-outcome]')).toHaveText('Sent.')
  // An answered card stays on Approvals, with nothing left to press.
  await expect(card.locator('[data-answers]')).toHaveCount(0)
})

test('S4: A routine run\'s report lists its drafted approval and opens it on Approvals', async ({ fx, page }) => {
  await start(page, fx, '#/routines/routine-held-orders-check/runs/rc_held-orders-check-0')
  const sheet = page.getByRole('dialog', { name: 'Held orders check' })
  await expect(sheet).toBeVisible()
  await expect(sheet.locator('[data-run-report]')).toContainText('I checked the 4 orders tagged Hold.')
  const section = sheet.locator('section[aria-labelledby=run-approvals]')
  await expect(sheet.getByRole('heading', { level: 3, name: 'Drafted approvals' })).toBeVisible()
  await expect(section).toContainText('Nothing is sent until someone approves')
  const row = sheet.locator('[data-run-approval]')
  await expect(row).toHaveCount(1)
  await expect(row).toContainText('Remove a tag from order 4470')
  await expect(row).toContainText('Shopify')
  await expect(row.locator('[data-run-approval-kicker]')).toHaveText('Waiting for Priya Shah')
  const open = row.getByRole('button', { name: 'Open in Approvals', exact: true })
  await expect(open).toBeVisible()
  await open.click()
  await expect(page.getByRole('heading', { level: 1, name: 'Approvals' })).toBeVisible()
})

test('S5: A call that spends says what will be made and the price, offers Approve and No only, and Approve sends it out', async ({ fx, page }) => {
  await start(page, fx, '#/approvals')
  const card = cardIn(page, SPEND)
  await expect(card).toBeVisible()
  await card.scrollIntoViewIfNeeded()
  await expect(card.locator('[data-spend-row="What"]')).toContainText('A plain red ceramic mug on a white table')
  await expect(card.locator('[data-spend-row="Model"]')).toContainText('Z Image, 1:1')
  await expect(card.locator('[data-spend-row="Balance"]')).toContainText('1.73 credits, 1.58 after')
  await expect(card.locator('[data-answers] button')).toHaveText(['Approve', 'Change something', 'No'])
  await expect(card.locator('[data-card-caption]')).toHaveText('Spends 0.15 Higgsfield credits now. Every spend asks first.')
  await card.getByRole('button', { name: 'Approve', exact: true }).click()
  await expect(card).toHaveAttribute('data-action-card', 'sent', { timeout: 15_000 })
  await expect(card.locator('[data-answers]')).toHaveCount(0)
})

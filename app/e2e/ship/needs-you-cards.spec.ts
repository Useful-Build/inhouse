// Ship spec for the redesigned Today ring and Approvals drafts: Today's findings at 1440x900 and 390x844, the review
// window its About row opens, Approvals' draft cards and Approve all low-risk, in light and dark. The redesigned
// approval card itself (the agent's ask cards) is approval-card.spec.ts. Each test is titled `S<n>: ...` (the card
// before its clip); state is seeded through fx, and every page is opened by its hash.
import { expect, test, type Fx } from '../support/fx.js'
import type { Page } from '@playwright/test'

const phone = () => test.info().project.name === 'ship-phone'

const OVERSELL = 'Trail Shell Jacket (M, Olive) is oversold by 5'
const PAYOUT = 'Amazon paid out $1,240 less than expected'
const RETURNS = '11 returns are not restocked'
const STUCK = 'Order #4821 is stuck for 4 days'
const RESTOCK = 'Restock 11 units on Shopify'
const h1 = (page: Page) => page.getByRole('heading', { level: 1 })
const front = (page: Page) => page.locator('main article[data-front]')
const aboutFor = (page: Page, finding: string) => page.locator('main [data-about]').filter({ hasText: finding })
const draftCard = (page: Page, finding: string) =>
  page.locator('main [data-slot=card]').filter({ has: page.locator('[data-about]', { hasText: finding }) })
const toast = (page: Page, text: string | RegExp) => page.locator('[data-toast]').filter({ hasText: text })
const go = (page: Page, hash: string) => page.evaluate(h => { location.hash = h }, hash)

async function start(page: Page, fx: Fx, hash = '#/today', theme: 'light' | 'dark' = 'light') {
  await page.emulateMedia({ colorScheme: theme })
  await fx.seed({ scenario: 'Normal', theme })
  await page.goto(`/?demo${hash}`)
  await expect(h1(page)).toBeVisible()
}

test('S1: Today shows each problem as a finding in the ring, with its band, facts, stake and suggestion, and the flip shows how it was found', async ({ fx, page }) => {
  await start(page, fx)
  await expect(h1(page)).toContainText('3 things need you today.')
  await expect(page.getByRole('main').getByRole('button', { name: /^Approve/ })).toHaveCount(0)
  if (phone()) {
    const card = page.getByRole('article', { name: OVERSELL })
    await expect(card).toContainText('$1,190.00')
    await expect(card).toContainText('Suggested: pause the Olive M variant on Shopify')
  } else {
    await expect(page.locator('main [data-finding]')).toHaveCount(3)
    await expect(front(page)).toHaveAttribute('aria-label', OVERSELL)
    const face = front(page).locator('[data-ring-front-face]')
    await expect(face).toContainText('NOW')
    await expect(face).toContainText('Orders')
    await expect(face).toContainText('14 open orders on Shopify')
    await expect(face).toContainText('$1,190.00')
    await expect(face).toContainText('Started 2 days ago')
    await expect(face).toContainText('pause the Olive M variant on Shopify, then tell the 5 customers about the delay')
    // The flip shows every source it read, the rule, and that it changed nothing.
    await front(page).getByRole('button', { name: /^How I found this/ }).click()
    const back = page.locator('[data-ring-back]')
    await expect(back).toContainText('HOW I FOUND THIS')
    await expect(back).toContainText('The rule: any variant with more open orders than stock to ship them.')
    await expect(back).toContainText('Shopify')
    await expect(back).toContainText('ShipBob')
    await expect(back).toContainText('Read only, nothing was changed.')
    await back.getByRole('button', { name: 'Back to the card', exact: true }).click()
    await expect(front(page)).toHaveAttribute('aria-label', OVERSELL)
  }
})

test('S2: A draft\'s About row opens the review window: the brief, what it checked, the draft, and approving moves on to the next draft', async ({ fx, page }) => {
  await start(page, fx, '#/approvals')
  await aboutFor(page, RETURNS).click()
  const panel = page.getByRole('dialog', { name: RETURNS })
  await expect(panel).toBeVisible()
  await expect(panel.getByRole('heading', { level: 2, name: RETURNS })).toBeVisible()
  await expect(panel).toContainText("of stock you can't sell.")
  await expect(panel).toContainText('Your Inhouse agent drafted a fix: restock 11 units on Shopify.')
  const checked = panel.getByRole('button', { name: /^Checked ShipBob and Shopify at / })
  await expect(checked).toHaveAttribute('aria-expanded', 'false')
  await checked.click()
  await expect(checked).toHaveAttribute('aria-expanded', 'true')
  await expect(panel).toContainText('Returns received')
  const doc = panel.getByRole('article', { name: 'Shopify change draft' })
  await expect(doc).toContainText('Ridge 30L · Olive')
  await expect(doc).toContainText('4 units')
  await expect(doc).toContainText('Trail Shell · M · Black')
  await expect(doc.getByRole('button', { name: 'Approve and restock', exact: true })).toBeVisible()
  await doc.getByRole('button', { name: 'Approve and restock', exact: true }).click()
  // Approve moves straight on to the next waiting draft.
  await expect(panel.getByRole('heading', { name: RETURNS })).toHaveCount(0)
  await expect(panel.getByRole('heading', { level: 2 })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
  await expect(page.locator('main [data-about]')).toHaveCount(2)
})

test('S3: Approvals lists each draft as one card with its finding, risk and action, and Approve all low-risk sends them all at once', async ({ fx, page }) => {
  await start(page, fx, '#/approvals')
  await expect(page.locator('main [data-about]')).toHaveCount(3)
  const payout = draftCard(page, PAYOUT)
  await expect(payout).toContainText('Post to #ops-alerts in Slack')
  await expect(payout.getByText('Low risk', { exact: true })).toBeVisible()
  await expect(payout.getByRole('button', { name: 'Approve and post', exact: true })).toBeVisible()
  const returns = draftCard(page, RETURNS)
  await expect(returns).toContainText(RESTOCK)
  await expect(returns.getByText('Low risk', { exact: true })).toBeVisible()
  await expect(returns.getByRole('button', { name: 'Approve and restock', exact: true })).toBeVisible()
  const stuck = draftCard(page, STUCK)
  await expect(stuck).toContainText('Post to #ops-alerts in Slack')
  await expect(stuck.getByRole('button', { name: 'Approve and post', exact: true })).toBeVisible()

  await page.getByRole('button', { name: /^Approve all low-risk/ }).click()
  await expect(toast(page, 'Approved 3 drafts')).toBeVisible()
  await expect(toast(page, 'Approved 3 drafts').getByRole('button', { name: 'Undo', exact: true })).toHaveCount(0)
  await expect(page.locator('main [data-about]')).toHaveCount(0)
  await expect(page.getByRole('button', { name: /^Approve all low-risk/ })).toHaveCount(0)
  const approved = page.getByRole('region', { name: 'Approved today' })
  await expect(approved).toContainText('Posted to #ops-alerts for Dana')
  await expect(approved).toContainText('11 units restocked on Shopify')
  await expect(approved).toContainText('Posted to #ops-alerts about #4821')
  await expect(approved.getByRole('button', { name: 'Undo', exact: true })).toHaveCount(0)
})

test('S4: In dark, Today\'s card and Approvals\' draft sheet stay readable', async ({ fx, page }) => {
  await start(page, fx, '#/today', 'dark')
  await expect(page.locator('html')).toHaveClass(/dark/)
  if (phone()) {
    await expect(page.getByRole('article', { name: OVERSELL })).toContainText('$1,190.00')
  } else {
    await expect(front(page)).toHaveAttribute('aria-label', OVERSELL)
    await front(page).getByRole('button', { name: /^How I found this/ }).click()
    await expect(page.locator('[data-ring-back]')).toContainText('Read only, nothing was changed.')
    await page.locator('[data-ring-back]').getByRole('button', { name: 'Back to the card', exact: true }).click()
  }
  await go(page, '#/approvals')
  await expect(h1(page)).toHaveText('Approvals')
  await aboutFor(page, RETURNS).click()
  const panel = page.getByRole('dialog', { name: RETURNS })
  await expect(panel.getByRole('heading', { level: 2, name: RETURNS })).toBeVisible()
  await expect(panel).toContainText('Your Inhouse agent drafted a fix: restock 11 units on Shopify.')
  const doc = panel.getByRole('article', { name: 'Shopify change draft' })
  await expect(doc).toContainText('Ridge 30L · Olive')
  await expect(doc.getByRole('button', { name: 'Approve and restock', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
})

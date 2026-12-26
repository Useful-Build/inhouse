// Ship spec for the must-fix round, on the demo build at 1440x900: the rest of a bulk change stopped while it goes out, an
// edited question taking its waiting card back, and a task deleted in another tab. Each test is titled `S<n>: ...` (the card
// before its clip), in words for someone who doesn't build software, so it rests the pointer (`look`) on what matters.
import { expect, test, type Fx } from '../support/fx.js'
import type { Locator, Page } from '@playwright/test'
import { openRequest } from '../support/approvals.js'

const VIP = 'Tag 450 orders as “VIP”'
const WHOLESALE = 'Add a tag to order 4512'
const ASKED = 'Tag order 4512 as Wholesale.'
const EDITED = 'What is in order 4512?'
const log = (page: Page) => page.getByRole('log', { name: 'Conversation' })
const cardIn = (page: Page, title: string) =>
  page.locator('[data-action-card]').filter({ has: page.getByRole('heading', { name: title, exact: true }) })
const request = (page: Page, title: string) => page.locator('[data-request^="ac_"]').filter({ hasText: title })
/** A message the person sent: the answer card carries data-answer on the same element. */
const sent = (page: Page, text: string) => log(page).locator('[data-chat-msg]:not([data-answer])').filter({ hasText: text })
const go = (page: Page, hash: string) => page.evaluate(h => { location.hash = h }, hash)
/** The reel's pause after every action is what gives the eye time, so resting on something is how it stays on screen. */
const look = (at: Locator) => at.hover()

async function start(page: Page, fx: Fx, hash: string) {
  await page.emulateMedia({ colorScheme: 'light' })
  await fx.seed({ scenario: 'Normal', theme: 'light', demo: { ambient: 'Off' } })
  await page.goto(`/?demo${hash}`)
}

test('S1: You stop a bulk change halfway, and the card says what went out and what did not', async ({ fx, page }) => {
  await start(page, fx, '#/chats/vip-tags')
  const card = cardIn(page, VIP)
  await expect(card).toBeVisible()
  await look(card.getByRole('heading', { name: VIP, exact: true }))
  await card.getByRole('button', { name: /^Approve\b/ }).click()
  // The demo sends 20 at a time over about nine seconds, so nothing else is rested on before the press.
  await card.getByRole('button', { name: 'Stop the rest', exact: true }).click()

  await expect(card).toContainText(/Sent\. \d+ of 450 went out; someone stopped the rest\./)
  await expect(card).toContainText(/\d+ didn’t run\./)
  await expect(card.getByRole('button', { name: 'Stop the rest', exact: true })).toHaveCount(0)
  await look(card.getByText(/someone stopped the rest/))
})

test('S2: You edit a question, and the approval the old answer was waiting for is taken back', async ({ fx, page }) => {
  await start(page, fx, '#/approvals')
  const waiting = request(page, WHOLESALE)
  await openRequest(page, waiting)
  await look(waiting.getByRole('heading', { name: WHOLESALE, exact: true }))

  await go(page, '#/chats/order-tags')
  await expect(cardIn(page, WHOLESALE)).toBeVisible()
  const question = sent(page, ASKED)
  await question.hover()
  await question.getByRole('button', { name: 'Edit message' }).click()
  const field = page.getByRole('textbox', { name: 'Message Inhouse' })
  await expect(field).toHaveValue(ASKED)
  await field.fill(EDITED)
  await field.press('Enter')
  await expect(sent(page, EDITED)).toBeVisible()
  await expect(cardIn(page, WHOLESALE)).toHaveCount(0)
  await expect(page.locator('[data-composer]').getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0, { timeout: 15_000 })

  // Approvals still lists the other requests, and no longer the one the old question asked for.
  await go(page, '#/approvals')
  await expect(page.getByRole('heading', { level: 1, name: 'Approvals' })).toBeVisible()
  const other = request(page, 'Post to #ops-alerts in Slack')
  await expect(other).toBeVisible()
  await expect(waiting).toHaveCount(0)
  await look(other)
})

test('S3: You delete a task in another tab, and the tab that had it open says so and moves on', async ({ context, fx, page }) => {
  await start(page, fx, '#/chats/order-tags')
  await expect(cardIn(page, WHOLESALE)).toBeVisible()

  // The other tab is off camera: the clip is the first tab's.
  const other = await context.newPage()
  await other.goto('/?demo#/chats/order-tags')
  await other.getByRole('banner').getByRole('button', { name: 'Task actions' }).click()
  await other.getByRole('menuitem', { name: 'Delete' }).click()

  const said = page.locator('[data-toast]').filter({ hasText: "That task isn't available. It may have been deleted." })
  await expect(said).toBeVisible()
  await look(said)
  await expect(page).not.toHaveURL(/#\/chats\/order-tags$/)
  await expect(cardIn(page, WHOLESALE)).toHaveCount(0)
})

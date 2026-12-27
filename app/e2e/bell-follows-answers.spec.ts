// The bell follows what waits on the person: a notice for a question or a card turns read the moment it's dealt with
// anywhere (its chat, Approvals), and the bell's count drops with no reload and without opening the pop-up again. It
// would fail if a question the agent asks in a chat didn't ring the bell, its notice stayed unread after the answer in the
// chat, or a card's notice ("A change needs a check", "Approval waiting") stayed unread once the card was settled in its
// chat or on Approvals. Units: src/agent/mock.chat-question.test.ts and src/agent/mock.questions-ceiling.test.ts (the
// demo); server/questions/questions.test.ts and server/do/brand-agent/asks.test.ts (the server).
import type { Page } from '@playwright/test'
import { expect, fxFor, test } from './support/fx.js'
import { askFromToday } from './support/today-ask.js'
import { openRequest } from './support/approvals.js'

const bell = (page: Page) => page.getByRole('button', { name: /^Notifications(, \d+ unread)?$/ })
const popUp = (page: Page) => page.getByRole('dialog', { name: 'Notifications' })
/** The bell's line saying `text`, in its open pop-up. */
const line = (page: Page, text: string) => popUp(page).getByRole('button').filter({ hasText: text })
const cardOf = (page: Page, title: string) => page.locator('[data-action-card]').filter({ has: page.getByRole('heading', { name: title, exact: true }) })
/** How many unread the bell's name says. */
async function unread(page: Page): Promise<number> {
  const name = await bell(page).getAttribute('aria-label')
  return Number(/, (\d+) unread$/.exec(name ?? '')?.[1] ?? 0)
}
const go = (page: Page, hash: string) => page.evaluate(h => { location.hash = h }, hash)

async function start(page: Page, hash: string) {
  await page.setViewportSize({ width: 1440, height: 900 })
  await fxFor(page, undefined).seed({ scenario: 'Normal' })
  await page.goto('/?demo' + hash)
}

test('a question the agent asks in a chat rings the bell, and answering it in the chat reads it at once', async ({ page }) => {
  await start(page, '#/today')
  // Nothing unread to start with, so the count is the question's alone.
  await bell(page).click()
  await popUp(page).getByRole('button', { name: 'Mark all as read', exact: true }).click()
  await expect(bell(page)).toHaveAccessibleName('Notifications')
  await page.keyboard.press('Escape')
  await expect(popUp(page)).toHaveCount(0)

  await askFromToday(page, 'Before you post the stock summary, ask me where it goes.', 'button')
  const question = page.locator('[data-composer] [data-composer-question]')
  await expect(question).toBeVisible({ timeout: 20_000 })
  await expect(bell(page)).toHaveAccessibleName('Notifications, 1 unread')

  await question.getByRole('button', { name: 'Keep it in this task', exact: true }).click()
  await expect(question).toHaveCount(0)
  await expect(bell(page)).toHaveAccessibleName('Notifications')
  // It stays in the bell as what happened: read, and saying nothing waits.
  await bell(page).click()
  await expect(line(page, 'A question is waiting').first()).toBeVisible()
  await expect(popUp(page).getByText('Unread', { exact: true })).toHaveCount(0)
  await page.screenshot({ path: test.info().outputPath('bell-question-answered-1440.png') })
})

test('a card settled in its chat or on Approvals reads its bell notice at once', async ({ page }) => {
  await start(page, '#/chats/order-tags')
  await bell(page).click()
  await expect(line(page, 'A change needs a check')).toContainText('Unread')
  await expect(line(page, 'Approval waiting')).toContainText('Unread')
  await page.keyboard.press('Escape')
  await expect(popUp(page)).toHaveCount(0)
  const before = await unread(page)

  // In its chat: the send that needs a check, answered.
  await cardOf(page, 'Add a tag to order 4377').getByRole('button', { name: 'It went out: Add a tag to order 4377', exact: true }).click()
  await expect(bell(page)).toHaveAccessibleName(`Notifications, ${before - 1} unread`)

  // On Approvals: the teammate's refund waiting for an admin, approved.
  await go(page, '#/approvals')
  await openRequest(page, cardOf(page, 'Refund $238.00 (USD) on order 4838'))
  await cardOf(page, 'Refund $238.00 (USD) on order 4838').getByRole('button', { name: 'Approve', exact: true }).click()
  await expect(bell(page)).toHaveAccessibleName(before - 2 > 0 ? `Notifications, ${before - 2} unread` : 'Notifications')

  await bell(page).click()
  await expect(line(page, 'A change needs a check')).not.toContainText('Unread')
  await expect(line(page, 'Approval waiting')).not.toContainText('Unread')
  await page.screenshot({ path: test.info().outputPath('bell-cards-settled-1440.png') })
})

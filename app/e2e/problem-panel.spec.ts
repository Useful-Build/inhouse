// The problem panel's two ways out that aren't approvals, at 1440: "Ask Inhouse" (the panel's Ask, and the dock under
// Today's ring) starts a chat holding the question, which a reload keeps; the window shows no memory line. Approve,
// Edit, Don't send and Undo are in app.spec.ts, today-approvals.spec.ts and page-actions.spec.ts.
import { expect, test, type Fx } from './support/fx.js'
import type { Page } from '@playwright/test'
import { dock, turnTo } from './support/today-ring.js'
import { sendFromToday, todayField } from './support/today-ask.js'
import { draftRows, openDraft } from './support/approvals.js'

async function start(page: Page, fx: Fx, hash = '#/today') {
  await fx.seed({})
  await page.goto('/?demo' + hash)
  if (hash === '#/today') await expect(page.getByRole('heading', { level: 1 })).toContainText('things need you today')
  else await expect(draftRows(page).first()).toBeVisible()
}

/** Opens a draft's review window, from its About line on Approvals. */
const review = async (page: Page, title: string) => (await openDraft(page, title)).locator('[data-about]').click()
const panel = (page: Page) => page.getByRole('dialog')
/** The question as sent, in the conversation (not the answer, not the chat's title). */
const sent = (page: Page, text: string) =>
  page.getByRole('log', { name: 'Conversation' }).locator('[data-chat-msg]:not([data-answer])').filter({ hasText: text })
const STUCK = 'Order #4821 is stuck for 4 days'
/** The question for its area, as its card has none of its own: the window's Ask Inhouse sends it with the finding's facts as the quote. */
const STUCK_ASK = 'Which orders are affected, and what should we check first?'
/** The payout's post leans on team memory (its rate card); the oversell is a finding since #726. */
const PAYOUT = 'Amazon paid out $1,240 less than expected'
const OVERSELL = 'Trail Shell Jacket (M, Olive) is oversold by 5'
/** The oversell card's one short question (the sample data's), which its Ask Inhouse puts in Today's composer. */
const OVERSELL_ASK = 'How did the Olive M Trail Shell Jacket oversell, and what do I tell the 5 customers?'

test('Problem panel: Ask starts a chat with the question, the panel closes, and a reload keeps the chat', async ({ fx, page }) => {
  await start(page, fx, '#/approvals')
  await review(page, STUCK)
  await expect(panel(page)).toBeVisible()
  // Outside Watch, Ask Inhouse is in the window's More menu (the main button is the draft's outcome).
  await panel(page).getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('menu', { name: 'More actions' }).getByRole('menuitem', { name: 'Ask Inhouse', exact: true }).click()

  await expect(panel(page)).toHaveCount(0)
  await expect(page).toHaveURL(/#\/chats\/(?!new$|all$)[^/]+$/)
  await expect(sent(page, STUCK_ASK)).toHaveCount(1)
  await expect(sent(page, STUCK_ASK)).toContainText(STUCK)
  const url = page.url()

  // The question is the chat: it's still there after a reload, at the same link.
  await page.reload()
  await expect(page).toHaveURL(url)
  await expect(sent(page, STUCK_ASK)).toHaveCount(1)
  await expect(sent(page, STUCK_ASK)).toContainText(STUCK)

  // The draft itself is untouched: still in Approvals, still needing you.
  await page.evaluate(() => { location.hash = '#/approvals' })
  await expect(draftRows(page).filter({ hasText: STUCK })).toBeVisible()
})

test('Card: Ask Inhouse puts its question in the composer without opening the panel, and Enter starts the chat; the review window shows no memory line', async ({ fx, page }) => {
  await start(page, fx)
  await turnTo(page, OVERSELL)
  await dock(page).getByRole('button', { name: 'Ask Inhouse', exact: true }).click()
  await expect(panel(page)).toHaveCount(0)
  // The card rides in the composer over its one short question; the person sends it (e2e/composer-flex.spec.ts has the
  // chip). Its task opens, with the card's facts as the question's quote.
  await expect(todayField(page)).toBeFocused()
  await expect(todayField(page)).toHaveValue(OVERSELL_ASK)
  await sendFromToday(page, () => page.keyboard.press('Enter'))
  await expect(sent(page, OVERSELL_ASK)).toHaveCount(1)
  await expect(sent(page, OVERSELL_ASK)).toContainText(OVERSELL)

  // A drafted fix that leans on memory opens without the memory line or its Manage button: the review window leaves
  // mechanics out (UI plan 3, round 4). Team memory stays one click away in Settings.
  await page.evaluate(() => { location.hash = '#/approvals' })
  await review(page, PAYOUT)
  await expect(panel(page).getByRole('heading', { level: 2, name: PAYOUT })).toBeVisible()
  await expect(panel(page)).not.toContainText('Remembered')
  await expect(panel(page).getByRole('button', { name: 'Manage', exact: true })).toHaveCount(0)
})

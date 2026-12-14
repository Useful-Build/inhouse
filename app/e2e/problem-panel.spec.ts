// The problem panel's two ways out that aren't approvals, at 1440: "Ask Inhouse" (the panel header's Ask, and the card's
// menu) starts a chat holding the question, which a reload keeps; the window shows no memory line. Approve,
// Edit, Don't send and Undo are in app.spec.ts, today-approvals.spec.ts and page-actions.spec.ts.
import { expect, test, type Fx } from './support/fx.js'
import type { Page } from '@playwright/test'

async function start(page: Page, fx: Fx, hash = '#/today') {
  await fx.seed({})
  await page.goto('/?demo' + hash)
  if (hash === '#/today') await expect(page.getByRole('heading', { level: 1 })).toContainText('things need you today')
  else await expect(page.locator('main [data-about]').first()).toBeVisible()
}

const card = (page: Page, title: string) => page.getByRole('article', { name: title })
/** A draft in Approvals, opened from its About row (drafts wait there since the Today redesign, build 1). */
const about = (page: Page, title: string) => page.locator('main [data-about]').filter({ hasText: title })
const panel = (page: Page) => page.getByRole('dialog')
/** The question as sent, in the conversation (not the answer, not the chat's title). */
const sent = (page: Page, text: string) =>
  page.getByRole('log', { name: 'Conversation' }).locator('[data-chat-msg]:not([data-answer])').filter({ hasText: text })
/** How Ask Inhouse starts: the finding's own facts quoted, its title first. */
const asked = (title: string) => `About this finding from today's check: "${title}.`
const STUCK = 'Order #4821 is stuck for 4 days'
/** The payout's post leans on team memory (its rate card); the oversell is a finding since #726. */
const PAYOUT = 'Amazon paid out $1,240 less than expected'
const OVERSELL = 'Trail Shell Jacket (M, Olive) is oversold by 5'

test('Problem panel: Ask starts a chat with the question, the panel closes, and a reload keeps the chat', async ({ fx, page }) => {
  await start(page, fx, '#/approvals')
  await about(page, STUCK).click()
  await expect(panel(page)).toBeVisible()
  // Outside Watch, Ask Inhouse is in the window's More menu (the main button is the draft's outcome).
  await panel(page).getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('menu', { name: 'More actions' }).getByRole('menuitem', { name: 'Ask Inhouse', exact: true }).click()

  await expect(panel(page)).toHaveCount(0)
  await expect(page).toHaveURL(/#\/chats\/(?!new$|all$)[^/]+$/)
  await expect(sent(page, asked(STUCK))).toHaveCount(1)
  const url = page.url()

  // The question is the chat: it's still there after a reload, at the same link.
  await page.reload()
  await expect(page).toHaveURL(url)
  await expect(sent(page, asked(STUCK))).toHaveCount(1)

  // The draft itself is untouched: still in Approvals, still needing you.
  await page.evaluate(() => { location.hash = '#/approvals' })
  await expect(about(page, STUCK)).toBeVisible()
})

test("Card: Ask Inhouse puts its question in the composer without opening the panel, Enter starts the chat, and the card's menu holds only Snooze and Not a problem; the review window shows no memory line", async ({ fx, page }) => {
  await start(page, fx)
  await card(page, OVERSELL).getByRole('button', { name: 'More' }).click()
  const menu = page.getByRole('menu', { name: 'Card actions' })
  await expect(menu).toBeVisible()
  // The menu opened on its own: no problem panel behind it.
  await expect(panel(page)).toHaveCount(0)
  await expect(menu.getByRole('menuitem')).toHaveText([/Snooze until tomorrow$/, /Not a problem$/])
  await page.keyboard.press('Escape')
  await card(page, OVERSELL).getByRole('button', { name: `Ask Inhouse about ${OVERSELL}`, exact: true }).click()
  await expect(panel(page)).toHaveCount(0)
  // The card rides in the composer over its question; the person sends it (e2e/composer-flex.spec.ts has the chip).
  await expect(page.getByRole('textbox', { name: 'Ask Inhouse' })).toBeFocused()
  expect(await page.getByRole('textbox', { name: 'Ask Inhouse' }).inputValue()).toContain(asked(OVERSELL))
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/#\/chats\/(?!new$|all$)[^/]+$/)
  await expect(sent(page, asked(OVERSELL))).toHaveCount(1)

  // A drafted fix that leans on memory opens without the memory line or its Manage button: the review window leaves
  // mechanics out (UI plan 3, round 4). Team memory stays one click away in Settings.
  await page.evaluate(() => { location.hash = '#/approvals' })
  await about(page, PAYOUT).click()
  await expect(panel(page).getByRole('heading', { level: 2, name: PAYOUT })).toBeVisible()
  await expect(panel(page)).not.toContainText('Remembered')
  await expect(panel(page).getByRole('button', { name: 'Manage', exact: true })).toHaveCount(0)
})

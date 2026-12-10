// While a question waits in a chat, the composer is the question (the demo's Wholesale heads-up question in the
// order-tags chat). It would fail if the question showed in the thread as well, the options weren't numbered rows above
// the field, the field didn't take the person's own words as the answer ("Something else…"), a digit typed in the field
// didn't stay text, ArrowUp didn't move into the rows or a digit there didn't pick, Skip
// didn't leave it waiting on Approvals, an answer from Approvals left it in the composer, the thread didn't say how it
// ended, or axe (WCAG 2.1 A and AA) found anything, at 1440 and 1100 px. Units: src/screens/chat/ComposerQuestion.test.ts
// (keys, Send, conflicts, a retry) and src/screens/chat/ChatQuestion.test.ts (the thread's part).
import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { expect, fxFor, test } from './support/fx.js'
import { settleAnimations } from './support/settle-animations.js'

const QUESTION = 'Should I post the Wholesale heads-up in #ops-alerts for every wholesale order, or only for orders over $1,000?'
const OPTIONS = ['Every wholesale order', 'Only over $1,000']

async function start(page: Page, hash: string) {
  await page.clock.install()
  await fxFor(page, undefined).seed({ scenario: 'Normal', theme: 'light' })
  await page.goto('/?demo' + hash)
}
const go = (page: Page, hash: string) => page.evaluate(h => { location.hash = h }, hash)
const asking = (page: Page) => page.locator('[data-composer] [data-composer-question]')
const field = (page: Page) => page.locator('[data-composer] textarea')
/** The thread's own part for the question (the composer's panel is not one). */
const threadQuestion = (page: Page) => page.locator('[data-question]')

async function checked(page: Page, name: string) {
  await settleAnimations(page)
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
  expect(violations.map(v => `${v.id}: ${v.nodes.map(n => n.target.join(' ')).join(', ')}`), name).toEqual([])
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), `${name} scrolls sideways`).toBe(true)
  await page.screenshot({ path: test.info().outputPath(`${name}.png`) })
}

test('the composer asks the waiting question: numbered options above the field, nothing in the thread, at 1440 and 1100 px', async ({ page }) => {
  await start(page, '#/chats/order-tags')
  await expect(asking(page)).toContainText('Your Inhouse agent asks')
  await expect(asking(page).getByText(QUESTION, { exact: true })).toBeVisible()
  await expect(asking(page).locator('[aria-keyshortcuts]')).toHaveText(OPTIONS.map((o, i) => `${i + 1}${o}${i === OPTIONS.length - 1 ? '↑' : ''}`))
  await expect(field(page)).toHaveAttribute('placeholder', 'Something else…')
  await expect(threadQuestion(page)).toHaveCount(0)
  await checked(page, 'question-composer-1440')
  await page.setViewportSize({ width: 1100, height: 800 })
  await checked(page, 'question-composer-1100')
})

test("the person's own words answer it: the composer goes back to normal, and the thread and Approvals say it's answered", async ({ page }) => {
  const words = 'Only for new wholesale customers'
  await start(page, '#/chats/order-tags')
  await expect(asking(page)).toBeVisible()
  await field(page).fill(words)
  await field(page).press('Enter')
  await expect(page.getByText('Answer sent. Your Inhouse agent carries on.')).toBeVisible()
  await expect(asking(page)).toHaveCount(0)
  await expect(field(page)).toHaveValue('')
  await expect(field(page)).toHaveAttribute('placeholder', 'Message Inhouse')
  await expect(threadQuestion(page).filter({ hasText: `You answered: ${words}` })).toHaveAttribute('data-question', 'answered')
  await go(page, '#/approvals')
  await expect(page.locator('main [data-question]')).toHaveCount(1)
  await expect(page.locator('main').getByText(QUESTION, { exact: true })).toHaveCount(0)
})

test('a digit in the field is text; ArrowUp moves into the options, where a digit picks', async ({ page }) => {
  await start(page, '#/chats/order-tags')
  await expect(asking(page)).toBeVisible()
  await field(page).press('2')
  await expect(field(page)).toHaveValue('2')
  await expect(asking(page)).toBeVisible()
  await field(page).press('Backspace')
  await field(page).press('ArrowUp')
  await expect(asking(page).locator('[aria-keyshortcuts]').last()).toBeFocused()
  await page.keyboard.press('2')
  await expect(asking(page)).toHaveCount(0)
  await expect(field(page)).toBeFocused()
  await expect(threadQuestion(page).filter({ hasText: `You answered: ${OPTIONS[1]}` })).toHaveAttribute('data-question', 'answered')
})

test('Skip leaves it waiting on Approvals; answered there, the chat says so', async ({ page }) => {
  await start(page, '#/chats/order-tags')
  await asking(page).getByRole('button', { name: 'Skip', exact: true }).click()
  await expect(asking(page)).toHaveCount(0)
  await expect(field(page)).toHaveAttribute('placeholder', 'Message Inhouse')
  await go(page, '#/approvals')
  const card = page.locator('main [data-question]').filter({ has: page.getByRole('heading', { name: QUESTION, exact: true }) })
  await card.getByRole('button', { name: OPTIONS[0], exact: true }).click()
  await expect(card).toContainText(`You answered: ${OPTIONS[0]}`)
  await go(page, '#/chats/order-tags')
  await expect(threadQuestion(page).filter({ hasText: `You answered: ${OPTIONS[0]}` })).toHaveAttribute('data-question', 'answered')
  await expect(asking(page)).toHaveCount(0)
})

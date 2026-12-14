// A question sent from Today's composer, as a spec drives it: on a computer Today stays and the question's chat starts in
// the background (a new row in Recent tasks), so the spec opens that row to read the chat; a phone opens the chat at
// once. The words are the app's, written out.
import { expect, type Page } from '@playwright/test'

/** Today's field. */
export const todayField = (page: Page) => page.getByRole('textbox', { name: 'Ask Inhouse' })

/**
 * Runs `send` (the spec's own way of sending from Today: Enter, the Send button) and then opens the chat it started.
 * The rows Recent tasks holds before the send are noted once its list is read, so the new row is the started chat.
 */
export async function sendFromToday(page: Page, send: () => Promise<void>): Promise<void> {
  await expect(page.locator('[data-chat-skeleton]')).toHaveCount(0)
  const before = await page.locator('[data-chat-row]').evaluateAll(els => els.map(e => e.getAttribute('data-chat-row')))
  await send()
  // Polled from the test's side, so a spec that fakes the page's clock still sees the row arrive.
  let started = ''
  await expect.poll(async () => {
    if ((await page.evaluate(() => location.hash)).startsWith('#/chats/')) return (started = '#')
    const now = await page.locator('[data-chat-row]').evaluateAll(els => els.map(e => e.getAttribute('data-chat-row')))
    return (started = now.find(id => id !== null && !before.includes(id)) ?? '')
  }, { message: 'the question started a chat' }).not.toBe('')
  if (started !== '#') await page.locator(`[data-chat-row="${started}"] [data-chat-open]`).first().click()
  await expect(page).toHaveURL(/#\/chats\/(?!new$|all$)[^/]+$/)
}

/** Types `question` in Today's field and sends it (Enter, or the Send button as a touch screen does), then opens its chat. */
export async function askFromToday(page: Page, question: string, how: 'enter' | 'button' = 'enter'): Promise<void> {
  await sendFromToday(page, async () => {
    await todayField(page).fill(question)
    if (how === 'enter') await page.keyboard.press('Enter')
    else await page.locator('[data-composer] [data-composer-send]').click()
  })
}

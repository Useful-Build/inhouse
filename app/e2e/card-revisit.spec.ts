// A chat's cards draw as they were on a revisit, from its first frame, and on a cold open too (its page carries its cards).
// It would fail if, coming back to a chat whose approvals and question this tab has read, or opening one cold (a reload
// on it): a card showed "Loading the action." in any frame (or, on a revisit, "Loading the question."), or a waiting
// approval was missing from any frame that shows its chat (left out until it was read again).
import type { Page } from '@playwright/test'
import { expect, fxFor, test } from './support/fx.js'

const log = (page: Page) => page.getByRole('log', { name: 'Conversation' })
const POST = 'Post to #ops-alerts in Slack'
// The post's turn ends on this line; the card waits above it.
const POST_TURN = 'One more thing: should the Wholesale heads-up go out'

interface Frame { chat: boolean; post: boolean; loadingAction: boolean; loadingQuestion: boolean }

test('coming back to a chat, its waiting cards are there from the first frame and no card shows its loading line', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await fxFor(page, undefined).seed({ scenario: 'Normal' })
  await page.goto('/?demo#/chats/order-tags')
  const post = log(page).locator('[data-action-card]').filter({ has: page.getByRole('heading', { name: POST, exact: true }) })
  await expect(post).toBeVisible()
  // The chat's open question is asked in the composer (its card in the thread draws nothing).
  await expect(page.locator('[data-composer] [data-composer-question]')).toBeVisible()
  await page.goto('/?demo#/chats/refunds')
  await expect(log(page)).toBeVisible()
  await expect(log(page)).not.toContainText(POST_TURN)

  // Every frame from the switch back on: is the chat drawn, and are its cards there and none loading.
  await page.evaluate(([title, turn]) => {
    const w = window as unknown as { cardFrames: Frame[] }
    w.cardFrames = []
    const tick = () => {
      const thread = document.querySelector('[role="log"][aria-label="Conversation"]')
      const cards = [...(thread?.querySelectorAll('[data-action-card]') ?? [])]
      w.cardFrames.push({
        chat: !!thread?.textContent?.includes(turn),
        post: cards.some(c => c.querySelector('h1,h2,h3,h4')?.textContent === title),
        loadingAction: !!thread?.querySelector('[data-action-card="loading"]'),
        loadingQuestion: !!thread?.querySelector('[data-question="loading"]'),
      })
      if (w.cardFrames.length < 90) requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
    location.hash = '#/chats/order-tags'
  }, [POST, POST_TURN] as const)
  await expect.poll(() => page.evaluate(() => (window as unknown as { cardFrames: Frame[] }).cardFrames.length), { timeout: 10_000 }).toBe(90)
  const frames = await page.evaluate(() => (window as unknown as { cardFrames: Frame[] }).cardFrames)
  const shown = frames.filter(f => f.chat)
  expect(shown.length, 'frames that show the chat').toBeGreaterThan(30)
  expect(shown.filter(f => !f.post).length, 'frames showing the chat without its waiting approval').toBe(0)
  expect(frames.filter(f => f.loadingAction).length, 'frames with "Loading the action."').toBe(0)
  expect(frames.filter(f => f.loadingQuestion).length, 'frames with "Loading the question."').toBe(0)
})

test('opened cold (a reload on the chat), its waiting approval is in every frame that shows the chat, and never shows its loading line', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await fxFor(page, undefined).seed({ scenario: 'Normal' })
  // Sampled from the page's first frame, before the app's code runs.
  await page.addInitScript(([title, turn]) => {
    const w = window as unknown as { coldFrames: Frame[] }
    w.coldFrames = []
    const tick = () => {
      const thread = document.querySelector('[role="log"][aria-label="Conversation"]')
      const cards = [...(thread?.querySelectorAll('[data-action-card]') ?? [])]
      w.coldFrames.push({
        chat: !!thread?.textContent?.includes(turn),
        post: cards.some(c => c.querySelector('h1,h2,h3,h4')?.textContent === title),
        loadingAction: !!thread?.querySelector('[data-action-card="loading"]'),
        loadingQuestion: !!thread?.querySelector('[data-question="loading"]'),
      })
      if (w.coldFrames.length < 240) requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }, [POST, POST_TURN] as const)
  await page.goto('/?demo#/chats/order-tags')
  await expect.poll(() => page.evaluate(() => (window as unknown as { coldFrames: Frame[] }).coldFrames.length), { timeout: 15_000 }).toBe(240)
  const frames = await page.evaluate(() => (window as unknown as { coldFrames: Frame[] }).coldFrames)
  const shown = frames.filter(f => f.chat)
  expect(shown.length, 'frames that show the chat').toBeGreaterThan(30)
  expect(shown.filter(f => !f.post).length, 'frames showing the chat without its waiting approval').toBe(0)
  expect(frames.filter(f => f.loadingAction).length, 'frames with "Loading the action."').toBe(0)
  // A question still open is read by its card on a cold open (the page carries only settled ones), and says "Loading the
  // question." only once that is slow (src/screens/chat/ChatQuestion.test.ts), so a slow runner may show it here.
})

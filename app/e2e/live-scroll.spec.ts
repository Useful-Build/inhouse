// While an answer is live the view never follows its end (U-02, option A): the question asked stays where it settled for
// the whole turn, the answer grows on below it, and the reader scrolls down or taps Jump to latest. The demo's query answer
// (one text part: a code block and a wide table, taller than the view) is asked in a sample chat at desktop and phone
// width, with every animation frame sampled in the page. It would fail if: the view moved at any frame from the question
// settling to a second after the answer's last words (auto-follow back on while live, or at the turn's end); the question
// didn't settle near the top; the turn ended with the view at the bottom; or Jump to latest didn't take the reader there.
import { expect, fxFor, test } from './support/fx.js'
import type { Page } from '@playwright/test'

const QUERY_Q = "Give me the query for last week's orders by SKU"
/** Frames Message Scroller may take to settle a new question (it measures on the frame after a resize). */
const SETTLE_FRAMES = 3
/** How long after the last words the view is still watched. */
const AFTER_MS = 1000

type Frame = { t: number; scroll: number; below: number; client: number; q: number | null; busy: boolean; stop: boolean }

const log = (page: Page) => page.getByRole('log', { name: 'Conversation' })
const jump = (page: Page) => page.getByRole('button', { name: 'Jump to latest' })

/** Samples every frame until AFTER_MS past the turn's end (no Stop, the log no longer busy). */
async function startSampler(page: Page) {
  await page.evaluate(({ q, afterMs }) => {
    const w = window as unknown as { __frames: Frame[]; __done: boolean }
    w.__frames = []
    w.__done = false
    const logEl = document.querySelector('[role="log"]')!
    const vp = logEl.closest('[data-slot=message-scroller-viewport]')!
    let endedAt: number | null = null
    let started = false
    const tick = (t: number) => {
      const view = vp.getBoundingClientRect()
      const asked = [...logEl.querySelectorAll('[data-chat-msg]')].find(e => e.textContent?.includes(q) && !e.matches('[data-answer]'))
      const stop = !!document.querySelector('[data-composer] [data-composer-send][aria-label="Stop"]')
      const busy = logEl.getAttribute('aria-busy') === 'true'
      if (stop) started = true
      w.__frames.push({
        t, scroll: vp.scrollTop, below: vp.scrollHeight - vp.scrollTop - vp.clientHeight, client: vp.clientHeight,
        q: asked ? asked.getBoundingClientRect().top - view.top : null, busy, stop,
      })
      if (started && !stop && !busy && endedAt === null) endedAt = t
      if (endedAt !== null && t - endedAt >= afterMs) { w.__done = true; return }
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }, { q: QUERY_Q, afterMs: AFTER_MS })
}

for (const [name, viewport] of [['desktop', { width: 1440, height: 900 }], ['phone', { width: 390, height: 844 }]] as const) {
  test(`${name}: while an answer is live the view never follows it; Jump to latest goes to the end`, async ({ page }) => {
    await page.setViewportSize(viewport)
    await fxFor(page, undefined).seed({ scenario: 'Normal', demo: { ambient: 'Always' } })
    await page.goto('/?demo#/chats/refunds')
    await expect(log(page).getByText('Refund requests rose').first()).toBeVisible()
    await startSampler(page)
    await page.getByRole('textbox', { name: 'Message Inhouse' }).fill(QUERY_Q)
    // Send, not Enter: at phone width Enter is a new line.
    await page.locator('[data-composer] [data-composer-send]').click()
    await expect.poll(() => page.evaluate(() => (window as unknown as { __done: boolean }).__done), { timeout: 30_000 }).toBe(true)
    const frames = await page.evaluate(() => (window as unknown as { __frames: Frame[] }).__frames)

    // The question settles near the top: in the top 40% of the view.
    const first = frames.findIndex(f => f.q !== null)
    expect(first, 'the question shows').toBeGreaterThanOrEqual(0)
    const settled = frames[first + SETTLE_FRAMES]
    expect(settled.q!).toBeGreaterThanOrEqual(0)
    expect(settled.q!).toBeLessThanOrEqual(settled.client * 0.4)
    // From then on, live and after: neither the view nor the question moves a pixel.
    const after = frames.slice(first + SETTLE_FRAMES)
    expect(after.some(f => f.stop), 'the turn was sampled while live').toBe(true)
    const moved = after.filter(f => Math.abs(f.scroll - settled.scroll) > 0.5 || Math.abs(f.q! - settled.q!) > 0.5)
    expect(moved.slice(0, 3).map(f => ({ ...f, t: Math.round(f.t - settled.t) })), `the view moved from scrollTop ${settled.scroll}`).toEqual([])
    // The answer ran on below the view: following would have kept it at the end.
    const end = frames.at(-1)!
    expect(end.below, 'the answer runs on below the view').toBeGreaterThan(100)

    // One tap takes the reader to the end.
    await expect(jump(page)).toBeVisible()
    await jump(page).click()
    await expect.poll(() => log(page).evaluate(el => { const v = el.closest('[data-slot=message-scroller-viewport]')!; return v.scrollHeight - v.scrollTop - v.clientHeight })).toBeLessThanOrEqual(1)
    await expect(jump(page)).toHaveCount(0)
  })
}

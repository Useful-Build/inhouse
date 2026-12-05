// TEMPORARY diagnostic (P8): who writes the scroll position after Retry. Not part of the final PR.
import { expect, fxFor, test } from './support/fx.js'
import type { Page } from '@playwright/test'

const PO_Q = 'Which purchase orders are running late?'
const log = (page: Page) => page.getByRole('log', { name: 'Conversation' })

for (const anchorOff of [false, true]) test(`diag: Retry scroll writes, overflow-anchor none: ${anchorOff}`, async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 560 })
  await page.clock.install()
  await fxFor(page, undefined).seed({ scenario: 'Normal', demo: { ambient: 'Always' } })
  await page.goto('/?demo#/chats/refunds')
  await expect(log(page).getByText('Refund requests rose').first()).toBeVisible()
  await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 1000)
  await page.evaluate(anchorOff => {
    const w = window as unknown as { __w: string[]; __on: boolean }
    w.__w = []; w.__on = false
    const vp = document.querySelector('[data-slot=message-scroller-viewport]') as HTMLElement
    const sp = () => { const s = document.querySelector('[data-message-scroller-spacer]') as HTMLElement | null; return s ? `${s.hidden ? 'hidden' : 'shown'}:${s.offsetHeight}` : 'none' }
    const note = (what: string, v: unknown) => { if (w.__on) w.__w.push(`${what} ${JSON.stringify(v)} now=${vp.scrollTop} max=${vp.scrollHeight - vp.clientHeight} spacer=${sp()} scrollAnchorRows=${[...document.querySelectorAll('[data-scroll-anchor=true]')].length} :: ${(new Error().stack ?? '').split('\n').slice(2, 7).map(l => l.trim().replace(/https?:\/\/[^/]+/, '')).join(' | ')}`) }
    if (anchorOff) vp.style.overflowAnchor = 'none'
    for (const m of ['scrollIntoView', 'scrollBy', 'scroll', 'scrollTo'] as const) {
      const orig = (Element.prototype as unknown as Record<string, (...a: unknown[]) => void>)[m]
      ;(Element.prototype as unknown as Record<string, unknown>)[m] = function (this: Element, ...a: unknown[]) { note(`proto ${m} on <${this.tagName.toLowerCase()} ${this.getAttribute('data-slot') ?? this.className.toString().slice(0, 30)}>`, a); return orig.apply(this, a) }
    }
    const desc = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!
    Object.defineProperty(vp, 'scrollTop', { get() { return desc.get!.call(this) }, set(v) { note('set scrollTop', v); desc.set!.call(this, v) }, configurable: true })
    const st = vp.scrollTo.bind(vp) as (...a: unknown[]) => void
    ;(vp as unknown as { scrollTo: (...a: unknown[]) => void }).scrollTo = (...a: unknown[]) => { note('scrollTo', a); st(...a) }
    vp.addEventListener('scroll', () => note('scroll event', vp.scrollTop), { passive: true })
    vp.addEventListener('wheel', () => note('wheel event', 0), { passive: true })
  }, anchorOff)
  await page.getByRole('textbox', { name: 'Message Inhouse' }).fill(PO_Q)
  await page.locator('[data-composer] [data-composer-send]').click()
  await expect.poll(async () => { await page.clock.runFor(50); return log(page).locator('[data-note]').count() }, { intervals: [25] }).toBeGreaterThan(0)
  await page.locator('[data-composer] [data-composer-send][aria-label="Stop"]').click()
  const retry = log(page).getByRole('button', { name: 'Retry' })
  await expect.poll(async () => { await page.clock.runFor(50); return retry.count() }, { intervals: [25] }).toBe(1)
  for (let i = 0; i < 40; i++) await page.clock.runFor(50)
  await log(page).evaluate(el => { const v = el.closest('[data-slot=message-scroller-viewport]')!; v.scrollTop = v.scrollHeight })
  await page.clock.runFor(100)
  await page.evaluate(() => { (window as unknown as { __on: boolean }).__on = true })
  await retry.click()
  for (let i = 0; i < 120; i++) await page.clock.runFor(50)
  const lines = await page.evaluate(() => (window as unknown as { __w: string[] }).__w)
  console.log(`DIAG-BEGIN anchorOff=${anchorOff}\n` + lines.join('\n') + '\nDIAG-END')
  await page.clock.resume()
})

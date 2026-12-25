// The page checks several specs make at the same moments: axe, no sideways scroll and a named screenshot of the run.
import AxeBuilder from '@axe-core/playwright'
import type { Locator, Page } from '@playwright/test'
import { expect, fxFor, test, type Theme } from './fx.js'
import { settleAnimations } from './settle-animations.js'

async function axeClean(page: Page, name: string) {
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
  expect(violations.map(v => `${v.id}: ${v.nodes.map(n => n.target.join(' ')).join(', ')}`), name).toEqual([])
}
const pageFits = (page: Page, name: string) =>
  expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), { message: `${name} scrolls sideways` }).toBe(true)

/** The demo on a controllable page clock, seeded Normal in the theme, at `hash`. */
export async function startDemo(page: Page, hash: string, theme: Theme) {
  await page.clock.install()
  await fxFor(page, undefined).seed({ scenario: 'Normal', theme })
  await page.goto('/?demo' + hash)
}

/** The settled page passes axe and doesn't scroll sideways; `also` runs before the screenshot. */
export async function checked(page: Page, name: string, { fullPage = false, also }: { fullPage?: boolean; also?: () => Promise<void> } = {}) {
  await settleAnimations(page)
  await axeClean(page, name)
  await pageFits(page, name)
  await also?.()
  await page.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage })
}

export async function noSidewaysScroll(page: Page) {
  // Polled: right after a resize or a navigation the layout may not have settled yet. A real overflow still fails.
  await expect.poll(() => page.evaluate(() => Math.max(...[document.documentElement, document.querySelector('main')!].map(e => e.scrollWidth - e.clientWidth))),
    { message: 'horizontal overflow in px (page or main)' }).toBeLessThanOrEqual(1)
}

/** axe and no sideways scroll in light, then in dark, with a screenshot of each: the page, or `shot` when given. */
export async function checkBothThemes(page: Page, name: string, { fullPage = true, shot }: { fullPage?: boolean; shot?: Locator } = {}) {
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme })
    if (scheme === 'dark') await expect(page.locator('html')).toHaveClass(/\bdark\b/)
    else await expect(page.locator('html')).not.toHaveClass(/\bdark\b/)
    // Radix and the toasts animate in; axe reads colours mid-animation as low contrast (as a11y.spec.ts waits).
    await page.waitForFunction(() => document.getAnimations().every(a => a.playState !== 'running' || !(a.timeline instanceof DocumentTimeline) || a.effect?.getTiming().iterations === Infinity))
    await axeClean(page, `${name} ${scheme}`)
    await pageFits(page, `${name} ${scheme}`)
    const path = test.info().outputPath(`${name}-${scheme}.png`)
    if (shot) await shot.screenshot({ path })
    else await page.screenshot({ path, fullPage })
  }
  await page.emulateMedia({ colorScheme: 'light' })
}

/** No button, link or field overlaps the demo switcher's circle. */
export async function nothingUnderSwitcher(page: Page) {
  const hits = await page.evaluate(() => {
    const sw = document.querySelector<HTMLElement>('button[aria-label^="Demo switches"]')
    if (!sw) return ['the switcher is missing']
    const r = sw.getBoundingClientRect()
    const found: string[] = []
    for (const el of document.querySelectorAll<HTMLElement>('button, a[href], input, textarea, select, [role="button"]')) {
      if (el === sw || sw.contains(el)) continue
      const b = el.getBoundingClientRect()
      if (!b.width || !b.height) continue
      if (b.left < r.right && b.right > r.left && b.top < r.bottom && b.bottom > r.top) found.push((el.getAttribute('aria-label') ?? el.textContent ?? el.tagName).trim().slice(0, 40))
    }
    return found
  })
  expect(hits, 'controls under the demo switcher').toEqual([])
}

/**
 * Moves the paused clock `ms` at a time until `done` holds, checking before each move, so it never runs past the moment it
 * waits for. Polled in real time too: the chat's run code loads in its own chunk on the first send, and React draws (and
 * schedules the next reveal step) on its own task, so a fixed jump could fire before the timer it means to fire exists.
 */
export async function advanceUntil(page: Page, done: () => Promise<boolean>, ms: number, message: string, timeout = 15_000) {
  await expect.poll(async () => {
    if (await done()) return true
    await page.clock.runFor(ms)
    return done()
  }, { intervals: [25], timeout, message }).toBe(true)
}

/**
 * The clickable box of a control: its own box joined with its ::after hit area. The pseudo-element counts only with a
 * real width and height, measured from its computed position and size (an ::after with no horizontal inset is 0 px wide
 * and takes no taps).
 */
const hitBox = (el: Locator) => el.evaluate(e => {
  const r = e.getBoundingClientRect()
  const a = getComputedStyle(e, '::after')
  const w = parseFloat(a.width), h = parseFloat(a.height)
  if (a.position !== 'absolute' || !(w > 0) || !(h > 0)) return { w: r.width, h: r.height }
  // left and top are from the control's padding box (the border is a pixel at most here), then moved by any translate.
  const m = new DOMMatrixReadOnly(a.transform === 'none' ? undefined : a.transform)
  const left = parseFloat(a.left) + m.m41, top = parseFloat(a.top) + m.m42
  return { w: Math.max(r.width, left + w) - Math.min(0, left), h: Math.max(r.height, top + h) - Math.min(0, top) }
})
export const atLeast44 = async (el: Locator) => {
  const b = await hitBox(el)
  expect(b.w, 'hit area width').toBeGreaterThanOrEqual(44)
  expect(b.h, 'hit area height').toBeGreaterThanOrEqual(44)
}

/** The element on top at the middle of each target, with the Skyspace layer made hit-testable. It must never cover the UI. */
export async function skyspaceBehind(page: Page, mode: 'hero' | 'subtle', selectors: string[]) {
  const tops = await page.evaluate(({ m, sels }) => {
    // The full-shell Skyspace layer sits on the app shell behind both the floating sidebar and main.
    const bg = document.querySelector(`[data-skyspace="${m}"]`) as HTMLElement | null
    if (!bg) return null
    bg.style.pointerEvents = 'auto'
    const out = sels.map(sel => {
      const el = document.querySelector(sel)
      if (!el) return `${sel}: missing`
      const r = el.getBoundingClientRect()
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
      return top && bg.contains(top) ? `${sel}: skyspace on top` : 'ok'
    })
    bg.style.pointerEvents = 'none'
    return out
  }, { m: mode, sels: selectors })
  expect(tops, `skyspace (${mode}) layer exists`).not.toBeNull()
  expect(tops).toEqual(selectors.map(() => 'ok'))
}

// The shared wait for finished animations (support/settle-animations.ts): it waits for the finite ones, looks again when the
// browser cancels one (a transition replaced by a newer style change), skips the endless and scroll-driven ones, rethrows any
// other error, and keeps to the page or the element it was given. Runs on a blank page: no app, no seed, no timers.
import { expect, test, type Page } from '@playwright/test'
import { settleAnimations } from './support/settle-animations.js'

type Anims = Record<string, Animation>

test.beforeEach(async ({ page }) => {
  await page.setContent('<div id="a"></div><div id="parent"><div id="child"></div></div>')
})

/** Starts an animation named `name` on `#id` and keeps it on `window.anims`; `ms` of Infinity makes it endless. */
const start = (page: Page, name: string, id: string, ms: number) =>
  page.evaluate(([n, i, d]) => {
    const w = window as unknown as { anims?: Anims }
    w.anims ??= {}
    w.anims[n] = document.getElementById(i)!.animate({ opacity: [0.2, 1] }, d === -1 ? { duration: 100, iterations: Infinity } : { duration: d })
  }, [name, id, ms === Infinity ? -1 : ms] as const)
const state = (page: Page, name: string) => page.evaluate(n => (window as unknown as { anims: Anims }).anims[n].playState, name)

/**
 * The browser cancels an animation (a replaced transition) while something waits on its `finished`. Here the page does it
 * once, the moment a waiter first asks for `finished`, so the AbortError path runs every time and no timer is involved.
 * With `replace`, a 500 ms animation on `#a` (kept as `next`) starts right after the cancel, as a newer style change does.
 */
const cancelWhenAwaited = (page: Page, replace = false) =>
  page.evaluate(replaceToo => {
    const original = Object.getOwnPropertyDescriptor(Animation.prototype, 'finished')!.get!
    let done = false
    Object.defineProperty(Animation.prototype, 'finished', {
      configurable: true,
      get(this: Animation) {
        const promise = original.call(this) as Promise<Animation>
        if (!done) {
          done = true
          this.cancel()
          if (replaceToo) (window as unknown as { anims: Anims }).anims.next = document.getElementById('a')!.animate({ opacity: [0.2, 1] }, { duration: 500 })
        }
        return promise
      },
    })
  }, replace)

test('waits for a finite animation to end', async ({ page }) => {
  await start(page, 'a', 'a', 400)
  await settleAnimations(page)
  expect(await state(page, 'a')).toBe('finished')
})

test('a cancelled animation is not an error: it looks again and ends', async ({ page }) => {
  await start(page, 'long', 'a', 60_000)
  await cancelWhenAwaited(page)
  await settleAnimations(page)
  expect(await state(page, 'long')).toBe('idle')
})

test('after a cancel it waits for the animation that replaced it', async ({ page }) => {
  await start(page, 'old', 'a', 60_000)
  await cancelWhenAwaited(page, true)
  await settleAnimations(page)
  expect(await state(page, 'old')).toBe('idle')
  expect(await state(page, 'next')).toBe('finished')
})

test('endless and scroll-driven animations are skipped', async ({ page }) => {
  await start(page, 'pulse', 'a', Infinity)
  await page.evaluate(() => {
    const scroller = document.createElement('div')
    scroller.style.cssText = 'overflow:auto;height:20px'
    scroller.innerHTML = '<div style="height:200px"></div>'
    document.body.append(scroller)
    ;(window as unknown as { anims: Anims }).anims.scroll = document.getElementById('child')!.animate({ opacity: [0, 1] }, { timeline: new ScrollTimeline({ source: scroller }) })
  })
  await settleAnimations(page)
  expect(await state(page, 'pulse')).toBe('running')
  expect(await state(page, 'scroll')).toBe('running')
})

test('a paused animation is skipped: it is not running, so the wait does not hang on it', async ({ page }) => {
  await start(page, 'held', 'a', 60_000)
  await page.evaluate(() => (window as unknown as { anims: Anims }).anims.held.pause())
  await settleAnimations(page)
  expect(await state(page, 'held')).toBe('paused')
  // And the wait still covers a running one next to it.
  await start(page, 'moving', 'child', 400)
  await settleAnimations(page)
  expect(await state(page, 'moving')).toBe('finished')
  expect(await state(page, 'held')).toBe('paused')
})

test('an error other than a cancel is thrown, not swallowed', async ({ page }) => {
  await start(page, 'a', 'a', 60_000)
  await page.evaluate(() => Object.defineProperty(Animation.prototype, 'finished', { get: () => Promise.reject(new TypeError('boom')) }))
  await expect(settleAnimations(page)).rejects.toThrow('boom')
})

test('a locator keeps to its element: its descendants only with subtree, never the rest of the page', async ({ page }) => {
  await start(page, 'other', 'a', 60_000)
  await start(page, 'inner', 'child', 60_000)
  // Nothing runs on #parent itself, so there's nothing to wait for (a wait on #child would never end).
  await settleAnimations(page.locator('#parent'))
  expect(await state(page, 'inner')).toBe('running')
  // With its subtree it waits for #child (cancelled as it's awaited), and still not for #a.
  await cancelWhenAwaited(page)
  await settleAnimations(page.locator('#parent'), { subtree: true })
  expect(await state(page, 'inner')).toBe('idle')
  expect(await state(page, 'other')).toBe('running')
})

// Opening and closing Today's composer, frame by frame at 1440 x 900 and 1280 x 800. It would fail if:
//  - the front card's y or the switch's y reverses direction while the composer opens or closes;
//  - any single frame steps a card or the switch by more than MAX_STEP px, so the move jumps instead of easing;
//  - the open or close never settles back to rest.
// Runs in the `motion` project only (MOTION=1: `gh workflow run motion`).
import { writeFileSync } from 'node:fs'
import { expect, test } from '../support/fx.js'
import { atRest, fontsReady } from '../states.js'
import type { Page } from '@playwright/test'

type Frame = {
  t: number; phase: string; card: number | null; sw: number | null; composer: number; flex: string
  composing: boolean; scale: string; room: string; ringScale: string; ringMargin: string; lift: string; hint: number; scroll: number
  styleH: string; computedH: string
}
interface Run { frames: Frame[]; clicks: number[] }

/** The most a card or the switch may move in one frame while easing: a jump is well over this. */
const MAX_STEP = 6
/** A small step backwards from rounding or a subpixel layout doesn't count as reversing. */
const TOLERANCE = 0.3

const field = (page: Page) => page.getByRole('textbox', { name: 'Ask Inhouse' })
const composer = (page: Page) => page.locator('[data-composer]')

/** Starts a per-frame sampler in the page, reading the front card's and switch's tops and the composer's height. */
const start = (page: Page) => page.evaluate(() => {
  const w = window as unknown as { __run: Run & { stop: boolean }; __phase: string }
  w.__phase = 'rest'
  w.__run = { frames: [], clicks: [], stop: false }
  addEventListener('click', () => { w.__run.clicks.push(performance.now()) }, true)
  const tick = () => {
    const card = document.querySelector('[data-front]')
    const sw = document.querySelector('[data-today-switch]')
    const box = document.querySelector('[data-composer]')
    const ring = document.querySelector<HTMLElement>('[data-today-ring]')
    const lift = document.querySelector<HTMLElement>('[data-today-lift]')
    const frame = document.querySelector<HTMLElement>('[data-today-frame]')
    const hint = document.querySelector<HTMLElement>('[data-ring-hint]')
    const middle = document.querySelector<HTMLElement>('[data-today-middle]')
    const cs = (el: Element | null, prop: string) => (el ? getComputedStyle(el).getPropertyValue(prop) : '')
    w.__run.frames.push({
      t: performance.now(),
      phase: w.__phase,
      card: card ? card.getBoundingClientRect().top : null,
      sw: sw ? sw.getBoundingClientRect().top : null,
      composer: box ? box.getBoundingClientRect().height : 0,
      flex: box?.getAttribute('data-composer-flex') ?? '',
      composing: ring?.hasAttribute('data-composing') ?? false,
      scale: frame?.style.getPropertyValue('--today-scale') ?? '',
      room: frame?.style.getPropertyValue('--today-fit-room') ?? '',
      ringScale: cs(ring, 'scale'),
      ringMargin: cs(ring, 'margin-bottom'),
      lift: cs(lift, 'translate'),
      hint: hint ? hint.getBoundingClientRect().height : -1,
      scroll: middle?.scrollTop ?? -1,
      styleH: box instanceof HTMLElement ? box.style.height : '',
      computedH: cs(box, 'height'),
    })
    if (!w.__run.stop) requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
})

const phase = (page: Page, name: string) => page.evaluate(n => { (window as unknown as { __phase: string }).__phase = n }, name)
const frameCount = (page: Page) => page.evaluate(() => (window as unknown as { __run: Run }).__run.frames.length)
const moreFrames = async (page: Page, n: number) => {
  const want = await frameCount(page) + n
  await page.waitForFunction(m => (window as unknown as { __run: Run }).__run.frames.length >= m, want)
}
const stop = (page: Page): Promise<Run> => page.evaluate(() => {
  const w = window as unknown as { __run: Run & { stop: boolean } }
  w.__run.stop = true
  return { frames: w.__run.frames, clicks: w.__run.clicks }
})

/** Checks a move's frames: it moved, changed one way only, and never stepped more than MAX_STEP in a frame. */
function eased(frames: Frame[], read: (f: Frame) => number, label: string): void {
  const values = frames.map(read)
  expect(values.length, `${label}: frames`).toBeGreaterThan(3)
  const net = values.at(-1)! - values[0]!
  expect(Math.abs(net), `${label}: moved (${net.toFixed(1)} px)`).toBeGreaterThan(1)
  const dir = Math.sign(net)
  let worst = 0
  let worstAt = 0
  for (let i = 1; i < values.length; i++) {
    const d = values[i]! - values[i - 1]!
    if (d * dir < -TOLERANCE) {
      throw new Error(`${label}: reversed at ${frames[i]!.phase} frame ${i}: ${values[i - 1]!.toFixed(2)} -> ${values[i]!.toFixed(2)} (${d.toFixed(2)} px)`)
    }
    if (Math.abs(d) > Math.abs(worst)) { worst = d; worstAt = i }
  }
  expect(Math.abs(worst), `${label}: largest single-frame step ${worst.toFixed(2)} px at frame ${worstAt}`).toBeLessThanOrEqual(MAX_STEP)
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 800 }]) {
  const label = `${viewport.width} x ${viewport.height}`
  test(`Today's composer opens and closes smoothly at ${label}`, async ({ fx, page }) => {
    await page.setViewportSize(viewport)
    await fx.seed({ scenario: 'Busy morning', demo: { ambient: 'Off' } })
    await page.goto('/?demo#/today')
    await expect(page.locator('[data-today-frame]')).toBeVisible()
    await expect(page.locator('[data-front]')).toBeVisible()
    await fontsReady(page)
    await atRest(page)
    await start(page)
    await moreFrames(page, 5)

    await phase(page, 'open')
    await field(page).click()
    await expect(composer(page)).toHaveAttribute('data-composer-flex', 'open')
    await atRest(page)
    await expect.poll(async () => Math.round((await composer(page).boundingBox())!.height)).toBe(110)
    await moreFrames(page, 10)

    await phase(page, 'close')
    await page.locator('[data-today-date]').click()
    await expect(composer(page)).toHaveAttribute('data-composer-flex', 'rest')
    await atRest(page)
    await expect.poll(async () => Math.round((await composer(page).boundingBox())!.height)).toBe(56)
    await moreFrames(page, 10)

    const run = await stop(page)
    writeFileSync(test.info().outputPath(`frames-today-composer-${viewport.width}x${viewport.height}.json`), JSON.stringify(run, null, 1))
    /** One move from the last frame before its state flips to the frames after it, through the phase. */
    const move = (name: string, state: 'open' | 'rest') => {
      const at = run.frames.findIndex((f, i) => i > 0 && f.phase === name && f.flex !== run.frames[i - 1]!.flex && f.flex === state)
      expect(at, `${name}: the flex state flipped to ${state}`).toBeGreaterThan(0)
      const end = run.frames.findIndex((f, i) => i > at && f.phase !== name)
      return run.frames.slice(at - 1, end < 0 ? undefined : end)
    }
    const open = move('open', 'open')
    const close = move('close', 'rest')
    eased(open, f => f.card!, `open card at ${label}`)
    eased(open, f => f.sw!, `open switch at ${label}`)
    eased(close, f => f.card!, `close card at ${label}`)
    eased(close, f => f.sw!, `close switch at ${label}`)
  })
}

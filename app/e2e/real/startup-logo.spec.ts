// The startup logo in a real browser (src/shell/Handoff.tsx), on the test build: a first visit's loading screen while the
// first read (`/api/me`) is held, then the way to the sidebar's mark. The page's clock is paused, so the logo is exactly
// where the test puts it and nothing depends on the runner's speed: a logo that starts to move and shouldn't would stay on
// screen for good. When it draws, skips and stops is src/App.startup.test.ts; this holds what needs a layout: where the
// logo starts, that it lands on the mark it is swapped for, and that a click goes through it. It would fail if:
//  - the logo isn't in the window's middle at 88 px, or covers the status;
//  - it leaves from anywhere else than where the loading screen drew it, or lands off the sidebar's mark or the rail's;
//  - the sidebar can't be used while it moves, or something moves in the layout when it lands;
//  - it shows before it was finished, with reduced motion, after an error or on a returning visit.
import type { Locator, Page, Route } from '@playwright/test'
import { open, signInAs, startCollapsed } from '../support/clients/real.js'
import { startSignedInHint } from '../support/clients/signed-in-hint.js'
import { expect, test } from '../support/test-build/index.js'

const DRAW_MS = 840
const DOCK_MS = 420
const FRAME_MS = 16
const logo = (page: Page) => page.locator('[data-startup-mark]')
const flight = (page: Page) => page.locator('[data-mark-flight] svg')
const mark = (page: Page) => page.locator('#sidebar [data-mark-landing]')

/** Middle and width, to the nearest half pixel. */
async function placeOf(l: Locator) {
  const b = (await l.boundingBox())!
  const near = (n: number) => Math.round(n * 2) / 2
  return { x: near(b.x + b.width / 2), y: near(b.y + b.height / 2), width: near(b.width) }
}

/**
 * Opens the app with the clock paused and `/api/me` held until the returned function is called (`answer`: the server's own
 * answer, or the test's).
 */
async function openHeld(page: Page, answer: (route: Route) => Promise<void> = route => route.fallback()): Promise<() => void> {
  await page.clock.install()
  // Paused before the document's first script runs, so not one frame of the drawing goes by unasked.
  await page.clock.pauseAt(Date.now() + 1000)
  let release!: () => void
  const held = new Promise<void>(r => { release = r })
  await page.route('**/api/me', async route => { await held; await answer(route) })
  await open(page, 'admin', '#/settings/team-data')
  return release
}

/** Runs the clock until the logo is finished. */
async function finishDrawing(page: Page) {
  await expect(logo(page)).toHaveAttribute('data-startup-mark', 'drawing')
  await page.clock.runFor(DRAW_MS + 2 * FRAME_MS)
  await expect(logo(page)).toHaveAttribute('data-startup-mark', 'drawn')
}

test.beforeEach(async ({ context }) => { await signInAs(context, 'admin') })
// The CSP guard waits for an animation frame as it ends.
test.afterEach(async ({ page }) => { await page.clock.resume() })

for (const rail of [false, true]) {
  test(`a finished logo moves from the middle to the mark in ${rail ? 'the rail' : 'the sidebar'}, which can be used meanwhile`, async ({ page }) => {
    if (rail) await startCollapsed(page)
    const release = await openHeld(page)
    try {
      await finishDrawing(page)
      // The svg is twice the logo's 88 px; the artwork's middle is what sits in the window's.
      await expect.poll(() => placeOf(logo(page))).toEqual({ x: 724, y: 450, width: 176 })
      const status = page.getByRole('status').filter({ hasText: 'Loading…' })
      await expect(status).toBeVisible()
      await expect.poll(async () => (await status.boundingBox())!.y).toBeGreaterThan(450 + 44)
      await expect(page.locator('#sidebar')).toHaveCount(0)
    } finally {
      release()
    }
    // The app is there at once, with the logo where the loading screen had it.
    await expect(mark(page)).toBeAttached()
    await expect(page.locator('[data-app-loading]')).toHaveCount(0)
    await expect.poll(() => placeOf(flight(page))).toEqual({ x: 724, y: 450, width: 88 })
    await expect(mark(page)).toHaveCSS('visibility', 'hidden')
    const target = await placeOf(mark(page))
    expect(target.width).toBe(22)

    // A click where the logo is reaches the page under it.
    expect(await page.evaluate(() => document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.closest('[data-mark-flight]') ?? null)).toBeNull()
    await page.locator('#sidebar').getByRole('navigation', { name: 'Main' }).getByRole('button', { name: /^Approvals/ }).click()
    await expect.poll(() => new URL(page.url()).hash).toBe('#/approvals')
    await expect(flight(page)).toHaveCount(1)

    // Frame by frame, so the last place it was seen is one frame short of the mark: at most 3 px away, over a 700 px way.
    let last = await placeOf(flight(page))
    for (let ran = 0; ran <= DOCK_MS + 2 * FRAME_MS && await flight(page).count() > 0; ran += FRAME_MS) {
      last = await placeOf(flight(page))
      await page.clock.runFor(FRAME_MS)
    }
    await expect(flight(page)).toHaveCount(0)
    expect(Math.max(Math.abs(last.x - target.x), Math.abs(last.y - target.y), last.width - target.width)).toBeLessThanOrEqual(4)
    await expect(mark(page)).toHaveCSS('visibility', 'visible')
    await expect.poll(() => placeOf(mark(page))).toEqual(target)
  })
}

test('a window resized while the logo moves shows the sidebar\'s mark at once', async ({ page }) => {
  const release = await openHeld(page)
  try { await finishDrawing(page) } finally { release() }
  await expect(flight(page)).toHaveCount(1)
  await page.clock.runFor(5 * FRAME_MS)
  await expect(flight(page)).toHaveCount(1)
  await page.setViewportSize({ width: 1200, height: 800 })
  await page.clock.runFor(2 * FRAME_MS)
  await expect(flight(page)).toHaveCount(0)
  await expect(mark(page)).toBeVisible()
})

test('a fast first read shows the app over a logo still drawing, and nothing moves', async ({ page }) => {
  const release = await openHeld(page)
  try {
    await expect(logo(page)).toHaveAttribute('data-startup-mark', 'drawing')
    await page.clock.runFor(DRAW_MS / 2)
    await expect(logo(page)).toHaveAttribute('data-startup-mark', 'drawing')
  } finally {
    release()
  }
  await expect(mark(page)).toBeVisible()
  await expect(logo(page)).toHaveCount(0)
  await expect(flight(page)).toHaveCount(0)
})

test('with reduced motion the logo is finished from the start and never moves', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const release = await openHeld(page)
  try {
    // No time has passed on the page's clock.
    await expect(logo(page)).toHaveAttribute('data-startup-mark', 'drawn')
    await page.clock.runFor(DRAW_MS + 2 * FRAME_MS)
  } finally {
    release()
  }
  await expect(mark(page)).toBeVisible()
  await expect(flight(page)).toHaveCount(0)
})

test('a first read that fails shows the load error without the logo, and so does the app after Retry', async ({ page }) => {
  let failing = true
  const release = await openHeld(page, route => (failing
    ? route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'unavailable' } }) })
    : route.fallback()))
  try { await finishDrawing(page) } finally { release() }
  const alert = page.getByRole('alert').filter({ hasText: "Couldn't load Inhouse." })
  await expect(alert).toBeVisible()
  await expect(logo(page)).toHaveCount(0)
  await expect(flight(page)).toHaveCount(0)
  failing = false
  await alert.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect(mark(page)).toBeVisible()
  await expect(flight(page)).toHaveCount(0)
})

test('a browser that was signed in goes from the shell\'s frame to the app with no logo', async ({ page }) => {
  await startSignedInHint(page)
  const release = await openHeld(page)
  try {
    await expect(page.locator('[inert][aria-busy] #sidebar')).toBeVisible()
    await page.clock.runFor(DRAW_MS + 2 * FRAME_MS)
    await expect(logo(page)).toHaveCount(0)
  } finally {
    release()
  }
  await expect(page.locator('[inert][aria-busy]')).toHaveCount(0)
  await expect(mark(page)).toBeVisible()
  await expect(flight(page)).toHaveCount(0)
})

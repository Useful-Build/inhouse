// Today on a computer at short and wide windows: the ring scales continuously to fit the room between the header and the
// composer, holds at its floor and scrolls below it, the switch keeps its gap above the handled list, the header reaches
// the page's edges on a wide screen, and the paused pill clears the header's right side. It would fail if:
//  - the board's 1440 x 900 air values or full-size ring changed;
//  - a short window scrolled the middle instead of scaling the ring, or the dock or hint fell below the composer;
//  - the floor at 1280 x 620 didn't hold and scroll, or focusing a dock button didn't bring it into view;
//  - drag or the pointer tilt stopped tracking the pointer once the ring was scaled down;
//  - the open composer didn't compose its 0.94 lift with the fit scale or the dock fell under the open box;
//  - opening the composer ate the gap between the switch and the front card;
//  - a long draft grew the composer over the front card's actions, cutting them with nothing to scroll;
//  - the handled list touched the switch, kept a fit scale, or the composer left the foot;
//  - in a narrow window a card ran under the sidebar, off the window or over the header, or shrank with its type;
//  - the header's date or right side sat more than 44px from main's edges at 1920, or moved off centre;
//  - the Paused pill overlapped the money, ring or band dots on any of the three window sizes.
import type { Locator, Page } from '@playwright/test'
import { expect, test, type Fx } from './support/fx.js'
import { atRest, fontsReady } from './states.js'
import { dock, frontCard, ringCards } from './support/today-ring.js'

const MIN_SCALE = 0.76
const frame = (page: Page) => page.locator('[data-today-frame]')
const middle = (page: Page) => page.locator('[data-today-middle]')
const composer = (page: Page) => page.locator('[data-composer]')
const hint = (page: Page) => page.locator('[data-ring-hint]')
const header = (page: Page) => page.locator('[data-today-header]')
const switchBox = (page: Page) => page.locator('[data-today-switch]')

async function open(page: Page, fx: Fx, scenario: string, viewport: { width: number; height: number }) {
  await page.setViewportSize(viewport)
  await fx.seed({ scenario, demo: { ambient: 'Off' } })
  await page.goto('/?demo#/today')
  await expect(page.locator('[data-today-frame]')).toBeVisible()
  await fontsReady(page)
  await atRest(page)
}

/** The fit scale the frame carries, rounded down to 0.005 by the hook. */
const scaleOf = (page: Page) => frame(page).evaluate(el => parseFloat(getComputedStyle(el).getPropertyValue('--today-scale')))

const box = async (loc: Locator) => (await loc.boundingBox())!

/** The header, middle and dock stack without overlapping, and nothing scrolls the outer page. */
async function stacked(page: Page, label: string) {
  const head = await box(header(page))
  const view = await box(middle(page))
  const docked = await box(page.locator('[data-today-frame] > [data-bottom-dock]'))
  expect(head.y + head.height, `header overlaps the middle at ${label}`).toBeLessThanOrEqual(view.y + 0.5)
  expect(view.y + view.height, `middle overlaps the dock at ${label}`).toBeLessThanOrEqual(docked.y + 0.5)
  const pill = await box(composer(page))
  const foot = await box(frame(page))
  const gap = foot.y + foot.height - (pill.y + pill.height)
  expect(gap, `composer leaves the foot at ${label}`).toBeGreaterThanOrEqual(0)
  expect(gap, `composer floats above the foot at ${label}`).toBeLessThan(40)
}

/** The switch sits inside the middle's visible area and above whatever it labels. */
async function switchVisible(page: Page, label: string) {
  const sw = await box(switchBox(page))
  const view = await box(middle(page))
  expect(sw.y, `switch clipped above the middle at ${label}`).toBeGreaterThanOrEqual(view.y - 0.5)
  expect(sw.y + sw.height, `switch clipped below the middle at ${label}`).toBeLessThanOrEqual(view.y + view.height + 0.5)
}

/** Every part of the ring sits fully above the composer, and the middle has no scroll of its own. */
async function fits(page: Page, label: string) {
  const sizes = await middle(page).evaluate(el => ({ scroll: el.scrollHeight, client: el.clientHeight }))
  expect(sizes.scroll, `middle scrolls at ${label}`).toBeLessThanOrEqual(sizes.client)
  const pill = await box(composer(page))
  for (const [what, loc] of [['front card', frontCard(page)], ['dock', dock(page)], ['hint', hint(page)]] as const) {
    const b = await box(loc)
    expect(b.y + b.height, `${what} falls under the composer at ${label}`).toBeLessThanOrEqual(pill.y + 0.5)
  }
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 800 }, { width: 1280, height: 720 }]) {
  const label = `${viewport.width} x ${viewport.height}`
  test(`The ring fits ${label} with no scroll and its dock and hint above the composer`, async ({ fx, page }) => {
    await open(page, fx, 'Busy morning', viewport)
    await expect(frontCard(page)).toBeVisible()
    if (viewport.height === 900) {
      // 1440 x 900 keeps the board's air and a scale of 1.
      await expect.poll(() => scaleOf(page)).toBe(1)
      expect(await header(page).evaluate(el => getComputedStyle(el).paddingTop)).toBe('32px')
      expect(await page.locator('[data-today-status]').evaluate(el => getComputedStyle(el).marginTop)).toBe('14px')
      expect(await page.locator('[data-bottom-dock]').evaluate(el => getComputedStyle(el).paddingBottom)).toBe('22px')
    } else {
      await expect.poll(() => scaleOf(page)).toBeLessThan(1)
      await expect.poll(() => scaleOf(page)).toBeGreaterThanOrEqual(MIN_SCALE)
      await atRest(page)
    }
    await fits(page, label)
  })
}

test('A tool notice and the amber check line still fit at 1280 x 800 with a smaller ring', async ({ fx, page }) => {
  await open(page, fx, 'Partly checked', { width: 1280, height: 800 })
  await expect(frontCard(page)).toBeVisible()
  await expect(page.locator('[data-tool-notice=stripe]')).toBeVisible()
  await expect.poll(() => scaleOf(page)).toBeLessThan(1)
  await expect.poll(() => scaleOf(page)).toBeGreaterThanOrEqual(MIN_SCALE)
  await atRest(page)
  await fits(page, '1280 x 800 with a tool notice')
})

test('At 1280 x 620 the scale holds at its floor, the middle scrolls, and drag and tilt still track the pointer', async ({ fx, page }) => {
  await open(page, fx, 'Busy morning', { width: 1280, height: 620 })
  await expect.poll(() => scaleOf(page)).toBeCloseTo(MIN_SCALE, 3)
  const sizes = await middle(page).evaluate(el => ({ scroll: el.scrollHeight, client: el.clientHeight }))
  expect(sizes.scroll).toBeGreaterThan(sizes.client)

  await expect(frontCard(page)).toBeVisible()
  // Tilt follows the pointer inside the scaled card's own box.
  const card = await box(frontCard(page))
  const mid = await box(middle(page))
  const px = card.x + card.width * 0.75
  const py = Math.min(card.y + card.height * 0.35, mid.y + mid.height - 24)
  await page.mouse.move(px, py)
  const tiltError = () => frontCard(page).evaluate((el, x) => {
    const r = el.getBoundingClientRect()
    return Math.abs(parseFloat(el.style.getPropertyValue('--card-lean-y')) - ((x - r.left) / r.width - 0.5) * 7)
  }, px)
  await expect.poll(tiltError).toBeLessThan(0.5)

  // A drag turns by the pointer's movement in the stage's own pixels, not its screen pixels.
  const scale = await scaleOf(page)
  await page.mouse.down()
  await page.mouse.move(px - 100, py, { steps: 4 })
  const dragOf = () => page.locator('[data-ring-stage] > .transform-3d').evaluate(el => parseFloat(el.style.getPropertyValue('--ring-turn')))
  await expect.poll(async () => Math.abs((await dragOf()) - (-100 * 0.18) / scale)).toBeLessThan(0.5)
  await page.mouse.up()

  // Focus on a dock button scrolls the middle so the button sits above the composer.
  const done = dock(page).getByRole('button', { name: 'Done', exact: true })
  await done.focus()
  await expect(done).toBeFocused()
  await expect.poll(() => middle(page).evaluate(el => el.scrollTop)).toBeGreaterThan(0)
  const b = await box(done)
  const pill = await box(composer(page))
  expect(b.y + b.height).toBeLessThanOrEqual(pill.y + 0.5)
})

test('Opening the composer at 1280 x 800 composes its lift with the fit scale and keeps the dock above the box', async ({ fx, page }) => {
  await open(page, fx, 'Busy morning', { width: 1280, height: 800 })
  await expect(frontCard(page)).toBeVisible()
  await expect.poll(() => scaleOf(page)).toBeLessThan(1)
  await atRest(page)
  await page.getByRole('textbox', { name: 'Ask Inhouse' }).click()
  await expect(composer(page)).toHaveAttribute('data-composer-flex', 'open')
  const ring = page.locator('[data-today-ring]')
  const ringScale = () => ring.evaluate(el => parseFloat(getComputedStyle(el).scale))
  await expect.poll(async () => (await box(composer(page))).height).toBeCloseTo(110, 0)
  await expect.poll(async () => Math.abs((await ringScale()) - (await scaleOf(page)) * 0.94)).toBeLessThan(0.01)
  await atRest(page)
  const fitOpen = await scaleOf(page)
  expect(fitOpen).toBeGreaterThanOrEqual(MIN_SCALE / 0.94)
  expect(fitOpen * 0.94).toBeGreaterThanOrEqual(MIN_SCALE)
  expect(Math.abs((await ringScale()) - fitOpen * 0.94)).toBeLessThan(0.01)
  expect(await hint(page).evaluate(el => Math.round(el.getBoundingClientRect().height))).toBe(0)
  const actions = await box(dock(page))
  const pill = await box(composer(page))
  expect(actions.y + actions.height).toBeLessThanOrEqual(pill.y + 0.5)
  const sizes = await middle(page).evaluate(el => ({ scroll: el.scrollHeight, client: el.clientHeight }))
  expect(sizes.scroll).toBeLessThanOrEqual(sizes.client)
})

test('Opening the composer at 1280 x 720 keeps the combined ring scale above its floor', async ({ fx, page }) => {
  await open(page, fx, 'Busy morning', { width: 1280, height: 720 })
  await expect(frontCard(page)).toBeVisible()
  await page.getByRole('textbox', { name: 'Ask Inhouse' }).click()
  await expect(composer(page)).toHaveAttribute('data-composer-flex', 'open')
  await expect.poll(async () => (await box(composer(page))).height).toBeCloseTo(110, 0)
  await atRest(page)
  const ringScale = await page.locator('[data-today-ring]').evaluate(el => parseFloat(getComputedStyle(el).scale))
  expect(ringScale).toBeGreaterThanOrEqual(MIN_SCALE - 0.001)
  expect(Math.abs(ringScale - (await scaleOf(page)) * 0.94)).toBeLessThan(0.01)
  const actions = await box(dock(page))
  const pill = await box(composer(page))
  expect(actions.y + actions.height).toBeLessThanOrEqual(pill.y + 0.5)
  const sizes = await middle(page).evaluate(el => ({ scroll: el.scrollHeight, client: el.clientHeight }))
  expect(sizes.scroll, 'the middle scrolls under the dock at the 720 open floor').toBeLessThanOrEqual(sizes.client)
})

const LONG_DRAFT = Array.from({ length: 12 }, (_, i) => `Draft line ${i + 1}: which late orders should ship first?`).join('\n')

for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 800 }]) {
  const label = `${viewport.width} x ${viewport.height}`
  test(`At ${label} a long pasted draft grows the composer and the front card's actions stay in view above it`, async ({ fx, page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await open(page, fx, 'Busy morning', viewport)
    await expect(frontCard(page)).toBeVisible()
    const field = page.getByRole('textbox', { name: 'Ask Inhouse' })
    await field.click()
    await page.evaluate(t => navigator.clipboard.writeText(t), LONG_DRAFT)
    await page.keyboard.press('ControlOrMeta+V')
    await expect(field).toHaveValue(LONG_DRAFT)
    // The box reaches the field's 8-line cap: 110px open plus the field's growth.
    await expect.poll(async () => (await box(composer(page))).height).toBeGreaterThan(240)
    await atRest(page)
    // The ring refits down to its floor, never below it.
    expect((await scaleOf(page)) * 0.94).toBeGreaterThanOrEqual(MIN_SCALE - 0.001)
    await stacked(page, `${label} with a long draft`)
    const pill = await box(composer(page))
    const view = await box(middle(page))
    const actions = await box(dock(page))
    expect(actions.y, `the actions sit above the middle's view at ${label}`).toBeGreaterThanOrEqual(view.y - 0.5)
    expect(actions.y + actions.height, `the actions are cut by the middle at ${label}`).toBeLessThanOrEqual(view.y + view.height + 0.5)
    expect(actions.y + actions.height, `the actions fall under the composer at ${label}`).toBeLessThanOrEqual(pill.y + 0.5)
    const card = await box(frontCard(page))
    expect(card.y + card.height, `the front card falls under the composer at ${label}`).toBeLessThanOrEqual(pill.y + 0.5)
    await expect(dock(page).getByRole('button', { name: 'Ask Inhouse', exact: true })).toBeInViewport({ ratio: 1 })
  })
}

test('Opening the composer keeps the gap between the switch and the front card', async ({ fx, page }) => {
  await open(page, fx, 'Busy morning', { width: 1440, height: 900 })
  await expect(frontCard(page)).toBeVisible()
  await atRest(page)
  const gap = async () => {
    const sw = await box(switchBox(page))
    const card = await box(frontCard(page))
    return card.y - (sw.y + sw.height)
  }
  const rested = await gap()
  await page.getByRole('textbox', { name: 'Ask Inhouse' }).click()
  await expect(composer(page)).toHaveAttribute('data-composer-flex', 'open')
  await atRest(page)
  // The ring scales from its own top as it lifts, so the card's inset under that top shrinks by about a pixel and a half;
  // the lift itself takes nothing from the gap, where lifting only the cards took about 14px.
  const opened = await gap()
  expect(Math.abs(opened - rested)).toBeLessThanOrEqual(2)
})

for (const scenario of ['Busy morning', 'Tool disconnected']) test(`At 1100 x 700 in ${scenario}, Ask Inhouse on a card keeps the switch fully in view below the header`, async ({ fx, page }) => {
  await open(page, fx, scenario, { width: 1100, height: 700 })
  await expect(frontCard(page)).toBeVisible()
  await dock(page).getByRole('button', { name: 'Ask Inhouse', exact: true }).click()
  await expect(composer(page)).toHaveAttribute('data-composer-flex', 'open')
  await expect(hint(page)).toHaveCSS('height', '0px')
  await atRest(page)
  const geometry = await page.evaluate(() => {
    const r = (sel: string) => { const b = document.querySelector(sel)?.getBoundingClientRect(); return b ? [Math.round(b.top), Math.round(b.bottom), Math.round(b.height)] : null }
    const m = document.querySelector<HTMLElement>('[data-today-middle]')!
    return JSON.stringify({ header: r('[data-today-header]'), middle: r('[data-today-middle]'), scroll: [m.scrollTop, m.scrollHeight, m.clientHeight], switch: r('[data-today-switch]'), ring: r('[data-today-ring]'), stage: r('[data-today-ring] > :first-child'), card: r('[data-today-ring] [data-band-chip]'), toolbar: r('[role=toolbar][aria-label="Card actions"]'), composer: r('[data-composer]'), style: document.querySelector('[data-today-frame]')!.getAttribute('style') })
  })
  const sw = await box(switchBox(page))
  const head = await box(header(page))
  expect(sw.y, geometry).toBeGreaterThanOrEqual(head.y + head.height - 0.5)
  await switchVisible(page, '1100 x 700 with the card attached')
  const actions = await box(dock(page))
  expect(actions.y + actions.height, geometry).toBeLessThanOrEqual((await box(composer(page))).y + 0.5)
})

test('At 1100 x 700 one click on Handled today works from the empty, focused composer', async ({ fx, page }) => {
  await open(page, fx, 'Busy morning', { width: 1100, height: 700 })
  await dock(page).getByRole('button', { name: 'Done', exact: true }).click()
  const handled = page.getByRole('tab', { name: /^Handled today/ })
  await expect(handled).toBeEnabled()
  await page.getByRole('textbox', { name: 'Ask Inhouse' }).click()
  await expect(page.locator('[data-today-frame][data-today-fold]')).toBeVisible()
  await atRest(page)
  await handled.click()
  await expect(handled).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('[data-today-frame]')).not.toHaveAttribute('data-today-fold')
})

for (const viewport of [{ width: 1100, height: 800 }]) {
  const label = `${viewport.width} x ${viewport.height}`
  test(`At ${label} the ring fits with the switch and composer in place`, async ({ fx, page }) => {
    await open(page, fx, 'Busy morning', viewport)
    await expect(frontCard(page)).toBeVisible()
    await atRest(page)
    const scale = await scaleOf(page)
    expect(scale).toBeGreaterThanOrEqual(MIN_SCALE)
    expect(scale).toBeLessThanOrEqual(1)
    expect(scale).toBeLessThan(1)
    await fits(page, label)
    await stacked(page, label)
    await switchVisible(page, label)
    const sw = await box(switchBox(page))
    const card = await box(frontCard(page))
    expect(card.y - (sw.y + sw.height), `the switch touches the front card at ${label}`).toBeGreaterThan(0)
  })

  test(`At ${label} a scene stays inside the middle, clears the dock and keeps the composer at the foot`, async ({ fx, page }) => {
    await open(page, fx, 'Quiet day', viewport)
    await expect(page.locator('[data-scene=clear]')).toBeVisible()
    await expect(page.locator('[data-scene-card=clear]')).toBeVisible()
    await atRest(page)
    await stacked(page, label)
    const card = await box(page.locator('[data-scene-card=clear]'))
    const view = await box(middle(page))
    expect(card.y, `scene starts above the middle at ${label}`).toBeGreaterThanOrEqual(view.y - 0.5)
    // A tall scene scrolls inside its panel below the switch, never the page or the middle's frame.
    const mid = await middle(page).evaluate(el => ({ scroll: el.scrollHeight, client: el.clientHeight }))
    expect(mid.scroll, `middle scrolls outside its panel at ${label}`).toBeLessThanOrEqual(mid.client)
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollTop + document.body.scrollTop)).toBe(0)
  })
}

for (const viewport of [{ width: 1100, height: 800 }, { width: 1280, height: 720 }]) {
  const label = `${viewport.width} x ${viewport.height}`
  test(`At ${label} the handled list keeps its gap, the switch and the composer at the foot`, async ({ fx, page }) => {
    await open(page, fx, 'All handled', viewport)
    await expect(page.locator('[data-scene-card=handled]')).toBeVisible()
    await atRest(page)
    await stacked(page, label)
    await switchVisible(page, label)
    const sw = await box(switchBox(page))
    const slab = await box(page.locator('[data-scene-card=handled]'))
    const gap = slab.y - (sw.y + sw.height)
    expect(gap, `handled list gap at ${label}`).toBeGreaterThanOrEqual(7)
    expect(gap, `handled list gap at ${label}`).toBeLessThanOrEqual(9)
    await expect(page.locator('[data-today-frame] > [data-bottom-dock] [data-composer]')).toBeVisible()
    expect(await frame(page).evaluate(el => el.style.getPropertyValue('--today-scale')), `handled list scaled at ${label}`).toBe('')
  })
}

/** Every one of `cards` is inside the page: right of the sidebar, inside the window and below the header. */
async function insidePage(page: Page, cards: Locator, label: string) {
  const main = await box(page.getByRole('main'))
  const side = await box(page.locator('#sidebar'))
  const top = (await box(middle(page))).y
  const right = Math.min(main.x + main.width, page.viewportSize()!.width)
  const boxes = await cards.evaluateAll(els => els.map(el => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top } }))
  expect(boxes.length, `cards at ${label}`).toBeGreaterThan(1)
  for (const [i, b] of boxes.entries()) {
    expect(b.left, `card ${i + 1} runs under the sidebar at ${label}`).toBeGreaterThanOrEqual(Math.max(main.x, side.x + side.width))
    expect(b.right, `card ${i + 1} runs off the window at ${label}`).toBeLessThanOrEqual(right)
    expect(b.top, `card ${i + 1} runs under the header at ${label}`).toBeGreaterThanOrEqual(top)
  }
}

const sidebarButton = (page: Page) => page.getByRole('button', { name: 'Sidebar', exact: true })

for (const viewport of [{ width: 1024, height: 900 }, { width: 1100, height: 900 }, { width: 1200, height: 900 }]) {
  const label = `${viewport.width} x ${viewport.height}`
  test(`At ${label} every card stays inside the page with the sidebar open and collapsed, and the front card keeps its size`, async ({ fx, page }) => {
    await open(page, fx, 'Busy morning', viewport)
    await expect(ringCards(page)).toHaveCount(6)
    await insidePage(page, ringCards(page), `${label}, sidebar open`)
    // Only the window's height scales a card (and its type with it), never its width.
    await expect.poll(async () => Math.abs((await box(frontCard(page))).width - 400 * (await scaleOf(page)))).toBeLessThan(0.5)
    // Another card in front: the ring turned as far as it was spread.
    await page.getByRole('button', { name: 'Turn on' }).click()
    await atRest(page)
    await insidePage(page, ringCards(page), `${label}, turned`)
    await expect.poll(async () => Math.abs((await box(frontCard(page))).width - 400 * (await scaleOf(page)))).toBeLessThan(0.5)

    await sidebarButton(page).click()
    await expect(sidebarButton(page)).toHaveAttribute('aria-expanded', 'false')
    await expect.poll(async () => (await box(page.getByRole('main'))).width).toBeGreaterThan(viewport.width - 80)
    await atRest(page)
    await insidePage(page, ringCards(page), `${label}, sidebar collapsed`)
  })

  test(`At ${label} the dimmed cards beside a running check stay inside the page`, async ({ fx, page }) => {
    await open(page, fx, 'Checking now', viewport)
    await expect(page.locator('[data-scene-card=checking]')).toBeVisible()
    await insidePage(page, page.locator('.scene-ghost-left, .scene-ghost-right'), label)
  })
}

test('The header sits 44px from the page\'s edges on a wide screen with the sidebar open and collapsed', async ({ fx, page }) => {
  await open(page, fx, 'Busy morning', { width: 1920, height: 1080 })
  await expect(frontCard(page)).toBeVisible()
  const insets = async () => {
    const main = await box(page.getByRole('main'))
    const date = await box(page.locator('[data-today-date]'))
    const side = await box(page.locator('[data-today-side]'))
    return { left: date.x - main.x, right: main.x + main.width - (side.x + side.width), mainWidth: main.width, mainX: main.x }
  }
  const check = async () => {
    const i = await insets()
    expect(Math.abs(i.left - 44), 'date inset from main').toBeLessThanOrEqual(1)
    expect(Math.abs(i.right - 44), 'side inset from main').toBeLessThanOrEqual(1)
    const card = await box(frontCard(page))
    expect(Math.abs(card.x + card.width / 2 - (i.mainX + i.mainWidth / 2)), 'front card centre').toBeLessThanOrEqual(1)
  }
  await check()
  await page.getByRole('button', { name: 'Sidebar', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Sidebar', exact: true })).toHaveAttribute('aria-expanded', 'false')
  await expect.poll(async () => (await insets()).mainWidth).toBeGreaterThan(1800)
  await atRest(page)
  await check()
})

test('With the agent paused, the Paused pill clears the header\'s money, ring and band dots at every size', async ({ fx, page }) => {
  await open(page, fx, 'Busy morning', { width: 1440, height: 900 })
  // Pause where an Admin does it (Settings > General); the top bar shows the Paused pill from then on.
  await page.goto('/?demo#/settings/team-general')
  await page.locator('main').getByRole('button', { name: 'Pause Inhouse', exact: true }).click()
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Today', exact: true }).click()
  await expect(page.locator('[data-today-frame]')).toBeVisible()
  await atRest(page)
  const pill = page.getByRole('banner').locator('[role=status][aria-label="Inhouse agent is paused"]')
  await expect(pill).toBeVisible()
  const overlaps = async () => {
    const a = await box(pill)
    const b = await box(page.locator('[data-today-side]'))
    return !(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y)
  }
  for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 800 }, { width: 1920, height: 1080 }]) {
    await page.setViewportSize(viewport)
    await page.waitForFunction(([w, h]) => window.innerWidth === w && window.innerHeight === h, [viewport.width, viewport.height])
    await atRest(page)
    expect(await overlaps(), `Paused pill overlaps the Today side at ${viewport.width} x ${viewport.height}`).toBe(false)
  }
})

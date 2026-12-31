// Pictures the agent makes, on the demo's answers (src/agent/mock-images.ts): the window light while they're made, each arriving in
// its own order, one that failed and Retry, the grid's columns, ten pictures folded, the viewer by keyboard, Edit into the
// composer, less motion, and the Admin's switch.
import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { expect, fxFor, test } from './support/fx.js'

const log = (page: Page) => page.getByRole('log', { name: 'Conversation' })
const grid = (page: Page) => log(page).getByRole('list', { name: 'Images' })
const tiles = (page: Page) => grid(page).last().locator('> li')
const FOUR = 'Make four Riviera prints'
const TEN = 'Make ten Riviera prints'
const DONE = { four: 'Here are three of the four Riviera prints.', ten: 'Here are ten Riviera prints' }

async function ask(page: Page, question: string) {
  await fxFor(page, undefined).seed({ demo: { ambient: 'Always' } })
  await page.goto('/?demo#/chats/stuck')
  const field = page.getByRole('textbox', { name: 'Message Inhouse' })
  await expect(field).toBeFocused()
  await field.fill(question)
  await page.locator('[data-composer]').getByRole('button', { name: 'Send' }).click()
}
/** The answer is whole: its words are in and the task is at rest. */
async function answered(page: Page, words: string) {
  await expect(log(page)).toContainText(words, { timeout: 30_000 })
  await expect(log(page)).not.toHaveAttribute('aria-busy', 'true')
}

/** The window light is drawn only where there's a graphics chip. CI has none, so here the browser may draw it on the processor. */
const drawWithoutChip = (page: Page) => page.addInitScript(() => {
  const real = HTMLCanvasElement.prototype.getContext as (this: HTMLCanvasElement, kind: string, how?: object) => RenderingContext | null
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, how?: object) { return real.call(this, kind, { ...how, failIfMajorPerformanceCaveat: false }) } as typeof HTMLCanvasElement.prototype.getContext
})

test('Images: window light covers each place until its picture comes, in any order; one that fails says why, and Retry asks for it again', async ({ page }) => {
  await ask(page, FOUR)
  // The four places are there before any picture is.
  await expect(tiles(page)).toHaveCount(4)
  await expect(tiles(page).first().locator('[data-light]')).toBeVisible()
  await expect(page.locator('[data-thinking]')).toContainText('Working on your images')
  // The second comes first: it stands in its own place while the others wait.
  await expect(tiles(page).nth(1)).toHaveAttribute('data-picture', 'ready')
  await expect(tiles(page).nth(0)).toHaveAttribute('data-picture', 'waiting')
  await answered(page, DONE.four)
  await expect.poll(() => tiles(page).evaluateAll(l => l.map(t => (t as HTMLElement).dataset.picture))).toEqual(['ready', 'ready', 'failed', 'ready'])
  await expect(grid(page).locator('[data-light]')).toHaveCount(0)
  await expect(tiles(page).nth(2)).toContainText('This one took too long')
  // Each picture has its Download on it, and no file card repeats it.
  await expect(log(page).locator('[data-file-card]')).toHaveCount(0)
  const [saved] = await Promise.all([page.waitForEvent('download'), tiles(page).nth(1).getByRole('button', { name: /^Download riviera-prints-/ }).click()])
  expect(saved.suggestedFilename()).toMatch(/^riviera-prints-[0-9a-f]+-2\.webp$/)

  await tiles(page).nth(2).getByRole('button', { name: 'Retry image 3' }).click()
  await expect(log(page).getByText(/^Try the image "riviera-prints-[0-9a-f]+-3" again\.$/)).toBeVisible()
  await answered(page, "Here's that print again.")
  await expect(grid(page)).toHaveCount(2)
  await expect(tiles(page)).toHaveCount(1)
  await expect(tiles(page).first()).toHaveAttribute('data-picture', 'ready')
})

test('Images: ten fold to six, three to a row, and four, two to a row in a narrow window; Show all opens the rest', async ({ page }) => {
  await ask(page, TEN)
  await answered(page, DONE.ten)
  const shown = () => tiles(page).evaluateAll(l => l.map(t => t.getBoundingClientRect()).filter(r => r.width > 0).map(r => Math.round(r.top)))
  const rows = async () => { const tops = await shown(); return [tops.length, new Set(tops).size] }
  await expect.poll(rows).toEqual([6, 2])
  const more = log(page).getByRole('button', { name: 'Show all 10' })
  await expect(more).toHaveAttribute('aria-expanded', 'false')
  await more.click()
  await expect.poll(rows).toEqual([10, 4])
  await log(page).getByRole('button', { name: 'Show less' }).click()
  await page.setViewportSize({ width: 480, height: 900 })
  await expect.poll(rows).toEqual([4, 2])
})

test('Images: the viewer steps through them by the arrow keys, zooms, says the model, and closes on Escape to where it was opened', async ({ page }) => {
  await ask(page, FOUR)
  await answered(page, DONE.four)
  await expect(tiles(page).nth(3)).toHaveAttribute('data-picture', 'ready')
  const open = tiles(page).nth(0).getByRole('button', { name: /^Enlarge / })
  await open.focus()
  // Focus goes picture, Edit, Download, then the next picture.
  await page.keyboard.press('Tab')
  await expect(tiles(page).nth(0).getByRole('button', { name: 'Edit image 1' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(tiles(page).nth(0).getByRole('button', { name: /^Download / })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(tiles(page).nth(1).getByRole('button', { name: /^Enlarge / })).toBeFocused()
  await open.focus()
  await page.keyboard.press('Enter')
  const viewer = page.getByRole('dialog', { name: /^Image: riviera-prints-/ })
  await expect(viewer).toHaveAttribute('aria-label', /-1\.webp$/)
  await expect(viewer).toContainText('1 of 3')
  await expect(viewer.locator('[data-viewer-foot]')).toContainText('1:1 · Muse Image 2.0')
  await page.keyboard.press('ArrowRight')
  await expect(viewer).toHaveAttribute('aria-label', /-2\.webp$/)
  await page.keyboard.press('ArrowRight')
  // Past the one that failed.
  await expect(viewer).toHaveAttribute('aria-label', /-4\.webp$/)
  await expect(viewer.getByRole('button', { name: 'Next' })).toBeDisabled()
  await expect(viewer.getByRole('button', { name: 'Zoom out' })).toBeDisabled()
  // The counter and every button have an opaque ground of their own, 36px tall, so they read on any picture under them.
  for (const part of [viewer.getByText('3 of 3', { exact: true }), ...['Zoom in', 'Zoom out', /^Download /, 'Close', 'Previous', 'Next'].map(name => viewer.getByRole('button', { name }))]) {
    await expect.poll(async () => (await part.boundingBox())!.height).toBe(36)
    expect(await part.evaluate(el => getComputedStyle(el).backgroundColor)).toMatch(/^rgb\(/)
  }
  // A disabled button lies flat; an enabled one is lifted.
  const shadow = (name: string) => viewer.getByRole('button', { name }).evaluate(el => getComputedStyle(el).boxShadow)
  expect(await shadow('Zoom out')).toBe('none')
  expect(await shadow('Zoom in')).not.toBe('none')
  await viewer.getByRole('button', { name: 'Zoom in' }).click()
  await expect(viewer.getByRole('button', { name: 'Zoom out' })).toBeEnabled()
  const { violations } = await new AxeBuilder({ page }).include('[data-media-viewer]').include('[data-viewer-foot]').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
  expect(violations).toEqual([])
  await page.keyboard.press('Escape')
  await expect(viewer).toHaveCount(0)
  await expect(open).toBeFocused()
})

test('Images: Edit puts the picture in the composer, ready for what to change, from its tile and from the viewer', async ({ page }) => {
  await ask(page, FOUR)
  await answered(page, DONE.four)
  const composer = page.locator('[data-composer]')
  await tiles(page).nth(1).hover()
  await tiles(page).nth(1).getByRole('button', { name: 'Edit image 2' }).click()
  await expect(composer).toContainText(/riviera-prints-[0-9a-f]+-2\.webp/)
  await expect(page.getByRole('textbox', { name: 'Message Inhouse' })).toBeFocused()
  await tiles(page).nth(3).getByRole('button', { name: /^Enlarge / }).click()
  await page.getByRole('dialog', { name: /^Image: / }).getByRole('button', { name: 'Use as reference' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(composer).toContainText(/riviera-prints-[0-9a-f]+-4\.webp/)
  await expect(page.getByRole('textbox', { name: 'Message Inhouse' })).toBeFocused()
})

test('Images: the window light moves while a picture is made, and opens onto it', async ({ page }) => {
  await drawWithoutChip(page)
  await ask(page, FOUR)
  const light = tiles(page).first().locator('canvas[data-drawn]')
  await expect(light).toBeVisible()
  const look = () => light.evaluate(c => (c as HTMLCanvasElement).toDataURL())
  const before = await look()
  await expect.poll(look).not.toBe(before)
  await grid(page).screenshot({ path: test.info().outputPath('window-light-waiting.png') })
  // The light itself comes to show the picture, before the canvas goes: the two alike, point by point on a coarse grid.
  await page.waitForFunction(() => {
    const tile = document.querySelector('ol[aria-label="Images"] [data-arriving]')
    const canvas = tile?.querySelector<HTMLCanvasElement>('canvas[data-drawn]'), picture = tile?.querySelector('img')
    if (!canvas || !picture) return false
    const coarse = (from: CanvasImageSource) => {
      const to = Object.assign(document.createElement('canvas'), { width: 16, height: 16 }).getContext('2d')!
      to.drawImage(from, 0, 0, 16, 16)
      return to.getImageData(0, 0, 16, 16).data
    }
    const a = coarse(canvas), b = coarse(picture)
    return a.reduce((sum, v, i) => sum + Math.abs(v - b[i]!), 0) / a.length < 10
  })
  await expect(tiles(page).nth(1)).toHaveAttribute('data-picture', 'ready')
  await answered(page, DONE.four)
  await expect(grid(page).locator('[data-light]')).toHaveCount(0)
})

test('Images: with less motion asked for, the window light rests; the grid passes the accessibility rules while it waits and when it is done', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await drawWithoutChip(page)
  await ask(page, FOUR)
  await expect(tiles(page).first().locator('[data-light]')).toBeVisible()
  expect(await tiles(page).first().evaluate(t => t.getAnimations({ subtree: true }).length)).toBe(0)
  await expect(grid(page).locator('canvas[data-drawn]')).toHaveCount(0)
  const check = async () => {
    const { violations } = await new AxeBuilder({ page }).include('.pictures').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
    expect(violations).toEqual([])
  }
  await check()
  await answered(page, DONE.four)
  await expect(grid(page).locator('[data-light]')).toHaveCount(0)
  await check()
})

test("Images: an Admin's switch in Settings is on to begin with, and stays off once turned off", async ({ page }) => {
  await fxFor(page, undefined).seed({})
  await page.goto('/?demo#/settings/team-modes')
  const on = page.getByRole('switch', { name: 'Make images', exact: true })
  await expect(on).toBeChecked()
  await on.click()
  await expect(on).not.toBeChecked()
  await page.reload()
  await expect(on).not.toBeChecked()
})

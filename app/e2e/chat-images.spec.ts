// Pictures the agent makes, on the demo's answers (src/agent/mock-images.ts): the window light while they're made, each arriving in
// its own order, one that failed and Retry, the grid's columns, ten pictures folded, the viewer by keyboard, Edit into the
// composer, pictures deleted from the Library, the results the agent chose and its drafts, less motion, the Admin's switch, and the status line when the pictures go in a file the answer makes after them.
import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { advanceUntil } from './support/checks.js'
import { expect, fxFor, test } from './support/fx.js'

const log = (page: Page) => page.getByRole('log', { name: 'Conversation' })
const grid = (page: Page) => log(page).getByRole('list', { name: 'Images' })
const tiles = (page: Page) => grid(page).last().locator('> li')
const FOUR = 'Make four Riviera prints'
const TEN = 'Make ten Riviera prints'
const BEST = 'Make Riviera prints and pick the best eight'
const DONE = { four: 'Here are three of the four Riviera prints.', ten: 'Here are ten Riviera prints', best: 'Here are the eight best Riviera prints' }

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

test('Images: window light covers each place until its picture comes, in any order; one that fails says why, and Retry asks for it again', async ({ page }) => {
  await ask(page, FOUR)
  // The four places are there before any picture is.
  await expect(tiles(page)).toHaveCount(4)
  await expect(tiles(page).first().locator('[data-light]')).toBeVisible()
  await expect(page.locator('[data-thinking]')).toContainText('Working on your images')
  // The second comes first: it stands in its own place while the others wait. The light takes 3 s to open onto it.
  await expect(tiles(page).nth(1)).toHaveAttribute('data-picture', 'ready', { timeout: 15_000 })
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

test('Images: pictures made for a page take no place in the chat, and the page is what the answer shows', async ({ page }) => {
  await page.clock.install()
  try {
    await fxFor(page, undefined).seed({ demo: { ambient: 'Always' } })
    await page.goto('/?demo#/chats/stuck')
    const field = page.getByRole('textbox', { name: 'Message Inhouse' })
    await expect(field).toBeFocused()
    // From here the page clock moves only when the test moves it: the answer holds at each moment looked at.
    await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 1000)
    await field.fill('Make two Riviera prints and put them on a page')
    await page.locator('[data-composer]').getByRole('button', { name: 'Send' }).click()
    const line = page.locator('[data-thinking]')
    const quiet = async () => {
      await expect(tiles(page)).toHaveCount(0)
      await expect(log(page).locator('[data-light]')).toHaveCount(0)
      await expect(line.locator('[data-count]')).toHaveCount(0)
    }
    // While the pictures are made the line says what they are for, as a plain step: no places, no light, no count.
    await advanceUntil(page, async () => (await line.allInnerTexts()).join().includes('Making images for your file'), 100, "the pictures' step shows")
    await expect(line).toHaveAttribute('data-status', 'step')
    await quiet()
    // A picture comes every 1.2 s of the page's clock: by now one is in and the other still to come, and nothing shows of either.
    await page.clock.runFor(1500)
    await expect(line).toContainText('Making images for your file')
    await quiet()
    // Both are in and the answer isn't over: its page is still being written, and no step of it is stored yet.
    await advanceUntil(page, async () => (await line.getAttribute('data-status')) === 'thinking', 100, 'both pictures are in')
    await expect(line).toContainText('Thinking')
    await quiet()
    await expect(log(page).locator('[data-file-card]')).toHaveCount(0)
    // The page's own step names the line next.
    await advanceUntil(page, async () => (await line.getAttribute('data-status')) === 'step', 100, "the page's step shows")
    await expect(line).toContainText('Making a file for you')
    await quiet()
    // The page is the result: its card, and none of the pictures in it.
    await advanceUntil(page, async () => (await line.count()) === 0 && (await log(page).getAttribute('aria-busy')) === null, 100, 'the answer ends')
    await expect(log(page)).toContainText("at the top of this week's numbers page")
    await expect(log(page).locator('[data-file-card]')).toHaveCount(1)
    await quiet()
    // They're its drafts, in a closed row under the card.
    await expect(log(page).locator('[data-drafts]')).toContainText('Show 2 drafts')
  } finally {
    // Running again before the fixtures tear down (the CSP guard waits for an animation frame).
    await page.clock.resume()
  }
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

test('Images: pictures deleted from the Library leave their answer at once, and a line under the rest says how many; deleting the rest leaves the line alone', async ({ page }) => {
  await ask(page, TEN)
  await answered(page, DONE.ten)
  await expect(tiles(page)).toHaveCount(10)
  const line = log(page).locator('[data-files-deleted]')
  await expect(line).toHaveCount(0)
  const say = async (words: string) => {
    await page.getByRole('textbox', { name: 'Message Inhouse' }).fill(words)
    await page.locator('[data-composer]').getByRole('button', { name: 'Send' }).click()
  }
  const card = log(page).locator('[data-library-delete]')
  await say('Delete three of the prints from the Library')
  await expect(card.getByRole('list', { name: 'Files to delete' }).getByRole('listitem')).toHaveCount(3)
  // Asking deletes nothing.
  await expect(tiles(page)).toHaveCount(10)
  await card.getByRole('button', { name: 'Delete 3 files' }).click()
  await expect(tiles(page)).toHaveCount(7)
  await expect(line).toHaveText('3 images deleted')
  await expect(log(page).getByRole('button', { name: 'Show all 7' })).toBeVisible()
  await answered(page, 'Done. I deleted 3 files from the Library.')
  // Nothing takes their place: no file card, no failed picture.
  await expect(log(page).locator('[data-file-card]')).toHaveCount(0)
  await expect(log(page).locator('[data-picture="failed"]')).toHaveCount(0)

  await say('Delete the other prints from the Library')
  await card.getByRole('button', { name: 'Delete 7 files' }).click()
  await expect(line).toHaveText('10 images deleted')
  await expect(grid(page)).toHaveCount(0)
  await expect(log(page).locator('[data-file-card]')).toHaveCount(0)
})

interface Frame { line: string; tiles: string[]; drafts: boolean; blank: string[]; asked: number; grid: number }
type Sampled = Window & { __frames: Frame[]; __stop: boolean }
/** From now on, each frame of the newest answer's pictures, one with no grid at all too (no tiles): what the line says, which stand where, any shown with nothing drawn, and where the question and the grid are. */
const sample = (page: Page) => page.evaluate(() => {
  const w = window as unknown as Sampled
  w.__frames = []
  w.__stop = false
  const nameOf = (li: Element) => li.querySelector('img[data-output-image]')?.getAttribute('alt')?.match(/7c1e4(\d-\d+)/)?.[1] ?? ''
  const tick = () => {
    const list = document.querySelector('ol[aria-label="Images"]')
    const tiles = [...(list?.querySelectorAll<HTMLElement>(':scope > li') ?? [])]
    const seen = tiles.filter(t => t.getClientRects().length > 0 && t.dataset.picture === 'ready')
    w.__frames.push({
      line: document.querySelector('[data-thinking]')?.textContent ?? '', tiles: tiles.map(nameOf), drafts: document.querySelector('[data-drafts]') !== null,
      blank: seen.filter(t => { const i = t.querySelector('img'); return i === null || !i.complete || i.naturalWidth === 0 }).map(nameOf),
      asked: Math.round(document.querySelector('[role="log"] [data-chat-msg]:not([data-answer])')!.getBoundingClientRect().top), grid: Math.round(list?.getBoundingClientRect().top ?? 0),
    })
    if (!w.__stop) requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
})

test('Images: when the agent chooses its results the grid changes once, with no result blank and nothing above it moving; the drafts wait behind one row, and coming back shows the same', async ({ page }) => {
  // In real time, as a person sees it: the fourteen pictures take 17 s.
  test.setTimeout(120_000)
  const row = log(page).locator('[data-drafts] > button')
  const made = [...[1, 2, 3, 4, 5].map(n => `4-${n}`), ...[1, 2, 3, 4, 5].map(n => `5-${n}`), ...[1, 2, 3, 4].map(n => `6-${n}`)]
  const results = ['4-1', '5-2', '6-2', '5-5', '4-4', '6-3', '5-1', '5-4']
  await ask(page, BEST)
  await expect(tiles(page)).toHaveCount(5)
  await sample(page)
  // Someone is on the fourth picture by keyboard; the agent makes it the fifth.
  await log(page).getByRole('button', { name: 'Edit image 4', exact: true }).focus()
  await expect(row).toContainText('Show 5 drafts', { timeout: 60_000 })
  await expect(log(page).getByRole('button', { name: 'Edit image 5', exact: true })).toBeFocused()
  await answered(page, DONE.best)
  const frames = await page.evaluate(() => { const w = window as unknown as Sampled; w.__stop = true; return w.__frames })
  const settled = frames.findIndex(f => f.drafts)
  expect(settled).toBeGreaterThan(0)
  // The count is of the call at work, never of the fourteen; then the agent chooses.
  const counts = new Set(frames.flatMap(f => f.line.match(/\d+ of \d+ ready/) ?? []))
  expect([...counts].filter(c => !/ of [45] ready$/.test(c))).toEqual([])
  expect([...counts]).toContain('1 of 4 ready')
  expect(frames.slice(0, settled).some(f => f.line.includes('Choosing your images'))).toBe(true)
  // The grid is there in every frame, and loses no place before the change.
  const places = frames.map(f => f.tiles.length)
  expect(places.filter(n => n === 0), 'frames with no grid').toEqual([])
  expect(places.slice(0, settled).filter((n, i) => i > 0 && n < places[i - 1]!), 'frames that lost a place').toEqual([])
  // Before: each picture in the place it was made in. After: the results, in every frame to the end.
  expect(frames.slice(0, settled).filter(f => f.tiles.some((t, i) => t !== '' && t !== made[i])), 'frames out of the old order').toEqual([])
  expect(frames.slice(settled).filter(f => !f.drafts || f.tiles.join() !== results.join()), 'frames out of the new order').toEqual([])
  expect(frames.slice(settled).filter(f => f.blank.length > 0), 'frames with a result not drawn').toEqual([])
  expect([frames[settled]!.asked, frames[settled]!.grid]).toEqual([frames[settled - 1]!.asked, frames[settled - 1]!.grid])

  const look = async () => {
    const images = await tiles(page).evaluateAll(l => l.map(t => t.querySelector('img')!.alt))
    await row.click()
    await expect(row).toHaveAttribute('aria-expanded', 'true')
    return [images, await log(page).getByRole('list', { name: 'Drafts' }).locator('> li').evaluateAll(l => l.map(t => t.querySelector('img')?.alt ?? (t as HTMLElement).dataset.picture))]
  }
  const before = await look()
  expect(before[1]).toHaveLength(6)
  await expect(log(page).getByRole('button', { name: 'Edit draft 1' })).toBeVisible()
  await expect(log(page).getByRole('button', { name: 'Retry draft 4' })).toBeVisible()
  const { violations } = await new AxeBuilder({ page }).include('[data-drafts]').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
  expect(violations).toEqual([])
  // The demo keeps its pictures in the page, so this is the task opened again and not the page loaded again.
  await page.goto('/?demo#/library')
  await expect(log(page)).toHaveCount(0)
  await page.goBack()
  await expect(row).toContainText('Show 5 drafts')
  await expect(log(page).locator('[data-picture].animate-step-in, [data-drafts].animate-step-in')).toHaveCount(0)
  expect(await look()).toEqual(before)
})

test('Images: the window light moves while a picture is made, and opens onto it', async ({ page }) => {
  await ask(page, FOUR)
  const moves = async () => {
    const light = tiles(page).first().locator('canvas[data-drawn]')
    await expect(light).toBeVisible()
    const look = () => light.evaluate(c => (c as HTMLCanvasElement).toDataURL())
    const before = await look()
    await expect.poll(look).not.toBe(before)
  }
  // The light itself comes to show the picture, point by point, before the canvas goes. Watched in the page from the start,
  // as a slow browser can miss all of it between two steps of a test. Compared at the light's own size: shrunk further, a
  // picture that's still covered comes out of the browser's scaling unlike the same one drawn from a canvas.
  const opens = page.waitForFunction(() => {
    const pixels = (from: CanvasImageSource, { width, height }: HTMLCanvasElement) => {
      const to = Object.assign(document.createElement('canvas'), { width, height }).getContext('2d')!
      to.drawImage(from, 0, 0, width, height)
      return to.getImageData(0, 0, width, height).data
    }
    return [...document.querySelectorAll('ol[aria-label="Images"] [data-arriving]')].some(tile => {
      const canvas = tile.querySelector<HTMLCanvasElement>('canvas[data-drawn]'), picture = tile.querySelector('img')
      if (!canvas || !picture) return false
      const a = pixels(canvas, canvas), b = pixels(picture, canvas)
      return a.reduce((sum, v, i) => sum + Math.abs(v - b[i]!), 0) / a.length < 5
    })
  })
  await Promise.all([moves(), opens])
  await expect(tiles(page).nth(1)).toHaveAttribute('data-picture', 'ready')
  await answered(page, DONE.four)
  await expect(grid(page).locator('[data-light]')).toHaveCount(0)
})

test('Images: with less motion asked for, the window light rests; the grid passes the accessibility rules while it waits and when it is done', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await ask(page, FOUR)
  await expect(tiles(page).first().locator('[data-light]')).toBeVisible()
  expect(await tiles(page).first().evaluate(t => t.getAnimations({ subtree: true }).length)).toBe(0)
  const check = async () => {
    const { violations } = await new AxeBuilder({ page }).include('.pictures').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
    expect(violations).toEqual([])
  }
  await check()
  // After the rules are checked, so a first frame would have had time to be drawn.
  await expect(grid(page).locator('canvas[data-drawn]')).toHaveCount(0)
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

test('Images: in a narrow chat the Edit button keeps its pencil and drops the word', async ({ page }, testInfo) => {
  await ask(page, FOUR)
  await answered(page, DONE.four)
  const steps = log(page).locator('[data-steps]').last()
  await steps.locator('button').first().click()
  await expect(steps).toContainText('Worked on your images')
  await expect(steps).not.toContainText('/')
  await steps.screenshot({ path: testInfo.outputPath('steps.png'), animations: 'disabled' })
  const edit = page.getByRole('button', { name: 'Edit image 1' })
  await tiles(page).first().hover()
  // An unseen word still counts as visible to Playwright, so its opacity is read too.
  await expect(edit.getByText('Edit', { exact: true })).toBeVisible()
  await expect(edit.getByText('Edit', { exact: true })).toHaveCSS('opacity', '1')
  // Narrowed once asked: at phone widths the composer isn't focused for `ask`.
  await page.setViewportSize({ width: 360, height: 900 })
  await tiles(page).first().hover()
  await expect(edit.getByText('Edit', { exact: true })).toBeHidden()
  await expect(edit.locator('.ms')).toBeVisible()
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme })
    await tiles(page).first().screenshot({ path: testInfo.outputPath(`edit-${theme}.png`), animations: 'disabled' })
  }
})

// Ship spec for media and links from connected tools, on the demo's invented Brightframe: the picture and videos a tool
// makes show under the answer and play in place, one viewer pages through them, the tool's own link opens its page, a
// job that isn't done comes back to the chat by itself, and the toasts sit bottom right. Recorded at 1440x900.
import { expect, test, type Fx } from '../support/fx.js'
import type { Page } from '@playwright/test'

const log = (page: Page) => page.getByRole('log', { name: 'Conversation' })

async function ask(page: Page, fx: Fx, question: string) {
  await fx.seed({ demo: { ambient: 'Always' } })
  await page.goto('/?demo#/chats/stuck')
  const field = page.getByRole('textbox', { name: 'Message Inhouse' })
  await expect(field).toBeFocused()
  await field.fill(question)
  await page.locator('[data-composer]').getByRole('button', { name: 'Send' }).click()
}

test('S1: A tool\'s picture and videos show under the answer, the clip plays in place, and the tool\'s own link names its site', async ({ fx, page }) => {
  await ask(page, fx, 'Make product shots of the Trail Shell Jacket')
  await expect(log(page)).toContainText('I had Brightframe make a product shot of the Trail Shell Jacket', { timeout: 20_000 })
  const link = log(page).locator('[data-tool-link]')
  await expect(link).toContainText('Trail Shell Jacket launch')
  await expect(log(page).locator('[data-tool-link-host="app.brightframe.example"]')).toBeVisible()
  await expect(link).toHaveAttribute('target', '_blank')
  await log(page).locator('[data-output-image]').scrollIntoViewIfNeeded()
  await expect(log(page).locator('[data-output-image]')).toBeVisible()
  // The player mounts once its card is near the screen.
  await log(page).locator('[data-output-figure]').filter({ hasText: 'brightframe-c05b82409c.webm' }).scrollIntoViewIfNeeded()
  const clip = log(page).locator('[data-output-video][aria-label="brightframe-c05b82409c.webm"]')
  await expect(clip).toBeVisible()
  await clip.evaluate(async (v: HTMLVideoElement) => { v.muted = true; await v.play() })
  await expect.poll(() => clip.evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 10_000 }).toBeGreaterThan(1)
})

test('S2: Enlarge opens one viewer: the clip plays large, Previous pages to the picture, the picture zooms, Escape closes', async ({ fx, page }) => {
  await ask(page, fx, 'Make product shots of the Trail Shell Jacket')
  await expect(log(page)).toContainText('I had Brightframe make a product shot of the Trail Shell Jacket', { timeout: 20_000 })
  await log(page).locator('[data-output-figure]').filter({ hasText: 'brightframe-c05b82409c.webm' }).scrollIntoViewIfNeeded()
  const enlarge = log(page).getByRole('button', { name: 'Enlarge brightframe-c05b82409c.webm' })
  await enlarge.click()
  const viewer = page.getByRole('dialog', { name: /^(Image|Video): brightframe-/ })
  await expect(viewer).toHaveAttribute('aria-label', 'Video: brightframe-c05b82409c.webm')
  await expect(viewer.locator('video').filter({ has: page.locator('source[type="video/webm"]') })).toBeVisible()
  // Previous pages back to the picture, past the MP4 where this browser plays one.
  const previous = viewer.getByRole('button', { name: 'Previous' })
  await previous.click()
  if ((await viewer.getAttribute('aria-label')) === 'Video: brightframe-455835fc45.mp4') await previous.click()
  await expect(viewer).toHaveAttribute('aria-label', 'Image: brightframe-81f17b6dcb.png')
  await expect(viewer.getByRole('img', { name: 'brightframe-81f17b6dcb.png' })).toBeVisible()
  const zoomIn = viewer.getByRole('button', { name: 'Zoom in' })
  await zoomIn.click()
  await zoomIn.click()
  await expect(viewer.getByRole('button', { name: 'Zoom out' })).toBeEnabled()
  await page.keyboard.press('Escape')
  await expect(viewer).toHaveCount(0)
  await expect(enlarge).toBeFocused()
})

test('S3: A job that isn\'t done comes back by itself: about 2 minutes later the clip arrives as a normal answer', async ({ fx, page }) => {
  await page.clock.install()
  await fx.seed({ scenario: 'Normal', demo: { ambient: 'Always' } })
  await page.goto('/?demo#/chats/stuck')
  const field = page.getByRole('textbox', { name: 'Message Inhouse' })
  await expect(field).toBeFocused()
  await field.fill('Make a launch video of the Trail Shell Jacket')
  await page.keyboard.press('Enter')
  await expect(log(page)).toContainText("It isn't done yet, so I'll look again in about 2 minutes.", { timeout: 20_000 })
  await expect(log(page)).not.toHaveAttribute('aria-busy', 'true')
  // The wait, skipped: the page's clock jumps the 2 minutes.
  await page.clock.fastForward(2 * 60_000)
  await expect(log(page)).toContainText('The launch video is ready', { timeout: 20_000 })
  await log(page).locator('[data-output-figure]').filter({ hasText: 'brightframe-c05b82409c.webm' }).scrollIntoViewIfNeeded()
  await expect(log(page).locator('[data-output-video][aria-label="brightframe-c05b82409c.webm"]')).toBeVisible()
  await expect(log(page).getByText('check-back', { exact: false })).toHaveCount(0)
})

test('S4: Toasts sit bottom right: an approval\'s sent notice, then a deleted routine with its own Undo', async ({ fx, page }) => {
  await fx.seed({})
  await page.goto('/?demo#/approvals')
  const toasts = page.locator('[data-toast-stack] [data-toast]')
  const draft = page.locator('main [data-slot=card]').filter({ has: page.locator('[data-about]', { hasText: 'Amazon paid out $1,240 less than expected' }) })
  await draft.getByRole('button', { name: /^Approve/ }).click()
  await expect(toasts.filter({ hasText: 'Posted to #ops-alerts for Dana' })).toBeVisible()
  await expect(toasts.getByRole('button', { name: 'Undo', exact: true })).toHaveCount(0)
  await page.goto('/?demo#/routines')
  await expect(page.getByRole('heading', { level: 1, name: 'Routines' })).toBeVisible()
  const routine = 'Monday reorder list'
  await page.getByRole('button', { name: `Actions for ${routine}` }).click()
  await page.getByRole('menu', { name: 'Routine actions' }).getByRole('menuitem', { name: 'Delete' }).click()
  await page.getByRole('dialog', { name: 'Delete routine' }).getByRole('button', { name: 'Delete', exact: true }).click()
  const undo = toasts.filter({ hasText: `Deleted ${routine}` }).getByRole('button', { name: 'Undo', exact: true })
  await expect(undo).toBeVisible()
  await undo.click()
  await expect(page.getByRole('button', { name: routine, exact: true })).toBeVisible()
})

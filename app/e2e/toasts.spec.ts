// The toast stack: on a computer it sits in the bottom-right corner, newest at the bottom, each toast at most 360px
// wide. Each toast keeps its own Undo and its own countdown (brief 3 s, Undo 6 s), an approval goes out at once
// and its toast has no Undo, a notice never takes another toast's Undo, hover and focus pause the countdowns, the close button dismisses, and on a
// phone the stack sits above the chat's composer. Screenshots of each state are attached to the report.
// Time runs on Playwright's clock (`runFor`, and a held clock while a stack is built), so no check races a countdown.
import { expect, test, type Fx } from './support/fx.js'
import type { Page } from '@playwright/test'
import { settleAnimations } from './support/settle-animations.js'
import { phoneOn } from './support/frozen-390.js'
import { draftRows, openDraft, ready, requests } from './support/approvals.js'

async function start(page: Page, fx: Fx, hash = '#/approvals') {
  await page.clock.install()
  await fx.seed({})
  await page.goto('/?demo' + hash)
}

const shot = async (page: Page, name: string) => { await settleAnimations(page); await page.screenshot({ path: test.info().outputPath(`${name}.png`) }) }
// Drafts are on Approvals (each names its finding in the list). Undo toasts come from routine deletes: Today's ring
// sets cards aside with an inline Undo, not a toast.
const toasts = (page: Page) => page.locator('[data-toast-stack] [data-toast]')
const toast = (page: Page, text: string | RegExp) => toasts(page).filter({ hasText: text })
// The payout's post to #ops-alerts in Slack (#726: the PO-1187 chase email these used is a finding now, with no draft).
const PAYOUT = 'Amazon paid out $1,240 less than expected'
const STUCK = 'Order #4821 is stuck for 4 days'
const approveOnCard = async (page: Page, title: string) => (await openDraft(page, title)).getByRole('button', { name: /^Approve/ }).click()

/** Holds the clock: no toast counts down until `resume`. Half a second ahead, so the clock can't have passed it first. */
async function hold(page: Page) {
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 500))
}
/** A routine's row menu item, by keyboard: these tests hold the clock to build a stack, and a held stack of four stays
 *  in the bottom-right corner over the last rows' menu buttons, where a click would land on a toast (in use the toasts
 *  leave after their time). */
async function rowMenu(page: Page, name: string, item: string) {
  await page.getByRole('button', { name: `Actions for ${name}` }).press('Enter')
  await page.getByRole('menu', { name: 'Routine actions' }).getByRole('menuitem', { name: item }).press('Enter')
}
/** Deletes a routine from its row menu, through the confirm dialog. */
async function deleteRoutine(page: Page, name: string) {
  await rowMenu(page, name, 'Delete')
  await page.getByRole('dialog', { name: 'Delete routine' }).getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(page.getByRole('button', { name, exact: true })).toHaveCount(0)
}

test('Toasts: two approvals each go out at once with their own sent notice, and neither has Undo', async ({ fx, page }) => {
  await start(page, fx)
  // Everything is read and the cards have settled: held before that, they'd take no answer.
  await expect(requests(page).first()).toHaveAttribute('data-section', 'answer')
  await ready(page)
  // The clock holds, so each notice's 3 s count from when it shows, however slow the run; each send runs on a later
  // tick, so the clock steps a little after each approval.
  await hold(page)
  await approveOnCard(page, PAYOUT)
  const payout = toast(page, 'Posted to #ops-alerts for Dana')
  await expect(payout).toHaveCount(1)
  // Past the moment the cards take no answer after they moved.
  await page.clock.runFor(600)
  await approveOnCard(page, STUCK)
  await page.clock.runFor(100)
  const stuck = toast(page, 'Posted to #ops-alerts about #4821')
  await expect(stuck).toHaveCount(1)
  // Each approval's own toast became its sent notice: two toasts, no Undo in either, and the drafts are gone.
  await expect(toasts(page)).toHaveCount(2)
  await expect(toasts(page).getByRole('button', { name: 'Undo', exact: true })).toHaveCount(0)
  await expect(draftRows(page)).toHaveCount(1)
  // Bottom right: 24px up (Approvals has no bottom dock) and 18px in from the window's edge, newest at the bottom, none
  // wider than 360px.
  await expect(toasts(page).last()).toContainText('Posted to #ops-alerts about #4821')
  const stack = (await page.locator('[data-toast-stack]').boundingBox())!
  const { width, height } = page.viewportSize()!
  expect(Math.round(height - (stack.y + stack.height))).toBe(24)
  expect(Math.round(width - (stack.x + stack.width))).toBe(18)
  for (const t of await toasts(page).all()) await expect.poll(async () => (await t.boundingBox())!.width).toBeLessThanOrEqual(360)
  await shot(page, 'toasts-two-approvals-sent')
  await page.clock.resume()
})

test('Toasts: delete two routines and undo both; a notice never pushes out an Undo', async ({ fx, page }) => {
  await start(page, fx, '#/routines')
  await expect(page.getByRole('heading', { level: 1, name: 'Routines' })).toBeVisible()
  await deleteRoutine(page, 'Monday reorder list')
  await deleteRoutine(page, 'Amazon payout check')
  await expect(toast(page, 'Deleted Monday reorder list').getByRole('button', { name: 'Undo', exact: true })).toBeVisible()
  await expect(toast(page, 'Deleted Amazon payout check').getByRole('button', { name: 'Undo', exact: true })).toBeVisible()
  await shot(page, 'toasts-routines-two-deletes')
  // Each Undo brings back its own routine.
  await toast(page, 'Deleted Monday reorder list').getByRole('button', { name: 'Undo', exact: true }).click()
  await toast(page, 'Deleted Amazon payout check').getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Monday reorder list', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Amazon payout check', exact: true })).toBeVisible()
  await expect(toasts(page).filter({ has: page.getByRole('button', { name: 'Undo', exact: true }) })).toHaveCount(0)

  // Three deletes and two notices (Run now) make five: the oldest notice leaves, all three Undos stay. The clock holds
  // while the stack is built, so no toast times out on a slow run.
  await hold(page)
  await deleteRoutine(page, 'Monday reorder list')
  await deleteRoutine(page, 'Amazon payout check')
  await deleteRoutine(page, 'Weekly numbers report')
  for (let i = 0; i < 2; i++) {
    await rowMenu(page, 'Morning check', 'Run now')
    // The menu animates out: opening it again before it has gone reaches the closing menu's item, which then detaches.
    await expect(page.getByRole('menu', { name: 'Routine actions' })).toHaveCount(0)
  }
  await expect(toasts(page)).toHaveCount(4)
  await toasts(page).first().hover()
  await expect(toasts(page).filter({ has: page.getByRole('button', { name: 'Undo', exact: true }) })).toHaveCount(3)
  await expect(toast(page, 'Morning check is running now')).toHaveCount(1)
  await shot(page, 'toasts-routines-stack-of-four')

  // A fourth delete pushes out the notice, not an Undo. Then a notice over four Undo toasts shows as a fifth.
  await deleteRoutine(page, 'Stuck orders check')
  await expect(toasts(page)).toHaveCount(4)
  await expect(toasts(page).filter({ has: page.getByRole('button', { name: 'Undo', exact: true }) })).toHaveCount(4)
  await expect(page.getByRole('menu', { name: 'Routine actions' })).toHaveCount(0)
  await rowMenu(page, 'Morning check', 'Run now')
  await expect(toasts(page)).toHaveCount(5)
  await expect(toasts(page).filter({ has: page.getByRole('button', { name: 'Undo', exact: true }) })).toHaveCount(4)
  await expect(toasts(page).last()).toContainText('Morning check is running now')
  await shot(page, 'toasts-routines-notice-over-four-undos')

  await toast(page, 'Deleted Weekly numbers report').getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Weekly numbers report', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Monday reorder list', exact: true })).toHaveCount(0)
  await page.clock.resume()
})

test('Toasts: after a keyboard Undo or Dismiss, focus goes to the next toast, then to the page', async ({ fx, page }) => {
  await start(page, fx, '#/routines')
  // The page is drawn before the clock is held: one still loading its code then would never draw (React shows a
  // loaded page after a timer of its own).
  await expect(page.getByRole('heading', { level: 1, name: 'Routines' })).toBeVisible()
  await hold(page)
  for (const name of ['Monday reorder list', 'Amazon payout check']) await deleteRoutine(page, name)
  await expect(toasts(page)).toHaveCount(2)
  // The close button is "Dismiss", described by its toast's text.
  const close = toast(page, 'Deleted Monday reorder list').getByRole('button', { name: 'Dismiss', exact: true })
  await expect(close).toHaveAccessibleDescription(/^Deleted Monday reorder list/)
  // F6 goes to the newest toast, at the bottom; after its Undo, focus moves to the one left.
  await page.keyboard.press('F6')
  await expect(toasts(page).last().getByRole('button', { name: 'Undo', exact: true })).toBeFocused()
  await expect(toasts(page).last()).toContainText('Deleted Amazon payout check')
  await page.keyboard.press('Enter')
  await expect(toasts(page)).toHaveCount(1)
  await expect(toasts(page).first().getByRole('button', { name: 'Undo', exact: true })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(toasts(page).first().getByRole('button', { name: 'Dismiss', exact: true })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(toasts(page)).toHaveCount(0)
  // None left: focus goes back to where F6 came from (here nothing was focused, so the page).
  await expect(page.locator('main')).toBeFocused()
  await page.clock.resume()
})

test('Toasts: hover pauses the countdown, leaving resumes it, and the close button dismisses', async ({ fx, page }) => {
  await start(page, fx, '#/routines')
  await deleteRoutine(page, 'Monday reorder list')
  const deleted = toast(page, 'Deleted Monday reorder list')
  await expect(deleted).toBeVisible()
  await deleted.hover()
  // Past its 6 s while the pointer is on it: still there, with Undo.
  await page.clock.runFor(9000)
  await expect(deleted.getByRole('button', { name: 'Undo', exact: true })).toBeVisible()
  await shot(page, 'toasts-hover-paused')
  await page.mouse.move(5, 5)
  await page.clock.runFor(6500)
  await expect(deleted).toHaveCount(0)

  // Close dismisses at once, and leaves the other toast alone.
  await deleteRoutine(page, 'Amazon payout check')
  await deleteRoutine(page, 'Weekly numbers report')
  await expect(toasts(page)).toHaveCount(2)
  await toast(page, 'Deleted Amazon payout check').getByRole('button', { name: 'Dismiss' }).click()
  await expect(toast(page, 'Deleted Amazon payout check')).toHaveCount(0)
  await expect(toast(page, 'Deleted Weekly numbers report').getByRole('button', { name: 'Undo', exact: true })).toBeVisible()
  await shot(page, 'toasts-dismissed-one')
  // A mouse Dismiss moves no focus into the stack and leaves nothing paused: the other toast still times out.
  expect(await page.evaluate(() => !!document.activeElement?.closest('[data-toast-stack]'))).toBe(false)
  await page.mouse.move(5, 5)
  await page.clock.runFor(6500)
  await expect(toasts(page)).toHaveCount(0)
})

test('Toasts: in a chat the stack sits bottom right, 12px above the composer', async ({ fx, page }) => {
  await start(page, fx, '#/chats/refunds')
  // No `force`: the click waits for the button to stop moving while the thread lays out and scrolls to its end.
  await page.locator('main').getByRole('button', { name: 'More' }).last().click()
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  const deleted = toast(page, 'Message deleted')
  await expect(deleted).toBeVisible()
  // The stack, not the toast: a toast rises 8px into place as it arrives, the stack itself never moves.
  const t = (await page.locator('[data-toast-stack]').boundingBox())!
  const dock = (await page.locator('[data-bottom-dock]').first().boundingBox())!
  // 12px above the dock (--app-toast-dock-gap), right edge 18px in from the window's.
  expect(Math.round(dock.y - (t.y + t.height))).toBe(12)
  expect(Math.round(page.viewportSize()!.width - (t.x + t.width))).toBe(18)
  await shot(page, 'toasts-chat-above-composer')
})

if (phoneOn) test.describe('Toasts on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test('the stack sits above the composer in a chat, and Undo and close are tap-size', async ({ fx, page }) => {
    await start(page, fx, '#/chats/refunds')
    // No `force`: the click waits for the button to stop moving while the thread lays out and scrolls to its end.
    await page.locator('main').getByRole('button', { name: 'More' }).last().click()
    await page.getByRole('menuitem', { name: 'Delete' }).click()
    const deleted = toast(page, 'Message deleted')
    await expect(deleted).toBeVisible()
    const composer = page.locator('[data-composer]')
    const t = await deleted.boundingBox()
    const c = await composer.boundingBox()
    expect(t && c && t.y + t.height <= c.y).toBe(true)
    for (const b of [deleted.getByRole('button', { name: 'Undo', exact: true }), deleted.getByRole('button', { name: 'Dismiss' })]) {
      // TAP widens the target with an ::after of at least 44px each way.
      const min = await b.evaluate(el => { const r = getComputedStyle(el, '::after'); return [parseFloat(r.minWidth), parseFloat(r.minHeight)] })
      expect(Math.min(...min)).toBeGreaterThanOrEqual(44)
    }
    await shot(page, 'toasts-phone-above-composer')
  })
})

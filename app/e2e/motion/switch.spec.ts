// Switching chats, frame by frame (the Smooth UI audit's budgets), on the demo, whose sample chats are in
// memory as a chat read ahead or seen in this tab is. From the click on, every frame is read (e2e/support/frames.ts).
// It would fail if, after a sidebar click to another chat:
//  - the first frame after the click doesn't show the new chat's rows;
//  - any frame after the click shows no rows of the new chat (blank, or still the old chat's) or the thread's skeleton;
//  - a row of the new chat moves more than 2 px once it shows, or the layout shifts after it shows;
//  - the thread never settles (no `chat-settled` mark within 12 s).
// A line its flow misses today is recorded, not checked: `MISSED_TODAY` below (budget.ts says how a fix turns it on).
// Runs in the `motion` project only (MOTION=1: `gh workflow run motion`).
import { errors } from '@playwright/test'
import type { Page } from '@playwright/test'
import { firstFrameAfter, framesWhere, layoutShiftAfter, maxRowShift, sampleFrames, saveFrames, showsNewRows } from '../support/frames.js'
import type { FrameSample } from '../support/frames.js'
import { expect, test } from '../support/fx.js'
import { MARKS_JS, budget, ms, px, report, settleMarks } from './budget.js'
import type { MissedToday } from './budget.js'

/** The switch budgets: null where the flow meets them (all of them today). budget.ts says what a number means. */
export const MISSED_TODAY = {
  rowsFirstFrame: null,
  noBlankFrames: null,
  noSkeletonFrames: null,
  rowsHold: null,
  settles: null,
  noShiftAfterRows: null,
} satisfies MissedToday
/** Most a row may move once it shows, in px. */
const ROW_PX = 2
/** The most layout shift (the browser's score) after the rows show: as the reload budget. */
const MAX_SHIFT = 0.02
/** Frames read after the thread settled (about half a second): a late arrival shows in them. */
const AFTER_SETTLED_FRAMES = 30
const SETTLE_WAIT_MS = 12_000

const row = (page: Page, id: string) => page.getByRole('group', { name: 'Recent tasks' }).locator(`[data-chat-row="${id}"] [data-chat-open]`)
const rows = (page: Page) => page.getByRole('log', { name: 'Conversation' }).locator('[data-chat-msg]')

/** Waits for the newest open's `chat-settled` mark; false when it never came. */
const settledMark = (page: Page) => page.waitForFunction(() => performance.getEntriesByName('ih:chat-settled').length > 0, null, { timeout: SETTLE_WAIT_MS })
  .then(() => true, (e: unknown) => { if (e instanceof errors.TimeoutError) return false; throw e })

/** Opens `to` from the sidebar while the frames are read, and checks the switch's budgets. */
async function measureSwitch(page: Page, to: string, name: string) {
  const sampler = await sampleFrames(page)
  await sampler.more(5)
  await sampler.phase('switch')
  await row(page, to).click()
  const settled = await settledMark(page)
  await sampler.more(AFTER_SETTLED_FRAMES)
  const run = await sampler.stop()

  const click = run.clicks.at(-1)
  expect(click, 'the click reached the page').toBeDefined()
  const i0 = firstFrameAfter(run.frames, click!)
  expect(i0, 'frames after the click').toBeGreaterThan(0)
  // A frame without a row of the new chat is blank, whatever it still shows of the old one.
  const before = run.frames[i0 - 1]
  const shows = (f: FrameSample) => showsNewRows(f, before)
  const after = run.frames.slice(i0)
  const firstRows = after.findIndex(shows)
  const blank = framesWhere(after, f => !shows(f)).length
  const skeleton = framesWhere(after, f => f.threadSkeleton).length
  const shift = firstRows === -1 ? null : maxRowShift(run.frames, i0 + firstRows)
  const layout = firstRows === -1 ? null : layoutShiftAfter(run, run.frames[i0 + firstRows]!.t)
  const m = await page.evaluate(MARKS_JS)
  const measured = {
    frames_after_click: after.length, first_rows_frame: firstRows, blank_frames: blank, skeleton_frames: skeleton,
    row_shift_px: shift ? px(shift.px) : null, row_shift_frame: shift?.frame ?? null, layout_shift: layout === null ? null : Math.round(layout * 1000) / 1000,
    open_to_painted_ms: ms(m['chat-painted'] !== undefined ? m['chat-painted'] - m['chat-open']! : undefined),
    open_to_settled_ms: ms(m['chat-settled'] !== undefined ? m['chat-settled'] - m['chat-open']! : undefined),
  }
  report(name, measured, MISSED_TODAY)
  saveFrames(test.info(), name, run, measured)

  // Lines with no value (no rows ever showed) count as infinitely over.
  budget('rows in the first frame after the click: frames before them', MISSED_TODAY.rowsFirstFrame, firstRows === -1 ? Infinity : firstRows, 0, `first rows frame ${firstRows}`)
  budget('blank frames after the click', MISSED_TODAY.noBlankFrames, blank, 0, `${blank} blank frames`)
  budget('skeleton frames after the click', MISSED_TODAY.noSkeletonFrames, skeleton, 0, `${skeleton} skeleton frames`)
  budget('px any row moves once it shows', MISSED_TODAY.rowsHold, shift?.px ?? Infinity, ROW_PX, shift ? `${px(shift.px)} px (row ${shift.id}, frame ${shift.frame})` : 'no rows showed')
  budget('layout shift after the rows', MISSED_TODAY.noShiftAfterRows, layout ?? Infinity, MAX_SHIFT, layout === null ? 'no rows showed' : layout.toFixed(3))
  budget('opens that never settle', MISSED_TODAY.settles, settled ? 0 : 1, 0, settled ? `${measured.open_to_settled_ms} ms after the open` : `no chat-settled mark within ${SETTLE_WAIT_MS} ms`)
}

test.describe('switch chats', () => {
  test.beforeEach(async ({ page, fx }) => {
    await settleMarks(page)
    await fx.seed({ scenario: 'Normal' })
    await page.goto('/?demo#/chats/refunds')
    await expect(rows(page).first()).toBeVisible()
  })

  test('to a chat read ahead (first view in this tab): rows in the first frame, never blank or a skeleton, no row moves', async ({ page }) => {
    await measureSwitch(page, 'friday', 'switch-first-view')
  })

  test('to a chat seen in this tab: rows in the first frame, never blank or a skeleton, no row moves', async ({ page }) => {
    await row(page, 'friday').click()
    await expect(page).toHaveURL(/#\/chats\/friday$/)
    await expect(settledMark(page), 'friday settles before the switch back').resolves.toBe(true)
    await measureSwitch(page, 'refunds', 'switch-seen')
  })
})

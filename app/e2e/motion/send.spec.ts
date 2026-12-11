// Sending a message, its answer streaming in and the turn ending, frame by frame (the Smooth UI audit's budgets), on
// the demo. From the click on Send, every frame is read (e2e/support/frames.ts), each row's top and height too, so
// growth inside the last row shows. It would fail if:
//  - once the answer's words show, the new question (the row Message Scroller pins) moves more than 2 px before the
//    turn ends (the answer grows under it, never pushes it);
//  - at the turn's end, or after it, a row moves or grows more than 2 px (the answer's card, its steps row and Sources
//    are in place in the frame the turn ends, nothing pops in later), or the page's layout shifts;
//  - after Stop on an answer being written, a row moves or grows more than 2 px once the turn has ended (its steps row
//    is there from that frame, never a moment later), or the layout shifts.
// A line its flow misses today is recorded, not checked: `MISSED_TODAY` below (budget.ts says how a fix turns it on).
// Runs in the `motion` project only (MOTION=1: `gh workflow run motion`).
import type { Page } from '@playwright/test'
import { firstFrameAfter, framesWhere, layoutShiftAfter, maxRowGrowth, maxRowShift, sampleFrames, saveFrames } from '../support/frames.js'
import type { FrameRun } from '../support/frames.js'
import { expect, test } from '../support/fx.js'
import { budget, px, report, settleMarks } from './budget.js'
import type { MissedToday } from './budget.js'

/** The send budgets: null where the flow meets them. budget.ts says what a number means. */
export const MISSED_TODAY = {
  questionHolds: null,
  endRowsHold: null,
  endRowsKeepSize: null,
  endNoShift: null,
  stopRowsHold: null,
  stopRowsKeepSize: null,
  stopNoShift: null,
} satisfies MissedToday
const ROW_PX = 2
/** The most layout shift (the browser's score) after the turn ends: as the reload budget. */
const MAX_SHIFT = 0.02
/** Frames read after the turn ended (about a second): a late steps row, card or Sources shows in them. */
const AFTER_END_FRAMES = 60
const ANSWER_WAIT_MS = 30_000

// Text, a code block and a wide table: taller than the view (motion.spec.ts).
const LONG_Q = "Give me the query for last week's orders by SKU"
// Off-script: steps, then the answer's words as they are written (chat-writing.spec.ts).
const STOP_Q = 'What is the weather like in Lisbon right now, and would light rain change how many people stop at an outdoor pop-up stand near the river?'

const log = (page: Page) => page.getByRole('log', { name: 'Conversation' })
const composer = (page: Page) => page.getByRole('textbox', { name: 'Message Inhouse' })
/** The scenario's own markers, counted in each frame. */
const COUNT = { busy: '[role="log"][aria-busy="true"]', words: '[data-live-words]' }

/** The frames from the first one after the click on Send: where the turn's words first show, and where it ended. */
function turnOf(run: FrameRun) {
  const click = run.clicks[0]
  expect(click, 'the click on Send reached the page').toBeDefined()
  const i0 = firstFrameAfter(run.frames, click!)
  expect(i0, 'frames after the click').toBeGreaterThan(0)
  const busy = framesWhere(run.frames, f => (f.counts?.busy ?? 0) > 0).filter(i => i >= i0)
  expect(busy.length, 'frames while the turn ran').toBeGreaterThan(0)
  const end = run.frames.findIndex((f, i) => i > busy.at(-1)! && (f.counts?.busy ?? 0) === 0)
  expect(end, 'a frame after the turn ended').toBeGreaterThan(0)
  const words = run.frames.findIndex((f, i) => i >= i0 && (f.counts?.words ?? 0) > 0)
  return { i0, end, words }
}

test.describe('send, stream and the turn end', () => {
  test.beforeEach(async ({ page, fx }) => {
    await settleMarks(page)
    await fx.seed({ scenario: 'Normal', demo: { ambient: 'Always' } })
    await page.goto('/?demo#/chats/refunds')
    await expect(log(page).locator('[data-chat-msg]').first()).toBeVisible()
  })

  test('the question holds while the answer streams under it, and nothing moves, grows or shifts once the turn ends', async ({ page }) => {
    const sampler = await sampleFrames(page, { count: COUNT })
    await sampler.more(5)
    await sampler.phase('send')
    await composer(page).fill(LONG_Q)
    await page.locator('[data-composer] [data-composer-send]').click()
    await expect(log(page)).toHaveAttribute('aria-busy', 'true')
    await expect(log(page)).not.toHaveAttribute('aria-busy', 'true', { timeout: ANSWER_WAIT_MS })
    await sampler.phase('ended')
    await sampler.more(AFTER_END_FRAMES)
    const run = await sampler.stop()

    const { end, words } = turnOf(run)
    // The pinned question from the answer's first words to the turn's end (the scroll that pins it is done by then).
    const pinned = words === -1 ? [] : run.frames.slice(words, end).flatMap(f => (f.anchor === null ? [] : [f.anchor]))
    const questionMoved = pinned.length === 0 ? null : Math.max(...pinned) - Math.min(...pinned)
    const shift = maxRowShift(run.frames, end)
    const growth = maxRowGrowth(run.frames, end)
    const layout = layoutShiftAfter(run, run.frames[end]!.t)
    const measured = {
      frames: run.frames.length, words_frame: words, end_frame: end, question_moved_px: questionMoved === null ? null : px(questionMoved),
      end_row_shift_px: px(shift.px), end_row_shift_id: shift.id, end_row_growth_px: px(growth.px), end_row_growth_id: growth.id, end_growth_frame: growth.frame,
      end_layout_shift: Math.round(layout * 1000) / 1000,
    }
    report('send-stream-end', measured, MISSED_TODAY)
    saveFrames(test.info(), 'send-stream-end', run, measured)

    budget('px the question moves while the answer streams', MISSED_TODAY.questionHolds, questionMoved ?? Infinity, ROW_PX, questionMoved === null ? 'no words or no question in view' : `${px(questionMoved)} px`)
    budget('px any row moves once the turn ends', MISSED_TODAY.endRowsHold, shift.px, ROW_PX, `${px(shift.px)} px (row ${shift.id}, frame ${shift.frame})`)
    budget('px any row grows or shrinks once the turn ends', MISSED_TODAY.endRowsKeepSize, growth.px, ROW_PX, `${px(growth.px)} px (row ${growth.id}, frame ${growth.frame})`)
    budget('layout shift once the turn ends', MISSED_TODAY.endNoShift, layout, MAX_SHIFT, layout.toFixed(3))
  })

  test('Stop while the words come: once the turn ends nothing moves, grows or shifts (its steps row is there from that frame)', async ({ page }) => {
    const sampler = await sampleFrames(page, { count: COUNT })
    await sampler.more(5)
    await sampler.phase('send')
    await composer(page).fill(STOP_Q)
    await page.locator('[data-composer] [data-composer-send]').click()
    await expect(log(page).locator('[data-live-words]').first()).toBeVisible({ timeout: ANSWER_WAIT_MS })
    await sampler.phase('stop')
    await page.locator('[data-composer]').getByRole('button', { name: 'Stop', exact: true }).click()
    await expect(page.getByText('You stopped your Inhouse agent. Nothing was changed.')).toBeVisible()
    await expect(log(page)).not.toHaveAttribute('aria-busy', 'true')
    await sampler.phase('stopped')
    await sampler.more(AFTER_END_FRAMES)
    const run = await sampler.stop()

    const { end } = turnOf(run)
    const shift = maxRowShift(run.frames, end)
    const growth = maxRowGrowth(run.frames, end)
    const layout = layoutShiftAfter(run, run.frames[end]!.t)
    const measured = {
      frames: run.frames.length, end_frame: end,
      stop_row_shift_px: px(shift.px), stop_row_shift_id: shift.id, stop_row_growth_px: px(growth.px), stop_row_growth_id: growth.id, stop_growth_frame: growth.frame,
      stop_layout_shift: Math.round(layout * 1000) / 1000,
    }
    report('send-stop', measured, MISSED_TODAY)
    saveFrames(test.info(), 'send-stop', run, measured)

    budget('px any row moves once the stopped turn ends', MISSED_TODAY.stopRowsHold, shift.px, ROW_PX, `${px(shift.px)} px (row ${shift.id}, frame ${shift.frame})`)
    budget('px any row grows or shrinks once the stopped turn ends', MISSED_TODAY.stopRowsKeepSize, growth.px, ROW_PX, `${px(growth.px)} px (row ${growth.id}, frame ${growth.frame})`)
    budget('layout shift once the stopped turn ends', MISSED_TODAY.stopNoShift, layout, MAX_SHIFT, layout.toFixed(3))
  })
})

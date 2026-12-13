// Opening a cold chat (not read ahead, not seen in this tab), frame by frame (the Smooth UI audit's budgets),
// on the test build. The test holds the chat's read (route 24) so the wait is long enough to see, then lets it through.
// From the click on, every frame is read (e2e/support/frames.ts). It would fail if, after the sidebar click:
//  - the first frame after the click doesn't show the thread's skeleton;
//  - the frames go anywhere but skeleton then rows (one swap: no blank, no hero, no second skeleton);
//  - a row moves, grows or shrinks more than 2 px after the swap (its card, diagram or steps row landing late), or
//    the layout shifts after it.
// A line its flow misses today is recorded, not checked: `MISSED_TODAY` below (budget.ts says how a fix turns it on).
// Runs in the `motion-real` project only (MOTION=1 with the test build: `gh workflow run motion`).
import { firstFrameAfter, layoutShiftAfter, maxRowGrowth, maxRowShift, sampleFrames, saveFrames, stateRuns } from '../support/frames.js'
import { open, signInAs } from '../support/clients/real.js'
import { expect, test } from '../support/test-build/index.js'
import { MARKS_JS, budget, ms, px, report, settleMarks } from './budget.js'
import type { MissedToday } from './budget.js'
import { heldChat } from './held-chat.js'

/**
 * The cold-open budgets: null where the flow meets them. budget.ts says what a number means. Missed today: a diagram
 * this browser never drew holds the DRAWING_BOX_PX box while it draws, then shrinks to its figure (34 px here), and the
 * row above it moves. A turn with no steps summary no longer grows: its row is drawn from the first frame.
 */
export const MISSED_TODAY = {
  skeletonFirstFrame: null,
  oneSwap: null,
  rowsHold: 34,
  noShiftAfterRows: null,
  rowsKeepSize: 34,
} satisfies MissedToday
const ROW_PX = 2
/** The most layout shift (the browser's score) after the swap to rows: as the reload budget. */
const MAX_SHIFT = 0.02
const TURNS = 6
/** Frames the read is held for once the skeleton shows: long enough that a state between them can't hide. */
const HELD_FRAMES = 20
/** Frames between the rows and the steps landing: the rows' own first frames are read before anything else lands. */
const STEPS_AFTER_FRAMES = 10
const AFTER_FRAMES = 60

test('a cold chat: its skeleton in the first frame, one swap to rows, no row moves after it', async ({ page, context, request }) => {
  const chat = await heldChat(page, request, TURNS)
  await signInAs(context, 'dana')
  await settleMarks(page)
  await open(page, 'dana', '#/today')
  const row = page.getByRole('group', { name: 'Recent tasks' }).locator(`[data-chat-row="${chat.id}"] [data-chat-open]`)
  await expect(row).toBeVisible()
  try {
    const sampler = await sampleFrames(page)
    await sampler.more(5)
    await sampler.phase('open')
    await row.click()
    await sampler.more(HELD_FRAMES)
    await sampler.phase('released')
    chat.release()
    await expect(page.getByRole('log', { name: 'Conversation' }).locator('[data-chat-msg]').first()).toBeVisible()
    // The turns' steps land after the rows painted, as they do for a person: whatever they change is in the frames.
    await sampler.more(STEPS_AFTER_FRAMES)
    await sampler.phase('steps')
    chat.releaseSteps()
    await expect(page.locator('[data-steps]').first()).toBeVisible()
    await sampler.more(AFTER_FRAMES)
    const run = await sampler.stop()

    const click = run.clicks.at(-1)
    expect(click, 'the click reached the page').toBeDefined()
    const i0 = firstFrameAfter(run.frames, click!)
    expect(i0, 'frames after the click').toBeGreaterThan(0)
    const after = run.frames.slice(i0)
    const states = stateRuns(after)
    const firstRows = after.findIndex(f => Object.keys(f.tops).length > 0)
    const shift = firstRows === -1 ? null : maxRowShift(run.frames, i0 + firstRows)
    const growth = firstRows === -1 ? null : maxRowGrowth(run.frames, i0 + firstRows)
    const layout = firstRows === -1 ? null : layoutShiftAfter(run, run.frames[i0 + firstRows]!.t)
    const m = await page.evaluate(MARKS_JS)
    const measured = {
      first_frame: states[0] ?? null, states, frames_after_click: after.length, first_rows_frame: firstRows,
      row_shift_px: shift ? px(shift.px) : null, row_shift_frame: shift?.frame ?? null, reads: chat.reads(), trace_reads: chat.traceReads(),
      row_growth_px: growth ? px(growth.px) : null, row_growth_id: growth?.id ?? null, layout_shift: layout === null ? null : Math.round(layout * 1000) / 1000,
      open_to_painted_ms: ms(m['chat-painted'] !== undefined ? m['chat-painted'] - m['chat-open']! : undefined),
      open_to_settled_ms: ms(m['chat-settled'] !== undefined ? m['chat-settled'] - m['chat-open']! : undefined),
    }
    report('cold-open', measured, MISSED_TODAY)
    saveFrames(test.info(), 'cold-open', run, measured)

    // Lines with no value (no rows ever showed) count as infinitely over.
    budget('first frames after the click without the skeleton', MISSED_TODAY.skeletonFirstFrame, after[0]?.threadSkeleton === true ? 0 : 1, 0, `first frame: ${states[0] ?? 'none'}`)
    budget('states besides skeleton then rows', MISSED_TODAY.oneSwap, states.join(' > ') === 'skeleton > rows' ? 0 : Math.max(1, states.length - 2), 0, `states: ${states.join(' > ')}`)
    budget('px any row moves after the swap', MISSED_TODAY.rowsHold, shift?.px ?? Infinity, ROW_PX, shift ? `${px(shift.px)} px (row ${shift.id}, frame ${shift.frame})` : 'no rows showed')
    budget('px any row grows or shrinks after the swap', MISSED_TODAY.rowsKeepSize, growth?.px ?? Infinity, ROW_PX, growth ? `${px(growth.px)} px (row ${growth.id}, frame ${growth.frame})` : 'no rows showed')
    budget('layout shift after the swap', MISSED_TODAY.noShiftAfterRows, layout ?? Infinity, MAX_SHIFT, layout === null ? 'no rows showed' : layout.toFixed(3))
  } finally { chat.release(); chat.releaseSteps() }
})

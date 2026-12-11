// Leaving a chat and coming back, frame by frame (the Smooth UI audit's budgets), on the demo's long chat
// (read in pages like a stored chat). The reader scrolls up to an older answer, goes to another chat or to Today, and
// comes back from the sidebar. Decision 1 of the Smooth UI fleet: within a tab, a chat comes back where the reader left
// it when they had scrolled away. From the click back on, every frame is read (e2e/support/frames.ts).
// It would fail if, on the way back:
//  - the reader's row isn't within 2 px of where they left it in the first frame after the click;
//  - any frame after the click shows none of the chat's rows (blank) or the thread's skeleton;
//  - a row moves more than 2 px once the chat shows, or the layout shifts after it shows.
// A line its flow misses today is recorded, not checked: `MISSED_TODAY` below (budget.ts says how a fix turns it on).
// Answers the reader had opened (steps, Show more) coming back open: e2e/chat-return.spec.ts.
// Runs in the `motion` project only (MOTION=1: `gh workflow run motion`).
import type { Page } from '@playwright/test'
import { firstFrameAfter, framesWhere, layoutShiftAfter, maxRowShift, sampleFrames, saveFrames, showsNewRows } from '../support/frames.js'
import { expect, test } from '../support/fx.js'
import { MARKS_JS, budget, ms, px, report, settleMarks } from './budget.js'
import type { MissedToday } from './budget.js'

/**
 * The return budgets (budget.ts says what a number means). Missed before the chat came back where it was left (5 runs each
 * way, 2026-12-11): it came back at its last question, the reader's row 1,200 to 1,224 px from where they left it. The
 * chat now comes back on the reader's row (src/ui/agent/view-memory.ts), so the budget holds.
 */
export const MISSED_TODAY = {
  readerRowFirstFrame: null,
  noBlankFrames: null,
  noSkeletonFrames: null,
  rowsHold: null,
  noShiftAfterRows: null,
} satisfies MissedToday
const ROW_PX = 2
/** The most layout shift (the browser's score) after the chat shows: as the reload budget. */
const MAX_SHIFT = 0.02
const TURNS = 20
const LONG = 'long-thread'
/** How far the reader scrolls up before leaving: well away from the last question. */
const SCROLL_UP_PX = 1200
const AFTER_FRAMES = 60

const sidebar = (page: Page) => page.getByRole('group', { name: 'Recent tasks' })
const log = (page: Page) => page.getByRole('log', { name: 'Conversation' })

/** The reader's row: the first row whose top is in the thread's view, by its message id, and its top from the window's top (as the sampler reads it). */
const readerRow = (page: Page) => page.evaluate(() => {
  const view = document.querySelector('[data-slot="message-scroller-viewport"]')!.getBoundingClientRect()
  for (const row of document.querySelectorAll('[data-chat-msg]:not([data-stub])')) {
    const top = row.getBoundingClientRect().top
    if (top >= view.top && top < view.bottom) return { id: row.getAttribute('data-message-id')!, top }
  }
  throw new Error('no row has its top in the view')
})
const scrollTop = (page: Page) => page.evaluate(() => document.querySelector('[data-slot="message-scroller-viewport"]')!.scrollTop)

const AWAY = [
  ['another chat', 'return-from-chat', (page: Page) => sidebar(page).locator('[data-chat-row="refunds"] [data-chat-open]').click()],
  ['Today', 'return-from-today', (page: Page) => page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Today' }).click()],
] as const

for (const [where, name, leave] of AWAY) {
  test(`back from ${where}: the reader's row where they left it in the first frame, never blank or a skeleton, no row moves`, async ({ page, fx }) => {
    await settleMarks(page)
    await fx.seed({ scenario: 'Normal', demo: { longChat: TURNS } })
    await page.goto(`/?demo#/chats/${LONG}`)
    await expect(log(page).locator('[data-chat-msg]').first()).toBeVisible()

    // The reader scrolls up to an older answer and stays there.
    const before = await scrollTop(page)
    await log(page).hover()
    await page.mouse.wheel(0, -SCROLL_UP_PX)
    await expect.poll(() => scrollTop(page), 'the view scrolled up').toBeLessThan(before - SCROLL_UP_PX / 2)
    // Still for a moment: the wheel's smooth scroll has ended.
    let last = -1
    await expect.poll(async () => { const now = await scrollTop(page); const still = now === last; last = now; return still }, 'the view is still').toBe(true)
    const reader = await readerRow(page)

    await leave(page)
    await expect(page).not.toHaveURL(new RegExp(`#/chats/${LONG}$`))
    const sampler = await sampleFrames(page, { anchor: `[data-message-id="${reader.id}"]` })
    await sampler.more(5)
    await sampler.phase('back')
    await sidebar(page).locator(`[data-chat-row="${LONG}"] [data-chat-open]`).click()
    await expect(log(page).locator('[data-chat-msg]').first()).toBeVisible()
    await sampler.more(AFTER_FRAMES)
    const run = await sampler.stop()

    const click = run.clicks.at(-1)
    expect(click, 'the click reached the page').toBeDefined()
    const i0 = firstFrameAfter(run.frames, click!)
    expect(i0, 'frames after the click').toBeGreaterThan(0)
    const after = run.frames.slice(i0)
    const first = after[0]!
    // A frame still showing the chat left (or Today) counts as blank: only the chat come back to counts.
    const left = run.frames[i0 - 1]
    const blank = framesWhere(after, f => !showsNewRows(f, left)).length
    const skeleton = framesWhere(after, f => f.threadSkeleton).length
    const firstRows = after.findIndex(f => showsNewRows(f, left))
    const shift = firstRows === -1 ? null : maxRowShift(run.frames, i0 + firstRows)
    const layout = firstRows === -1 ? null : layoutShiftAfter(run, run.frames[i0 + firstRows]!.t)
    const readerMoved = first.anchor === null ? null : Math.abs(first.anchor - reader.top)
    const m = await page.evaluate(MARKS_JS)
    const measured = {
      reader_top_px: px(reader.top), first_frame_reader_top_px: first.anchor === null ? null : px(first.anchor), reader_moved_px: readerMoved === null ? null : px(readerMoved),
      frames_after_click: after.length, blank_frames: blank, skeleton_frames: skeleton,
      row_shift_px: shift ? px(shift.px) : null, row_shift_frame: shift?.frame ?? null, layout_shift: layout === null ? null : Math.round(layout * 1000) / 1000,
      open_to_painted_ms: ms(m['chat-painted'] !== undefined ? m['chat-painted'] - m['chat-open']! : undefined),
      open_to_settled_ms: ms(m['chat-settled'] !== undefined ? m['chat-settled'] - m['chat-open']! : undefined),
    }
    report(name, measured, MISSED_TODAY)
    saveFrames(test.info(), name, run, measured)

    // Lines with no value (the row or the rows never drawn) count as infinitely over.
    budget('px the reader\'s row is from where they left it, in the first frame', MISSED_TODAY.readerRowFirstFrame, readerMoved ?? Infinity, ROW_PX,
      readerMoved === null ? 'the reader\'s row isn\'t drawn in the first frame' : `${px(readerMoved)} px from where they left it`)
    budget('blank frames after the click', MISSED_TODAY.noBlankFrames, blank, 0, `${blank} blank frames`)
    budget('skeleton frames after the click', MISSED_TODAY.noSkeletonFrames, skeleton, 0, `${skeleton} skeleton frames`)
    budget('layout shift after the chat shows', MISSED_TODAY.noShiftAfterRows, layout ?? Infinity, MAX_SHIFT, layout === null ? 'no rows showed' : layout.toFixed(3))
    budget('px any row moves once it shows', MISSED_TODAY.rowsHold, shift?.px ?? Infinity, ROW_PX, shift ? `${px(shift.px)} px (row ${shift.id}, frame ${shift.frame})` : 'no rows showed')
  })
}

// Reloading a chat's address, frame by frame (the Smooth UI audit's budgets), on the test build. The test
// holds the chat's read (route 24) through the reload so every state between the first frame and the rows shows, then
// lets it through. Every frame of the reloaded document is read from its first script (e2e/support/frames.ts). It would
// fail if, on the reload:
//  - the states go back (blank, then the shell's loading screen, the new-task hero, the thread's skeleton, then rows; any
//    may be skipped: the hero has its own line, so this one still catches rows going back to a skeleton);
//  - the new-task hero shows in any frame;
//  - raw markdown (text waiting for the markdown renderer) shows in any frame;
//  - the layout shifts (the browser's own score) by more than 0.02 after the rows came.
// A line its flow misses today is recorded, not checked: `MISSED_TODAY` below (budget.ts says how a fix turns it on).
// Runs in the `motion-real` project only (MOTION=1 with the test build: `gh workflow run motion`).
import { firstRowsFrame, framesWhere, layoutShiftAfter, sampleFramesFromLoad, saveFrames, stateOf, stateRuns, statesForward } from '../support/frames.js'
import type { FrameState } from '../support/frames.js'
import { open, signInAs } from '../support/clients/real.js'
import { expect, test } from '../support/test-build/index.js'
import { MARKS_JS, budget, ms, report, settleMarks } from './budget.js'
import type { MissedToday } from './budget.js'
import { heldChat } from './held-chat.js'

/**
 * The reload budgets (budget.ts says what a number means). Missed before the open path's fix (10 runs, 2026-12-11): the
 * new-task hero showed for 1 to 3 frames between the shell and the skeleton (blank > shell > hero > skeleton > rows). The
 * address's chat is now read with the first reads and is never the new-task screen, so no hero frame is allowed.
 */
export const MISSED_TODAY = {
  forwardOnly: null,
  noHero: null,
  noRawMarkdown: null,
  noShiftAfterRows: null,
} satisfies MissedToday
/** The hero sits between the shell and the skeleton: its frames are `noHero`'s, and the order still catches any step back. */
const ORDER: readonly FrameState[] = ['blank', 'shell', 'hero', 'skeleton', 'rows']
const MAX_SHIFT = 0.02
const TURNS = 6
/** Frames the read is held for after the reload's load event: long enough that a state between them can't hide. */
const HELD_FRAMES = 20
/** Frames between the rows and the steps landing: the rows' own first frames are read before anything else lands. */
const STEPS_AFTER_FRAMES = 10
const AFTER_FRAMES = 60

test('a reload of a chat\'s address: states only move forward, never the hero or raw markdown, no shift after the rows', async ({ page, context, request }) => {
  const chat = await heldChat(page, request, TURNS)
  await signInAs(context, 'dana')
  await settleMarks(page)
  const rows = page.getByRole('log', { name: 'Conversation' }).locator('[data-chat-msg]')
  try {
    // The first load, the read let through: the reload's cache is warm, as a person's is.
    chat.release()
    await open(page, 'dana', `#/chats/${chat.id}`)
    await expect(rows.first()).toBeVisible()

    const sampler = await sampleFramesFromLoad(page)
    chat.hold()
    await page.reload()
    await sampler.more(HELD_FRAMES)
    expect(chat.reads(), 'the reload read the chat').toBeGreaterThan(1)
    await sampler.phase('released')
    chat.release()
    await expect(rows.first()).toBeVisible()
    // The turns' steps land after the rows painted, as they do for a person: whatever they change is in the frames.
    await sampler.more(STEPS_AFTER_FRAMES)
    await sampler.phase('steps')
    chat.releaseSteps()
    await expect(page.locator('[data-steps]').first()).toBeVisible()
    await sampler.more(AFTER_FRAMES)
    const run = await sampler.stop()

    const { frames } = run
    const states = stateRuns(frames)
    const back = statesForward(frames, ORDER)
    const hero = framesWhere(frames, f => f.hero).length
    const raw = framesWhere(frames, f => f.rawMarkdown > 0).length
    const firstRows = firstRowsFrame(frames)
    expect(firstRows, 'the rows showed').toBeGreaterThanOrEqual(0)
    const shift = layoutShiftAfter(run, frames[firstRows]!.t)
    const firstShown = frames.findIndex(f => stateOf(f) !== 'blank')
    const m = await page.evaluate(MARKS_JS)
    const measured = {
      states, frames: frames.length, trace_reads: chat.traceReads(), hero_frames: hero, raw_markdown_frames: raw, layout_shift_after_rows: Math.round(shift * 1000) / 1000,
      // From the reloaded document's start. The rows wait for the held read, so their time is the hold's, not the app's.
      first_shown_frame_ms: firstShown === -1 ? null : ms(frames[firstShown]!.t), first_shown_state: firstShown === -1 ? null : stateOf(frames[firstShown]!),
      app_shell_ms: ms(m['app-shell']), app_ready_ms: ms(m['app-ready']),
    }
    report('reload', measured, MISSED_TODAY)
    saveFrames(test.info(), 'reload', run, measured)

    budget('steps back in the states', MISSED_TODAY.forwardOnly, back.length, 0, back.length === 0 ? `states: ${states.join(' > ')}` : back.slice(0, 5).join('; '))
    budget('hero frames', MISSED_TODAY.noHero, hero, 0, `${hero} hero frames`)
    budget('raw markdown frames', MISSED_TODAY.noRawMarkdown, raw, 0, `${raw} raw markdown frames`)
    budget('layout shift after the rows', MISSED_TODAY.noShiftAfterRows, shift, MAX_SHIFT, `${shift.toFixed(3)}`)
  } finally { chat.release(); chat.releaseSteps() }
})

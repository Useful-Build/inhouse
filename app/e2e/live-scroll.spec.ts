// While an answer is live the view never follows its end (U-02, option A): the question asked stays where it settled for
// the whole turn, the answer grows on below it, and the reader scrolls down or taps Jump to latest. It would fail if:
//  - the view moved at any frame from the question settling to a second after the answer's last words (the query answer:
//    one text part whose words are still being revealed after the turn ends, outgrowing the room held under the question,
//    where following came back with the turn's end and jumped to the end), at desktop and phone width;
//  - Jump to latest, tapped while the answer is still live, didn't reach the end, or the answer's growth after it moved the
//    view (it goes to the end once and doesn't follow);
//  - a Retry from the bottom of the chat, after a stopped partial answer (it adds no new question to pin), followed the new
//    answer (the browser's own scroll anchoring did, keeping the live row's status line in place while its notes and table
//    rendered above it) or snapped to the end when it ended (following left on from before the turn);
//  - the first message of a new chat (its scroll frame mounts with the answer live) moved the view after its turn ended;
//  - the room held under a pinned question outlived the pin: after a wheel mid-answer the answer grew past the view with
//    blank room still under it, and after a turn whose notes fold the room stayed under the answer after the next scroll;
//  - a move Message Scroller doesn't hear as the reader's (a scrollbar drag, a script), mid-answer or in a chat opened
//    again while its answer is live, left the question pinned, so the answer's next line took the view back to it;
//  - the side panel opening by itself mid-answer (the thread narrows and its text wraps again) moved the reader's view
//    back to the question or down to the end, or took the row they were on out of view.
import { expect, fxFor, test } from './support/fx.js'
import type { Page } from '@playwright/test'
import { phoneOn } from './support/frozen-390.js'

const QUERY_Q = "Give me the query for last week's orders by SKU"
/** Frames Message Scroller may take to settle a new question (it measures on the frame after a resize). */
const SETTLE_FRAMES = 3
/** How long after the last words the view is still watched. */
const AFTER_MS = 1000

type Frame = { t: number; scroll: number; below: number; client: number; q: number | null; busy: boolean; stop: boolean }

const log = (page: Page) => page.getByRole('log', { name: 'Conversation' })
const jump = (page: Page) => page.getByRole('button', { name: 'Jump to latest' })

/** Samples every frame until AFTER_MS past the turn's end (no Stop, the log no longer busy). */
async function startSampler(page: Page) {
  await page.evaluate(({ q, afterMs }) => {
    const w = window as unknown as { __frames: Frame[]; __done: boolean }
    w.__frames = []
    w.__done = false
    const logEl = document.querySelector('[role="log"]')!
    const vp = logEl.closest('[data-slot=message-scroller-viewport]')!
    let endedAt: number | null = null
    let started = false
    const tick = (t: number) => {
      const view = vp.getBoundingClientRect()
      const asked = [...logEl.querySelectorAll('[data-chat-msg]')].find(e => e.textContent?.includes(q) && !e.matches('[data-answer]'))
      const stop = !!document.querySelector('[data-composer] [data-composer-send][aria-label="Stop"]')
      const busy = logEl.getAttribute('aria-busy') === 'true'
      if (stop) started = true
      w.__frames.push({
        t, scroll: vp.scrollTop, below: vp.scrollHeight - vp.scrollTop - vp.clientHeight, client: vp.clientHeight,
        q: asked ? asked.getBoundingClientRect().top - view.top : null, busy, stop,
      })
      if (started && !stop && !busy && endedAt === null) endedAt = t
      if (endedAt !== null && t - endedAt >= afterMs) { w.__done = true; return }
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }, { q: QUERY_Q, afterMs: AFTER_MS })
}

for (const [name, viewport] of ([['desktop', { width: 1440, height: 900 }], ['phone', { width: 390, height: 844 }]] as const).filter(([, v]) => phoneOn || v.width >= 600)) {
  test(`${name}: while an answer is live the view never follows it; Jump to latest goes to the end`, async ({ page }) => {
    await page.setViewportSize(viewport)
    await fxFor(page, undefined).seed({ scenario: 'Normal', demo: { ambient: 'Always' } })
    await page.goto('/?demo#/chats/refunds')
    await expect(log(page).getByText('Refund requests rose').first()).toBeVisible()
    await startSampler(page)
    await page.getByRole('textbox', { name: 'Message Inhouse' }).fill(QUERY_Q)
    // Send, not Enter: at phone width Enter is a new line.
    await page.locator('[data-composer] [data-composer-send]').click()
    await expect.poll(() => page.evaluate(() => (window as unknown as { __done: boolean }).__done), { timeout: 30_000 }).toBe(true)
    const frames = await page.evaluate(() => (window as unknown as { __frames: Frame[] }).__frames)

    // The question settles near the top: in the top 40% of the view.
    const first = frames.findIndex(f => f.q !== null)
    expect(first, 'the question shows').toBeGreaterThanOrEqual(0)
    const settled = frames[first + SETTLE_FRAMES]
    expect(settled.q!).toBeGreaterThanOrEqual(0)
    expect(settled.q!).toBeLessThanOrEqual(settled.client * 0.4)
    // From then on, live and after: neither the view nor the question moves a pixel.
    const after = frames.slice(first + SETTLE_FRAMES)
    expect(after.some(f => f.stop), 'the turn was sampled while live').toBe(true)
    const moved = after.filter(f => Math.abs(f.scroll - settled.scroll) > 0.5 || Math.abs(f.q! - settled.q!) > 0.5)
    expect(moved.slice(0, 3).map(f => ({ ...f, t: Math.round(f.t - settled.t) })), `the view moved from scrollTop ${settled.scroll}`).toEqual([])
    // The answer ran on below the view: following would have kept it at the end.
    const end = frames.at(-1)!
    expect(end.below, 'the answer runs on below the view').toBeGreaterThan(100)

    // One tap takes the reader to the end.
    await expect(jump(page)).toBeVisible()
    await jump(page).click()
    await expect.poll(() => log(page).evaluate(el => { const v = el.closest('[data-slot=message-scroller-viewport]')!; return v.scrollHeight - v.scrollTop - v.clientHeight })).toBeLessThanOrEqual(1)
    await expect(jump(page)).toHaveCount(0)
  })
}

/** The scroll box's state, and whether the answer is live (Stop), its words still coming (busy) and Jump to latest shows. */
const state = (page: Page) => page.evaluate(() => {
  const logEl = document.querySelector('[role="log"]')!
  const vp = logEl.closest('[data-slot=message-scroller-viewport]')!
  return {
    scroll: vp.scrollTop, below: vp.scrollHeight - vp.scrollTop - vp.clientHeight,
    stop: !!document.querySelector('[data-composer] [data-composer-send][aria-label="Stop"]'),
    busy: logEl.getAttribute('aria-busy') === 'true',
    jump: !!document.querySelector('button[aria-label="Jump to latest"]'),
    spacer: (document.querySelector('[data-message-scroller-spacer]') as HTMLElement | null)?.offsetHeight ?? 0,
  }
})
type State = Awaited<ReturnType<typeof state>>
/** Samples where the view went down from the sample before (a move up, as the fold's, is not following). */
const wentDown = (seen: State[]) => seen.filter((s, i) => i > 0 && s.scroll > seen[i - 1].scroll + 0.5)
/** App time in steps of 50 ms (the demo's notes, steps and words all run on it), until `done` or `max` steps. */
async function stepUntil(page: Page, done: (s: State) => boolean, max = 400): Promise<State[]> {
  const seen: State[] = []
  for (let i = 0; i < max; i++) {
    const s = await state(page)
    seen.push(s)
    if (done(s)) return seen
    await page.clock.runFor(50)
  }
  throw new Error(`not reached in ${max * 50} ms of app time: ${JSON.stringify(seen.at(-1))}`)
}

// The purchase orders answer (a note, a table, a note, then the answer, each 800 ms apart) in a short view (560 px high, at desktop width): it runs
// past the view while Stop still shows. The clock is paused, so the turn stays live while the test looks. At its end the
// notes fold into the steps row, so what sits above the answer shrinks: the fold's hold, or the browser keeping the view
// inside the shorter thread, may move the view up. Following moves it down, so these check it never moves down.
const PO_Q = 'Which purchase orders are running late?'
/** Pages whose clock these cases paused: resumed after the case, or the CSP guard's teardown waits forever on a frame. */
const paused = new WeakSet<Page>()
test.afterEach(async ({ page }) => { if (paused.has(page) && !page.isClosed()) await page.clock.resume() })
async function openShort(page: Page, height = 560) {
  await page.setViewportSize({ width: 1440, height })
  await page.clock.install()
  paused.add(page)
  await fxFor(page, undefined).seed({ scenario: 'Normal', demo: { ambient: 'Always' } })
  await page.goto('/?demo#/chats/refunds')
  await expect(log(page).getByText('Refund requests rose').first()).toBeVisible()
  await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 1000)
}
const send = async (page: Page, q: string) => {
  await page.getByRole('textbox', { name: 'Message Inhouse' }).fill(q)
  await page.locator('[data-composer] [data-composer-send]').click()
}
/** The turn is over and its words are all in, plus a second of app time: what follows the end (the fold, the trace). */
async function toRest(page: Page): Promise<State[]> {
  const seen = await stepUntil(page, s => !s.stop && !s.busy)
  for (let i = 0; i < 20; i++) { await page.clock.runFor(50); seen.push(await state(page)) }
  return seen
}

test('Jump to latest while the answer is live goes to the end once; the answer then grows on below without moving the view', async ({ page }) => {
  await openShort(page)
  await send(page, PO_Q)
  // Live, and running past the view.
  const before = await stepUntil(page, s => s.stop && s.jump)
  expect(before.at(-1)!.stop, 'Jump to latest shows while the answer is live').toBe(true)
  await jump(page).click()
  const landed = await state(page)
  expect(landed.stop, 'still live when tapped').toBe(true)
  expect(landed.below).toBeLessThanOrEqual(1)
  // The rest of the turn: the answer runs on below, and the view never goes down after it.
  // Each sample against the one before: a drop at the fold and then a snap back to where it was is still a move down.
  const after = await toRest(page)
  expect(wentDown([landed, ...after]).slice(0, 3), `the view went down after landing at scrollTop ${landed.scroll}`).toEqual([])
  expect(after.some(s => s.stop && s.below > 1), 'the answer grew on below the view while live').toBe(true)
})

test('Retry from the bottom after a stopped answer: the new answer is not followed, and its end does not snap the view', async ({ page }) => {
  // After the Retry the view sits at the end (the stopped rows gone). It used to move down with the retried answer (+95 at
  // its first note, +105 when its table arrived) with no script writing the scroll position: the browser's scroll
  // anchoring, keeping the live row's status line where it was while the notes and table rendered above it. The thread's
  // viewport now turns it off (`overflow-anchor: none`, index.css), as Message Scroller owns every scroll.
  await openShort(page)
  await send(page, PO_Q)
  // Stopped after its first note: a partial answer and the stopped note with Retry.
  await expect.poll(async () => { await page.clock.runFor(50); return log(page).locator('[data-note]').count() }, { intervals: [25] }).toBeGreaterThan(0)
  await page.locator('[data-composer] [data-composer-send][aria-label="Stop"]').click()
  const retry = log(page).getByRole('button', { name: 'Retry' })
  await expect.poll(async () => { await page.clock.runFor(50); return retry.count() }, { intervals: [25] }).toBe(1)
  await stepUntil(page, s => !s.stop && !s.busy)
  // To the bottom of the chat.
  await log(page).evaluate(el => { const v = el.closest('[data-slot=message-scroller-viewport]')!; v.scrollTop = v.scrollHeight })
  await expect.poll(async () => (await state(page)).below).toBeLessThanOrEqual(1)
  // The real end: no room held under a pinned question (it would count as the bottom, and a view in it isn't at the end).
  await expect.poll(async () => (await state(page)).spacer, 'no room is held under a question').toBe(0)
  await retry.click()
  // Its rows settle (the stopped rows go, the new question and answer come), then the view must hold to the end.
  const start = await stepUntil(page, s => s.stop)
  for (let i = 0; i < 3; i++) await page.clock.runFor(50)
  const settled = await state(page)
  expect(settled.stop, 'the retried answer is live').toBe(true)
  const after = await toRest(page)
  expect(wentDown([settled, ...after]).slice(0, 3), `the view went down from scrollTop ${settled.scroll} (${start.length} steps to Stop)`).toEqual([])
  expect(after.every(s => s.scroll <= settled.scroll + 0.5), `the view stayed at or above scrollTop ${settled.scroll}`).toBe(true)
  expect(after.some(s => s.below > 1 && s.jump), 'the answer ran on below the view, with Jump to latest').toBe(true)
})

/**
 * Moves the view by script, as a scrollbar drag does: no wheel, touch or key for Message Scroller to hear. Resolves once
 * the browser has sent the move's scroll event: it comes with the next real frame, which can fall after the few app
 * frames a case then runs, so the page would answer the move only after the case had looked.
 */
const dragBy = (page: Page, by: number) => log(page).evaluate((el, d) => new Promise<number>((resolve, reject) => {
  const v = el.closest('[data-slot=message-scroller-viewport]') as HTMLElement
  const from = v.scrollTop
  v.addEventListener('scroll', () => resolve(v.scrollTop), { once: true })
  v.scrollTop = from + d
  if (v.scrollTop === from) reject(new Error(`the view can't move by ${d} from scrollTop ${from}`))
}), by)
/**
 * How far the newest question (it must be `q`) sits from where Message Scroller's pin puts it: the log's top padding plus
 * the turn before peeking above it (its default 64 px, `PIN_PEEK_PX`). 0 when pinned.
 */
const offPin = (page: Page, q: string) => log(page).evaluate((el, asked) => {
  const v = el.closest('[data-slot=message-scroller-viewport]') as HTMLElement
  const row = [...el.querySelectorAll<HTMLElement>('[data-scroll-anchor="true"]')].at(-1)
  if (!row?.textContent?.includes(asked)) throw new Error(`the newest question is not "${asked}"`)
  return Math.abs(row.getBoundingClientRect().top - v.getBoundingClientRect().top - parseFloat(getComputedStyle(el).paddingTop) - 64)
}, q)
/** Blank under the last row once the view is at the very end of the thread, past the log's own bottom padding. */
async function blankAtEnd(page: Page): Promise<number> {
  await log(page).evaluate(el => { const v = el.closest('[data-slot=message-scroller-viewport]') as HTMLElement; v.scrollTop = v.scrollHeight })
  await page.clock.runFor(50)
  return log(page).evaluate(el => {
    const v = el.closest('[data-slot=message-scroller-viewport]') as HTMLElement
    const last = [...el.querySelectorAll('[data-thread-row]')].at(-1)!
    return v.getBoundingClientRect().bottom - last.getBoundingClientRect().bottom - parseFloat(getComputedStyle(el).paddingBottom)
  })
}

test('a wheel while the question is pinned, then the answer runs past the view: no room is left under it, and its end is the thread\'s end', async ({ page }) => {
  await openShort(page)
  await send(page, QUERY_Q)
  await stepUntil(page, s => s.stop && s.spacer > 0)
  // The reader's wheel while room is still held under the question.
  await log(page).evaluate(el => el.closest('[data-slot=message-scroller-viewport]')!.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -40 })))
  const after = await toRest(page)
  expect(after.some(s => s.below > 1), 'the answer ran on below the view').toBe(true)
  expect(after.at(-1)!.spacer, 'no room is left under the answer').toBe(0)
  await expect.poll(() => blankAtEnd(page), 'nothing blank under the answer at the end').toBeLessThanOrEqual(1)
})

test('a script moving the view while the question is pinned (as a scrollbar drag does) holds: the answer does not take it back to the question', async ({ page }) => {
  await openShort(page)
  await send(page, QUERY_Q)
  await stepUntil(page, s => s.stop && s.spacer > 0)
  for (let i = 0; i < SETTLE_FRAMES; i++) await page.clock.runFor(50)
  const moved = await dragBy(page, -120)
  const after = await toRest(page)
  expect(after.some(s => s.below > 1), 'the answer ran on below the view').toBe(true)
  const off = after.filter(s => Math.abs(s.scroll - moved) > 0.5)
  expect(off.slice(0, 3), `the view moved from scrollTop ${moved}`).toEqual([])
})

test('after a turn whose notes fold, the room the fold held goes with the next scroll: nothing blank under the answer at the end', async ({ page }) => {
  // Tall enough that the folded answer ends above the view's bottom: the fold holds room under it to keep its card still.
  await openShort(page, 900)
  await send(page, PO_Q)
  const rest = (await toRest(page)).at(-1)!
  expect(rest.spacer, 'room is held under the folded answer').toBeGreaterThan(0)
  // The reader moves up past that room (by the scrollbar: no wheel), then goes back to the end.
  await dragBy(page, -(rest.spacer + 200))
  for (let i = 0; i < SETTLE_FRAMES; i++) await page.clock.runFor(50)
  await expect.poll(() => blankAtEnd(page), 'nothing blank under the answer at the end').toBeLessThanOrEqual(1)
  await expect.poll(async () => (await state(page)).spacer, 'no room is left under the answer').toBe(0)
})

test('a chat opened again while its answer is live: a drag holds, the answer does not take the view back to the question', async ({ page }) => {
  // A shorter view: the answer runs well past it while Stop still shows.
  await openShort(page, 480)
  await send(page, PO_Q)
  // Live, and running well past the view, no room held. Message Scroller opens a chat at its last question only when
  // that turn is taller than the view; one that fits opens at its end, and nothing pins it to drag away from.
  await stepUntil(page, s => s.stop && s.spacer === 0 && s.below > 120)
  // Away and back: the thread mounts again with its answer live, and opens at its question.
  await page.evaluate(() => { location.hash = '#/today' })
  await expect.poll(async () => { await page.clock.runFor(50); return log(page).count() }, { intervals: [25] }).toBe(0)
  await page.evaluate(() => { location.hash = '#/chats/refunds' })
  await expect.poll(async () => { await page.clock.runFor(50); return log(page).getByText(PO_Q).count() }, { intervals: [25] }).toBeGreaterThan(0)
  for (let i = 0; i < SETTLE_FRAMES; i++) await page.clock.runFor(50)
  const opened = await state(page)
  expect(opened.stop, 'still live when opened again').toBe(true)
  // Opened at its question, pinned: the drag below moves it off the pin, not from somewhere the answer never pins.
  await expect.poll(() => offPin(page, PO_Q), 'opened with the question where the pin puts it').toBeLessThanOrEqual(2)
  expect(opened.below, 'the answer runs on below the view').toBeGreaterThan(120)
  const moved = await dragBy(page, -120)
  // The fold at the turn's end may move it up; nothing moves it down.
  const after = await toRest(page)
  expect(wentDown([{ ...opened, scroll: moved }, ...after]).slice(0, 3), `the view went down from scrollTop ${moved}`).toEqual([])
  expect(after.every(s => s.scroll <= moved + 0.5), `the view stayed at or above scrollTop ${moved}`).toBe(true)
})

// The side panel opens by itself when the agent saves a page: here, with the answer's words still being revealed. The
// thread narrows by the panel's width, so its text wraps again. The reader has moved off the question (a scrollbar drag);
// the view must stay where they put it: the panel's opening and the words coming after it don't take it back to the
// question or down to the end. The demo's dashboard answer saves a page and a sheet in the one tick its words start.
const DASH_Q = "Make a dashboard of this week's numbers"
test('open the side panel mid-answer, the view holds', async ({ page }) => {
  await openShort(page)
  await send(page, DASH_Q)
  await stepUntil(page, s => s.stop && s.spacer > 0)
  for (let i = 0; i < SETTLE_FRAMES; i++) await page.clock.runFor(50)
  await dragBy(page, -120)
  // The row the reader is on: the one nearest the middle of the view (a gap between rows can sit at its exact middle).
  const reading = await log(page).evaluate(el => {
    const v = el.closest('[data-slot=message-scroller-viewport]') as HTMLElement
    const mid = v.getBoundingClientRect().top + v.clientHeight / 2
    const gap = (r: HTMLElement) => { const b = r.getBoundingClientRect(); return Math.max(b.top - mid, mid - b.bottom, 0) }
    const rows = [...el.querySelectorAll<HTMLElement>('[data-thread-row]')]
    if (rows.length === 0) throw new Error('the thread has no rows')
    return rows.reduce((a, b) => (gap(b) < gap(a) ? b : a)).getAttribute('data-message-id')!
  })
  /** How far the reader's row starts below the view's top. */
  const readingAt = () => log(page).evaluate((el, id) => {
    const v = el.closest('[data-slot=message-scroller-viewport]')!.getBoundingClientRect()
    return el.querySelector(`[data-thread-row][data-message-id="${id}"]`)!.getBoundingClientRect().top - v.top
  }, reading)
  const readAt = await readingAt()
  const widthOf = () => log(page).evaluate(el => el.closest('[data-slot=message-scroller-viewport]')!.clientWidth)
  const wide = await widthOf()
  // The answer's page is saved the moment its words start being written live (its chip comes with the stored answer, after
  // them): no more app time than it takes to see the words. The turn's steps take about 3.5 s of app time before them, so
  // the wait has room for 70 or more steps.
  const chip = log(page).getByRole('button', { name: 'Open weekly-numbers-dashboard.html' })
  const words = log(page).locator('[data-live-words]')
  await expect.poll(async () => { await page.clock.runFor(50); return words.count() }, { intervals: [25], timeout: 15_000 }).toBeGreaterThan(0)
  const panel = page.getByRole('region', { name: 'File: weekly-numbers-dashboard.html' })
  // The panel's code loads on its own, and React holds the first reveal of a lazy part for up to 300 ms of app time
  // (its Suspense throttle runs on the page clock). The words are written live, a piece every 50 ms for about half a second
  // after the page is saved, so the panel shows with some of them to go: 10 ms steps find it as soon as it does.
  await expect.poll(async () => { await page.clock.runFor(10); return panel.count() }, { intervals: [25], timeout: 15_000 }).toBe(1)
  const opened = await state(page)
  expect(opened.busy || opened.stop, 'the panel opened while the answer was still being written').toBe(true)
  await expect.poll(() => widthOf(), 'the thread narrowed when the panel opened').toBeLessThan(wide)
  // The rows above wrapped onto more lines, so the scroll position moves by as much: what holds is the reader's row.
  await expect.poll(async () => Math.abs(await readingAt() - readAt), 'the row the reader was on is where it was').toBeLessThanOrEqual(1.5)
  const moved = (await state(page)).scroll
  // `after` starts with the state at the opening.
  const after = await toRest(page)
  const live = after.filter(s => s.busy || s.stop)
  expect(live.length, 'the view was sampled while the words were still coming after the panel opened').toBeGreaterThan(1)
  expect(live.filter(s => Math.abs(s.scroll - moved) > 0.5).slice(0, 3), `the view moved from scrollTop ${moved} while the answer was being written`).toEqual([])
  expect(wentDown([{ ...opened, scroll: moved }, ...after]).slice(0, 3), `the view went down from scrollTop ${moved}`).toEqual([])
  await expect.poll(async () => Math.abs(await readingAt() - readAt), 'the row the reader was on is still where it was').toBeLessThanOrEqual(1.5)
  await expect(panel).toBeVisible()
  await expect(chip, "the page's chip shows under the stored answer").toHaveCount(1)
})

// At rest the browser's scroll anchoring keeps the reader's place when rows above them grow (a diagram drawing, a lazy
// image loading, earlier messages rendering after Message Scroller's one-shot restore). It's off only while an answer is
// live and for a moment after it. It would fail if the thread's viewport had anchoring off at rest: the text the reader is on slides down.
test('at rest, a row above the reader growing does not move the text they are reading', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 560 })
  await fxFor(page, undefined).seed({ scenario: 'Normal', demo: { ambient: 'Always' } })
  await page.goto('/?demo#/chats/refunds')
  await expect(log(page).getByText('Refund requests rose').first()).toBeVisible()
  // The chat has opened: Message Scroller's restore is done and it isn't scrolling on its own.
  const viewport = page.locator('[data-slot=message-scroller-viewport]')
  await expect(viewport).not.toHaveAttribute('data-pending-scroll')
  await expect(viewport).not.toHaveAttribute('data-autoscrolling')
  // The first row in view, and where its top is; then the row above it grows by 200px (as a diagram or image would).
  const first = await log(page).evaluate(el => {
    const v = el.closest('[data-slot=message-scroller-viewport]') as HTMLElement
    const rows = [...el.querySelectorAll('[data-thread-row]')] as HTMLElement[]
    // Scrolled so a row sits above the view: the view's top is inside the second row. A reader gets there with a wheel,
    // which ends following the end (FollowGate); a scroll position set by script alone left following on about half the
    // time in CI, and the row's growth then took the view to the end.
    const second = rows[1]
    if (!second) return null
    v.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -100 }))
    v.scrollTop = second.offsetTop + 20
    return { key: second.getAttribute('data-message-id'), top: second.getBoundingClientRect().top - v.getBoundingClientRect().top, scroll: v.scrollTop }
  })
  expect(first, 'the chat has a row above the one in view').not.toBeNull()
  const row = log(page).locator(`[data-message-id="${first!.key}"]`)
  const topOf = () => row.evaluate(el => el.getBoundingClientRect().top - el.closest('[data-slot=message-scroller-viewport]')!.getBoundingClientRect().top)
  await expect.poll(topOf).toBeCloseTo(first!.top, 0)
  const settled = await topOf()
  // At rest, no answer live: the browser keeps the reader's text where it was.
  await log(page).evaluate(el => {
    const above = el.querySelector('[data-thread-row]') as HTMLElement
    const pad = document.createElement('div')
    pad.style.height = '200px'
    above.append(pad)
  })
  await expect.poll(async () => Math.abs((await topOf()) - settled), { message: 'the reader\'s text slid when a row above grew' }).toBeLessThanOrEqual(1)
})

// The first message of a new chat: its scroll frame mounts with the answer already live, so following must start off, not
// be turned off by a rise it never sees. The demo's diagram answer: a line and a Mermaid block whose figure is drawn after
// the words (Mermaid loads, then lays it out), so the answer grows again after the turn ended. It would fail if following
// came back when the turn ended and the late figure, outgrowing the room under the question, took the view to the end.
// Views short enough for the answer and its figure to run past them, at desktop and phone width.
const DIAGRAM_Q = 'Show me a diagram of how a refund moves through the team'
for (const [name, viewport] of ([['desktop', { width: 1440, height: 560 }], ['phone', { width: 390, height: 560 }]] as const).filter(([, v]) => phoneOn || v.width >= 600)) {
  test(`${name}: the first message of a new chat; after its answer ends nothing moves the view, a late diagram included`, async ({ page }) => {
    await page.setViewportSize(viewport)
    await fxFor(page, undefined).seed({ scenario: 'Normal', demo: { ambient: 'Always' } })
    await page.goto('/?demo#/chats/new')
    await page.getByRole('textbox', { name: 'Message Inhouse' }).fill(DIAGRAM_Q)
    await page.locator('[data-composer] [data-composer-send]').click()
    await expect(log(page).getByText(DIAGRAM_Q)).toBeVisible()
    // Every frame from here, until stopped.
    await page.evaluate(() => {
      const w = window as unknown as { __frames: { scroll: number; stop: boolean; busy: boolean; drawn: boolean }[]; __stop: boolean }
      w.__frames = []
      w.__stop = false
      const tick = () => {
        const logEl = document.querySelector('[role="log"]')!
        const vp = logEl.closest('[data-slot=message-scroller-viewport]')!
        w.__frames.push({
          scroll: vp.scrollTop,
          stop: !!document.querySelector('[data-composer] [data-composer-send][aria-label="Stop"]'),
          busy: logEl.getAttribute('aria-busy') === 'true',
          drawn: !!logEl.querySelector('[data-md-diagram][data-state="ready"]'),
        })
        if (!w.__stop) requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })
    await expect(page.locator('[data-composer] [data-composer-send][aria-label="Stop"]')).toHaveCount(0, { timeout: 30_000 })
    await expect(log(page)).not.toHaveAttribute('aria-busy', 'true', { timeout: 30_000 })
    await expect(log(page).locator('[data-md-diagram]')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 })
    // A second of frames after the figure is drawn.
    const have = await page.evaluate(() => (window as unknown as { __frames: unknown[] }).__frames.length)
    await page.waitForFunction(n => (window as unknown as { __frames: unknown[] }).__frames.length >= n, have + 60)
    const frames = await page.evaluate(() => { const w = window as unknown as { __frames: { scroll: number; stop: boolean; busy: boolean; drawn: boolean }[]; __stop: boolean }; w.__stop = true; return w.__frames })
    // From the first frame the turn is over (Stop gone after it showed) to the end.
    const live = frames.findIndex(f => f.stop)
    expect(live, 'the answer was sampled while live').toBeGreaterThanOrEqual(0)
    const ended = frames.findIndex((f, i) => i > live && !f.stop)
    expect(ended).toBeGreaterThan(live)
    const after = frames.slice(ended)
    expect(after.some(f => f.drawn), 'the figure is drawn while the view is watched').toBe(true)
    const moved = after.filter(f => Math.abs(f.scroll - after[0].scroll) > 0.5)
    expect(moved.slice(0, 3), `the view moved from scrollTop ${after[0].scroll} after the turn ended`).toEqual([])
  })
}

// A chat of 500 messages. The demo's long-chat hook (src/agent/mock-data.ts) builds the thread, so this runs the real client
// on sample data: its earlier pages are read a page at a time as the reader scrolls up, like a stored chat. It would fail if:
//  - the main thread stalls for 200 ms or more (more on a slower machine, see below) while every earlier page loads, while the thread is scrolled end to end, or
//    while an answer's words stream into the newest turn of the full thread (each of those was one task per page, or one per
//    frame, of 100 to 500 ms, because every row was drawn again each time);
//  - the thread keeps most of its rows drawn once it is long (rows far from the view are stubs of their height);
//  - a row moves in the thread when rows around it are drawn or become stubs: the thread is the same height at every
//    scroll position, and one wheel turn moves the row the reader is on by exactly that turn (also while live words
//    stream into the newest turn, and after the thread was made narrower, when a returning row is another height).
//  - the thread keeps most of its rows drawn after every page is loaded, or the page holds 4000 nodes or more
//    (counts, which don't depend on how fast the machine is);
//  - a row that comes back into the window is read out by a screen reader (every row of the long thread but the newest 8
//    must be drawn `aria-live="off"`, as the stubs are: a row that returns is a new element in the log);
//  - a row the text selection touches becomes a stub, so a long selection loses its start and Copy takes less;
//  - a reader who doesn't scroll (the keyboard, a screen reader) can't reach the earlier pages: "Show earlier messages" is
//    the thread's first stop with Tab, drawn once it has the focus, and keeps it through the read.
// A time limit that holds on a fast machine only is a flaky check, so the stall ceiling scales with how slow this machine is
// (`slownessOf`): a slower runner gets a longer ceiling, a regression that draws every row is caught by the counts.
// The first test prints what it measured on a `LONG-CHAT` line, the numbers a change is compared by.
import type { Page } from '@playwright/test'
import { expect, test } from './support/fx.js'
import type { Fx } from './support/fx.js'

const TURNS = 250
/** The ceiling for a main-thread task on the reference machine (a laptop): the plan's own line for a long chat. */
const TASK_MS = 200
/** What `speedProbe` takes on that laptop, in ms. A machine that takes twice as long gets twice the ceiling. */
const PROBE_REFERENCE_MS = 12.5
/** The most a ceiling is stretched: past that the machine is too slow for the check to say anything about the page. */
const MAX_SLOWNESS = 4
const QUERY_Q = "Give me the query for last week's orders by SKU"
const DASH_Q = "Make a dashboard of this week's numbers"

interface Win { __long: { at: number; ms: number }[]; __frames: { at: number; ms: number }[] }

/** Tasks of 50 ms or more (the browser's own threshold) and the gap between animation frames, from the page's first script. */
const watch = (page: Page) => page.addInitScript(() => {
  const w = window as unknown as Win
  w.__long = []
  w.__frames = []
  new PerformanceObserver(list => { for (const e of list.getEntries()) w.__long.push({ at: e.startTime, ms: e.duration }) }).observe({ type: 'longtask', buffered: true })
  let last = 0
  const tick = (t: number) => { if (last) w.__frames.push({ at: t, ms: t - last }); last = t; requestAnimationFrame(tick) }
  requestAnimationFrame(tick)
})

/**
 * The time of a fixed piece of main-thread work (arithmetic, then laying out a thousand or so text rows): the median of several
 * runs, so one hiccup doesn't count. It is the same kind of work a page of messages does, so it slows down with the machine
 * (or a throttled CPU) as much as the page does.
 */
const speedProbe = (page: Page) => page.evaluate(() => {
  const once = () => {
    const from = performance.now()
    let sum = 0
    for (let i = 1; i <= 4_000_000; i++) sum += Math.sqrt(i) / (i % 7 + 1)
    const host = document.createElement('div')
    host.style.cssText = 'position:fixed;left:-9999px;top:0;width:480px'
    for (let i = 0; i < 1500; i++) {
      const row = document.createElement('p')
      row.textContent = `row ${i} ${'word '.repeat(12 + (i % 9))}`
      host.append(row)
    }
    document.body.append(host)
    const height = host.offsetHeight
    host.remove()
    ;(window as unknown as { __probe: number }).__probe = sum + height
    return performance.now() - from
  }
  const runs = Array.from({ length: 7 }, once).sort((a, b) => a - b)
  return runs[3]!
})

/** How many times slower than the reference machine this one is right now: never under 1 and never over MAX_SLOWNESS. */
const slownessOf = (probeMs: number) => Math.min(MAX_SLOWNESS, Math.max(1, probeMs / PROBE_REFERENCE_MS))

const now = (page: Page) => page.evaluate(() => performance.now())
const stats = (page: Page, from: number) => page.evaluate(f => {
  const w = window as unknown as Win
  return {
    tasks: w.__long.filter(t => t.at >= f).map(t => Math.round(t.ms)),
    longest_task_ms: Math.max(0, ...w.__long.filter(t => t.at >= f).map(t => t.ms)),
    worst_frame_ms: Math.max(0, ...w.__frames.filter(t => t.at >= f).map(t => t.ms)),
  }
}, from)

const log = (page: Page) => page.getByRole('log', { name: 'Conversation' })
const rows = (page: Page) => page.locator('[data-chat-msg]')
const stubs = (page: Page) => page.locator('[data-chat-msg][data-stub]')
const stop = (page: Page) => page.locator('[data-composer]').getByRole('button', { name: 'Stop', exact: true })

/** Two frames on: what a click or a scroll asked for is laid out and painted. */
const painted = (page: Page) => page.evaluate(() => new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))))

/** The long chat, open at its newest messages. */
async function openLong(page: Page, fx: Fx) {
  await watch(page)
  await fx.seed({ scenario: 'Normal', demo: { longChat: TURNS } })
  await page.goto('/?demo#/chats/long-thread')
  await page.waitForFunction(() => performance.getEntriesByName('ih:chat-painted').length > 0)
}

/**
 * Every earlier page, read by scrolling to the top of the thread (each page loads by itself as the top comes near), until
 * none is left; each page's time from the scroll to its rows painted.
 */
async function loadEveryPage(page: Page): Promise<number[]> {
  const ms: number[] = []
  for (;;) {
    // Looked at and scrolled in one task, so a page can't land between the look and the scroll.
    const had = await page.evaluate(() => {
      if (!document.querySelector('[data-earlier-pages]')) return null
      ;(document.querySelector('[role="log"]')!.closest('.overflow-auto') as HTMLElement).scrollTop = 0
      return { rows: document.querySelectorAll('[data-chat-msg]').length, at: performance.now() }
    })
    if (had === null) return ms
    await expect.poll(() => rows(page).count()).toBeGreaterThan(had.rows)
    await painted(page)
    ms.push((await now(page)) - had.at)
  }
}

type Place = { scrollTop: number; viewHeight: number; top: Record<string, number> }
/** Where the thread's scroll box is, and where every row's top is in the view. */
const place = (page: Page) => page.evaluate((): Place => {
  const v = document.querySelector('[role="log"]')!.closest('.overflow-auto') as HTMLElement
  const top = v.getBoundingClientRect().top
  const at: Record<string, number> = {}
  for (const el of document.querySelectorAll<HTMLElement>('[role="log"] > [data-message-id]')) at[el.dataset.messageId!] = el.getBoundingClientRect().top - top
  return { scrollTop: v.scrollTop, viewHeight: v.clientHeight, top: at }
})

/** Frames in a row the view and the number of stubs stay as they are: whatever the scroll set going has landed. */
const SETTLED_FRAMES = 8
const settled = (page: Page) => page.evaluate(frames => new Promise<void>((done, fail) => {
  const v = document.querySelector('[role="log"]')!.closest('.overflow-auto') as HTMLElement
  const read = () => `${v.scrollTop}|${document.querySelectorAll('[data-stub]').length}`
  let last = read()
  let same = 0
  let n = 0
  const tick = () => {
    const cur = read()
    same = cur === last ? same + 1 : 0
    last = cur
    if (same >= frames) return done()
    if (++n > 600) return fail(new Error('the thread kept moving'))
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}), SETTLED_FRAMES)

/** The row nearest the middle of the view: the one the reader is on. */
const reading = (p: Place): string => {
  const mid = p.viewHeight / 2
  return Object.entries(p.top).reduce((a, b) => (Math.abs(b[1] - mid) < Math.abs(a[1] - mid) ? b : a))[0]
}

const WHEEL = 360
/** The widest a row's place may differ between two looks: a pixel and a half of rounding. */
const ROUNDING_PX = 1.5

/**
 * One wheel turn of `dy` (never one that meets an end of the thread), then what the row the reader is on did. A turn moves
 * the row by exactly `dy` the other way, whatever rows were drawn or became stubs meanwhile. `spread` collects, per row, the lowest and highest place it had in the thread.
 */
async function turn(page: Page, dy: number, spread: Map<string, [number, number]> | null): Promise<string | null> {
  const before = await place(page)
  const id = reading(before)
  await page.mouse.wheel(0, dy)
  await settled(page)
  const after = await place(page)
  if (spread) {
    for (const p of [before, after]) {
      for (const [row, top] of Object.entries(p.top)) {
        const y = top + p.scrollTop
        const s = spread.get(row)
        spread.set(row, s ? [Math.min(s[0], y), Math.max(s[1], y)] : [y, y])
      }
    }
  }
  const moved = after.top[id] - before.top[id]
  // The view may move a little more or less than the turn (it follows a returning row that is another height); the row doesn't.
  return Math.abs(moved + dy) > ROUNDING_PX ? `${id}: moved ${moved}, the turn was ${dy}, the view moved ${after.scrollTop - before.scrollTop}` : null
}

/** Turns up through the thread and down again, a look at each. */
async function scrollThrough(page: Page, up: number, down: number, spread: Map<string, [number, number]> | null) {
  await log(page).hover()
  const off: string[] = []
  for (const [n, dy] of [[up, -WHEEL], [down, WHEEL]] as const) {
    for (let i = 0; i < n; i++) {
      const o = await turn(page, dy, spread)
      if (o) off.push(o)
    }
  }
  return off
}

/** Puts the view at `share` of the thread's length (a drag of the scrollbar), and waits for the rows there to be drawn. */
async function dragTo(page: Page, share: number) {
  await page.evaluate(s => {
    const v = document.querySelector('[role="log"]')!.closest('.overflow-auto') as HTMLElement
    v.scrollTop = (v.scrollHeight - v.clientHeight) * s
  }, share)
  await settled(page)
}

/** Puts the view in the middle of the thread, where the rows above and below it are stubs. */
const toMiddle = (page: Page) => dragTo(page, 0.5)

test('a 500-message chat opens, loads every earlier page, scrolls through and streams without a stall', async ({ page, fx }) => {
  await openLong(page, fx)
  const open = await page.evaluate(() => {
    const at = (n: string) => performance.getEntriesByName(`ih:${n}`)[0]?.startTime
    return { start: at('chat-open') ?? 0, painted: at('chat-painted') ?? 0 }
  })
  const openStats = await stats(page, 0)
  const openedRows = await rows(page).count()
  const probeBefore = await speedProbe(page)

  const loadFrom = await now(page)
  const pageMs = await loadEveryPage(page)
  const load = await stats(page, loadFrom)
  expect(await rows(page).count(), 'every message is in the thread, drawn or a stub').toBe(TURNS * 2)
  const drawnAfterLoad = (await rows(page).count()) - (await stubs(page).count())

  // The whole thread end to end and back, a wheel turn at a time.
  const scrollFrom = await now(page)
  await log(page).hover()
  for (let i = 0; i < 40; i++) { await page.mouse.wheel(0, -2400); await painted(page) }
  for (let i = 0; i < 40; i++) { await page.mouse.wheel(0, 2400); await painted(page) }
  const scroll = await stats(page, scrollFrom)
  const nodes = await page.evaluate(() => document.querySelectorAll('*').length)
  const drawn = (await rows(page).count()) - (await stubs(page).count())

  // An answer streaming into the newest turn of the full thread.
  const liveFrom = await now(page)
  await page.getByRole('textbox', { name: 'Message Inhouse' }).fill(QUERY_Q)
  await page.locator('[data-composer] [data-composer-send]').click()
  await expect(stop(page)).toBeVisible()
  await expect(stop(page)).toBeHidden({ timeout: 30_000 })
  const live = await stats(page, liveFrom)
  // The slower of the two looks, so a runner that got busy part way through gets the longer ceiling.
  const probeAfter = await speedProbe(page)
  const slowness = slownessOf(Math.max(probeBefore, probeAfter))
  const ceiling = Math.round(TASK_MS * slowness)

  console.log('LONG-CHAT ' + JSON.stringify({
    open_to_painted_ms: Math.round(open.painted - open.start), rows_at_open: openedRows, open_longest_task_ms: Math.round(openStats.longest_task_ms),
    pages: pageMs.length, page_ms: pageMs.map(Math.round), load_longest_task_ms: Math.round(load.longest_task_ms),
    scroll_longest_task_ms: Math.round(scroll.longest_task_ms), scroll_worst_frame_ms: Math.round(scroll.worst_frame_ms),
    live_tasks: live.tasks, live_longest_task_ms: Math.round(live.longest_task_ms), live_worst_frame_ms: Math.round(live.worst_frame_ms),
    dom_nodes: nodes, rows_drawn: drawn, rows: TURNS * 2,
    probe_ms: [probeBefore, probeAfter].map(ms => Math.round(ms * 10) / 10), slowness: Math.round(slowness * 100) / 100, task_ceiling_ms: ceiling,
  }))
  // Counts, not times: a long thread draws a window of its rows, not all of them, whatever the machine's speed.
  expect(drawnAfterLoad, 'most rows are stubs once every earlier page is loaded').toBeLessThan(TURNS * 2 * 0.4)
  expect(drawn, 'most rows of the full thread are stubs').toBeLessThan(TURNS * 2 * 0.4)
  expect(nodes, 'the full thread has a small page').toBeLessThan(4000)
  expect(load.longest_task_ms, 'a page of earlier messages loads without a stall').toBeLessThan(ceiling)
  expect(scroll.longest_task_ms, 'scrolling the full thread has no stall').toBeLessThan(ceiling)
  expect(live.longest_task_ms, 'live words in the full thread have no stall').toBeLessThan(ceiling)
})

test('scrolling up reads the earlier pages by itself, with no button, and the row the reader is on stays put as each lands', async ({ page, fx }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await openLong(page, fx)
  await settled(page)
  const opened = await rows(page).count()
  expect(opened, 'the chat opens on its newest page only, read once').toBe(50)
  await expect(page.getByRole('button', { name: /Couldn't load earlier messages/ }), 'no retry while reads work').toHaveCount(0)
  // Hidden as the skip link is (`sr-only`: a 1 px box, which Playwright counts as visible), so its width is read.
  await expect.poll(() => page.locator('[data-earlier-more]').evaluate(el => el.getBoundingClientRect().width), 'the keyboard control is drawn only with the focus').toBeLessThanOrEqual(1)
  // To the top, and the row the reader is on there, read in the same task as the scroll (before a page can land).
  const before = await page.evaluate(() => {
    const v = document.querySelector('[role="log"]')!.closest('.overflow-auto') as HTMLElement
    v.scrollTop = 0
    const top = v.getBoundingClientRect().top
    const row = [...document.querySelectorAll<HTMLElement>('[role="log"] > [data-message-id]')].find(el => el.getBoundingClientRect().bottom > top + 1)!
    return { id: row.dataset.messageId!, top: row.getBoundingClientRect().top - top }
  })
  await expect.poll(() => rows(page).count(), 'the next page came in with no click').toBe(opened + 50)
  await settled(page)
  const after = await place(page)
  expect(Math.abs(after.top[before.id]! - before.top), 'the row the reader was on stays where it was').toBeLessThanOrEqual(ROUNDING_PX)
  // A page lands above the reader, a view and more away: nothing more is read until they scroll up again.
  expect(await rows(page).count()).toBe(opened + 50)
  await loadEveryPage(page)
  expect(await rows(page).count(), 'every message, by scrolling alone').toBe(TURNS * 2)
  await expect(page.locator('[data-earlier-pages]'), 'nothing left to read').toHaveCount(0)
})

test('a keyboard reader reaches Show earlier messages from the thread with Tab, and it loads the next page', async ({ page, fx }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await openLong(page, fx)
  await settled(page)
  const opened = await rows(page).count()
  const more = page.locator('[data-earlier-more]')
  await page.locator('[role="log"]').evaluate(log => (log.closest('.overflow-auto') as HTMLElement).focus())
  await page.keyboard.press('Tab')
  await expect(more).toBeFocused()
  await expect.poll(() => more.evaluate(el => el.getBoundingClientRect().width), 'drawn once it has the focus').toBeGreaterThan(40)
  await expect(more).toHaveAccessibleName(/^(Show|Loading) earlier messages$/)
  await page.keyboard.press('Enter')
  await expect.poll(() => rows(page).count(), 'a page came in').toBeGreaterThan(opened)
  await expect(more, 'the focus stays on it through the read, for the next page').toBeFocused()
})

test('a page that starts part way into a turn: the row the reader is on stays put as the earlier page lands, and nothing more is read without a scroll', async ({ page, fx }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await watch(page)
  // Answers of two messages each: 750 stored messages, so the newest page starts on a turn's first answer message,
  // with only its question on the page before.
  await fx.seed({ scenario: 'Normal', demo: { longChat: TURNS, longChatParts: 2 } })
  await page.goto('/?demo#/chats/long-thread')
  await page.waitForFunction(() => performance.getEntriesByName('ih:chat-painted').length > 0)
  await settled(page)
  const opened = await rows(page).count()
  const top = await page.evaluate(() => document.querySelector<HTMLElement>('[role="log"] > [data-message-id]')!.dataset.messageId!)
  expect(top, 'the newest page starts part way into a turn').toMatch(/^turn:top:/)
  const before = await page.evaluate(() => {
    const v = document.querySelector('[role="log"]')!.closest('.overflow-auto') as HTMLElement
    v.scrollTop = 0
    const vt = v.getBoundingClientRect().top
    const row = [...document.querySelectorAll<HTMLElement>('[role="log"] > [data-message-id]')].find(el => el.getBoundingClientRect().bottom > vt + 1)!
    return { id: row.dataset.messageId!, top: row.getBoundingClientRect().top - vt }
  })
  await expect.poll(() => rows(page).count(), 'the earlier page came in').toBeGreaterThan(opened)
  await settled(page)
  const landed = await rows(page).count()
  await expect(page.locator(`[role="log"] > [data-message-id="${top}"]`), 'the cut turn keeps its row').toHaveCount(1)
  const after = await place(page)
  expect(Math.abs(after.top[before.id]! - before.top), 'the row the reader was on stays where it was').toBeLessThanOrEqual(ROUNDING_PX)
  await painted(page)
  await settled(page)
  expect(await rows(page).count(), 'no further page is read without a scroll').toBe(landed)
})

test('rows drawing and becoming stubs move nothing in the thread', async ({ page, fx }) => {
  await openLong(page, fx)
  await loadEveryPage(page)
  // A row's height can change while it is a stub (the time marker leaves the thread's old first row when an earlier page
  // arrives above it), and it is put right as the row comes back. Walk the whole thread first, in steps the rows around the
  // view are drawn at each, so every stub has been drawn and measured again.
  for (let i = 0; i <= 40; i++) await dragTo(page, i / 40)
  await dragTo(page, 0.5)
  expect(await stubs(page).count(), 'the rows far from the view are stubs').toBeGreaterThan(200)
  const spread = new Map<string, [number, number]>()
  const off = await scrollThrough(page, 25, 25, spread)
  expect(off, 'a wheel turn moved the row the reader is on by more or less than the turn').toEqual([])
  const moved = [...spread].filter(([, [lo, hi]]) => hi - lo > ROUNDING_PX).map(([row, [lo, hi]]) => `${row}: ${lo} to ${hi}`)
  expect(moved.slice(0, 5), 'a row moved in the thread (a stub is not the height its row was)').toEqual([])
})

test('a narrower thread keeps the reader on the row they are on as rows come back', async ({ page, fx }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await openLong(page, fx)
  await loadEveryPage(page)
  await toMiddle(page)
  const width = () => page.evaluate(() => (document.querySelector('[role="log"]')!.closest('.overflow-auto') as HTMLElement).clientWidth)
  const wide = await width()
  // The stubs above and below were measured at this width; the rows that come back are laid out at the next.
  await page.setViewportSize({ width: 760, height: 900 })
  await settled(page)
  expect(await width(), 'the thread narrowed').toBeLessThan(wide)
  expect(await stubs(page).count(), 'the rows far from the view are still stubs').toBeGreaterThan(200)
  const off = await scrollThrough(page, 25, 25, null)
  expect(off, 'a wheel turn moved the row the reader is on by more or less than the turn').toEqual([])
})

test('live words in the newest turn move nothing while the reader scrolls through the thread', async ({ page, fx }) => {
  await openLong(page, fx)
  await loadEveryPage(page)
  await page.getByRole('textbox', { name: 'Message Inhouse' }).fill(QUERY_Q)
  await page.locator('[data-composer] [data-composer-send]').click()
  await expect(stop(page)).toBeVisible()
  await log(page).hover()
  const off: string[] = []
  let during = 0
  for (let i = 0; i < 30; i++) {
    if ((await stop(page).count()) > 0) during++
    const o = await turn(page, -WHEEL, null)
    if (o) off.push(o)
  }
  expect(during, 'the thread was scrolled while the words were coming').toBeGreaterThan(2)
  expect(off, 'a wheel turn moved the row the reader is on by more or less than the turn').toEqual([])
  await expect(stop(page)).toBeHidden({ timeout: 30_000 })
})

test('the side panel opening mid-answer in the full thread keeps the reader on the row they are on', async ({ page, fx }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await openLong(page, fx)
  await loadEveryPage(page)
  await page.getByRole('textbox', { name: 'Message Inhouse' }).fill(DASH_Q)
  await page.locator('[data-composer] [data-composer-send]').click()
  await expect(stop(page)).toBeVisible()
  // The reader leaves the answer for the middle of the thread before the page is saved.
  await toMiddle(page)
  const was = await place(page)
  const id = reading(was)
  const panel = page.getByRole('region', { name: 'File: weekly-numbers-dashboard.html' })
  await expect(panel).toBeVisible({ timeout: 30_000 })
  await settled(page)
  const now = await place(page)
  expect(now.top[id], 'the row the reader was on is still in view').toBeGreaterThan(-now.viewHeight)
  expect(now.top[id], 'the row the reader was on is still in view').toBeLessThan(now.viewHeight)
  // On from there through the stubs the panel's width made stale.
  const off = await scrollThrough(page, 10, 10, null)
  expect(off, 'a wheel turn moved the row the reader is on by more or less than the turn').toEqual([])
})

test('rows that come back into the window are quiet to a screen reader, the newest rows are not', async ({ page, fx }) => {
  await openLong(page, fx)
  await loadEveryPage(page)
  await toMiddle(page)
  // Up to the top: the rows there come back (they were stubs), as new elements in the log.
  await dragTo(page, 0)
  const drawn = rows(page).and(page.locator(':not([data-stub])'))
  expect(await drawn.count(), 'rows came back at the top').toBeGreaterThan(0)
  const quiet = await page.evaluate(() => [...document.querySelectorAll('[role="log"] > [data-chat-msg]')].map(el => el.getAttribute('aria-live')))
  expect(quiet.length, 'every row is in the thread').toBe(TURNS * 2)
  expect(quiet.slice(0, -8).filter(v => v !== 'off').length, 'rows other than the newest 8 that are not quiet').toBe(0)
  expect(quiet.slice(-8).filter(v => v !== null).length, 'newest rows that are quiet').toBe(0)
})

test('a row the text selection touches stays drawn when the view goes far from it', async ({ page, fx }) => {
  await openLong(page, fx)
  await loadEveryPage(page)
  await toMiddle(page)
  const [selected, other] = await page.evaluate(() => {
    const v = document.querySelector('[role="log"]')!.closest('.overflow-auto') as HTMLElement
    const mid = v.getBoundingClientRect().top + v.clientHeight / 2
    const row = [...document.querySelectorAll<HTMLElement>('[role="log"] > [data-chat-msg]:not([data-stub])')].find(el => el.getBoundingClientRect().bottom > mid && el.nextElementSibling instanceof HTMLElement)!
    getSelection()!.selectAllChildren(row)
    return [row.dataset.messageId!, (row.nextElementSibling as HTMLElement).dataset.messageId!]
  })
  await dragTo(page, 0.02)
  const row = (id: string) => page.locator(`[role="log"] > [data-message-id="${id}"]`)
  await expect(row(other), 'a row of the same place, not selected, is a stub').toHaveAttribute('data-stub')
  await expect(row(selected), 'the selected row stays drawn').not.toHaveAttribute('data-stub')
})

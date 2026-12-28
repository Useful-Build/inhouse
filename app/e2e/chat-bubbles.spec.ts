// Chat bubbles, option B, with one narrow exception: a note just before a code mode call (the last test).
// The demo's "run out before Black Friday" answer says three notes, each before the step it
// leads to (mock-chat.ts: a note and a step every 800 ms, the answer at 3.2 s, the turn's end 0.6 s later). While live every note is its
// own bubble in the answer card's look with the status line under the newest; at turn end the notes fold into the steps row
// ("Worked for 9s") and the last text part becomes the answer card.
// Every animation frame is sampled in the page, so a one-frame jump can't slip between two checks. It would fail if: the
// notes drew in one card, or were never three bubbles at once; the card's top moved at any frame from its first part to
// 2 s after the turn ended (the fold, the steps row appearing, the trace being read); the question bubble or the answer's
// row were redrawn as new elements (the `local-…` rename, the pending turn becoming a list block); a note was added to the
// log more than once (a screen reader would hear it twice); or the rows slid with reduced motion on.
import { expect, fxFor, test } from './support/fx.js'
import type { Page } from '@playwright/test'

const QUESTION = 'Which products will run out before Black Friday?'
const NOTES = [
  "I'll check this month's sales pace for each product in Shopify.",
  'Three products are selling faster than their stock lasts.',
  'PO-1187 for the Summit Fleece is running late.',
]
const ANSWER = 'Two will run out before Black Friday.'
/** How long after the turn ends the card is still watched. */
const AFTER_MS = 2000

type Frame = { t: number; card: string | null; top: number | null; notes: number; thinking: boolean; folded: boolean; ended: boolean; scroll: number; q: number | null }
type Probe = { frames: Frame[]; added: Record<string, number>; slides: number; questionSame: boolean; rowSame: boolean; cardFirstSeenAsNote: boolean; done: boolean }

const log = (page: Page) => page.getByRole('log', { name: 'Conversation' })

/** Starts the sampler: each frame, the newest turn's last text part (the answer card to be) and its top; every element added with `data-note`. */
async function startProbe(page: Page) {
  await page.evaluate(({ afterMs }) => {
    const w = window as unknown as { __probe: Probe; __q?: Element; __row?: Element; __seen: Map<string, Element> }
    w.__probe = { frames: [], added: {}, slides: 0, questionSame: true, rowSame: true, cardFirstSeenAsNote: false, done: false }
    w.__seen = new Map()
    const logEl = document.querySelector('[role="log"]')!
    // A note is "heard" when its element joins the log: count each note's additions.
    new MutationObserver(records => {
      for (const r of records) for (const n of r.addedNodes) {
        if (!(n instanceof Element)) continue
        for (const el of [n, ...n.querySelectorAll('[data-note]')]) {
          if (!el.matches('[data-note]')) continue
          const id = el.getAttribute('data-part-id')!
          w.__probe.added[id] = (w.__probe.added[id] ?? 0) + 1
        }
      }
    }).observe(logEl, { childList: true, subtree: true })
    const animate = Element.prototype.animate
    Element.prototype.animate = function (...args: Parameters<Element['animate']>) {
      if (logEl.contains(this)) w.__probe.slides++
      return animate.apply(this, args)
    }
    let endedAt: number | null = null
    const tick = (t: number) => {
      // The question asked here, and the turn row after it (pending from Send, then the answer).
      const q = [...logEl.querySelectorAll('[data-chat-msg]')].find(e => e.textContent?.includes('Black Friday?') && !e.matches('[data-answer]'))
      let row: Element | null = null
      for (let e = q?.nextElementSibling ?? null; e; e = e.nextElementSibling) if (e.matches('[data-answer], [data-pending-turn]')) row = e
      const texts = row ? row.querySelectorAll<HTMLElement>('[data-note], [data-answer-card]') : []
      const card = texts.length ? texts[texts.length - 1] : null
      const id = card?.getAttribute('data-part-id') ?? null
      if (card && id && !w.__seen.has(id)) w.__seen.set(id, card)
      const ended = !document.querySelector('[data-thinking]') && !!row?.querySelector('[data-steps]')
      if (ended && endedAt === null) endedAt = t
      if (q) { w.__q ??= q; if (w.__q !== q) w.__probe.questionSame = false }
      if (row) { w.__row ??= row; if (w.__row !== row) w.__probe.rowSame = false }
      w.__probe.frames.push({
        t, card: id, top: card ? card.getBoundingClientRect().top : null,
        notes: row ? row.querySelectorAll('[data-note]').length : 0, thinking: !!document.querySelector('[data-thinking]'),
        folded: !!row?.querySelector('[data-steps][data-folded]'), ended,
        scroll: logEl.closest('[data-slot=message-scroller-viewport]')?.scrollTop ?? -1, q: q ? q.getBoundingClientRect().top : null,
      })
      if (endedAt !== null && t - endedAt >= afterMs) {
        const final = [...logEl.querySelectorAll('[data-answer-card]')].at(-1)
        const fid = final?.getAttribute('data-part-id')
        // The card is the very element its note was.
        w.__probe.cardFirstSeenAsNote = !!fid && w.__seen.get(fid) === final
        w.__probe.done = true
        return
      }
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }, { afterMs: AFTER_MS })
}

/** The card's frames around each move of its top, so a failure says when it moved (live, at the fold, after) and how the view scrolled. */
function moves(frames: Frame[], id: string | null): string {
  const fs = frames.filter(f => f.card === id && f.top !== null)
  const out: string[] = []
  for (let i = 1; i < fs.length; i++) {
    if (Math.abs(fs[i].top! - fs[i - 1].top!) <= 0.5) continue
    for (const f of fs.slice(Math.max(0, i - 1), i + 2)) out.push(JSON.stringify({ ...f, t: Math.round(f.t - fs[0].t) }))
  }
  return out.join('\n')
}

/** Asks in a sample chat, the probe already running, so it sees the question from the moment it is sent. */
async function ask(page: Page) {
  await fxFor(page, undefined).seed({ scenario: 'Normal', demo: { ambient: 'Always' } })
  await page.goto('/?demo#/chats/refunds')
  await expect(log(page).getByText('Refund requests rose').first()).toBeVisible()
  await startProbe(page)
  await page.getByRole('textbox', { name: 'Message Inhouse' }).fill(QUESTION)
  // Send, not Enter: at phone width Enter is a new line.
  await page.locator('[data-composer] [data-composer-send]').click()
  await expect.poll(() => page.evaluate(() => (window as unknown as { __probe: Probe }).__probe.done), { timeout: 20_000 }).toBe(true)
  return page.evaluate(() => (window as unknown as { __probe: Probe }).__probe)
}

test('notes are bubbles while live, fold into the steps row at turn end, and the answer card never moves', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const p = await ask(page)

  // Live: three notes at once, each its own bubble, with the status line under them.
  expect(Math.max(...p.frames.filter(f => f.thinking).map(f => f.notes)), 'three note bubbles while live').toBe(3)
  // Folded: no note bubbles left, the row says what it holds.
  const end = p.frames.at(-1)!
  expect(end.folded && end.notes === 0).toBe(true)
  // The asked turn's steps row (the chat's earlier answers have theirs).
  const row = log(page).locator('[data-steps]').last()
  await expect(row.locator('[data-steps-label]')).toHaveText('Worked for 9s')
  // The newest answer card (the chat's earlier answers have theirs).
  const card = log(page).locator('[data-answer-card]').last()
  await expect(card).toContainText(ANSWER)
  for (const n of NOTES) await expect(log(page).getByText(n)).toHaveCount(0)

  // The card's top, every frame from its first part to 2 s after the turn ended.
  const id = await card.getAttribute('data-part-id')
  const tops = p.frames.filter(f => f.card === id && f.top !== null).map(f => f.top!)
  expect(tops.length, 'the card was sampled while live and after').toBeGreaterThan(30)
  expect(Math.max(...tops) - Math.min(...tops), `answer card top moved: ${Math.min(...tops)} to ${Math.max(...tops)}\n${moves(p.frames, id)}`).toBeLessThanOrEqual(0.5)
  expect(p.cardFirstSeenAsNote, 'the answer card is the element its note was').toBe(true)
  // Same DOM nodes from Send to end: the question bubble (past its local id) and the answer's row (pending from Send).
  expect(p.questionSame, 'the question bubble kept its element').toBe(true)
  expect(p.rowSame, 'the answer row kept its element').toBe(true)
  // Each note joined the log once: a screen reader hears it once.
  expect(Object.values(p.added).length).toBe(4)
  expect(Object.values(p.added).every(n => n === 1), JSON.stringify(p.added)).toBe(true)
  // The rows above the card slid into place.
  expect(p.slides).toBeGreaterThan(0)

  // Opened: each note with the steps it led to, then Details.
  await row.locator('> button').click()
  for (const n of NOTES) await expect(row.locator('[data-fold-note]').filter({ hasText: n })).toHaveCount(1)
  await expect(row.locator('[data-slot=trace-line]')).toHaveCount(3)
  await expect(row.getByRole('button', { name: 'Details' })).toBeVisible()
})

test('with reduced motion the fold happens at once: nothing slides, the card still stays put', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 1440, height: 900 })
  const p = await ask(page)
  expect(p.slides).toBe(0)
  const id = await log(page).locator('[data-answer-card]').last().getAttribute('data-part-id')
  const tops = p.frames.filter(f => f.card === id && f.top !== null).map(f => f.top!)
  expect(Math.max(...tops) - Math.min(...tops), `answer card top moved: ${Math.min(...tops)} to ${Math.max(...tops)}\n${moves(p.frames, id)}`).toBeLessThanOrEqual(0.5)
  // The asked turn's steps row (the chat's earlier answers have theirs).
  await expect(log(page).locator('[data-steps]').last().locator('[data-steps-label]')).toHaveText('Worked for 9s')
})

// The first question of a new chat: the view can't scroll above the top, so at the fold the card slides into place. It
// would fail if room were added above the question to hold the card (a blank gap until the next question, still there with
// the folded steps opened).
test('a first question in a new chat leaves no room above it, folded or opened', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await fxFor(page, undefined).seed({ scenario: 'Normal', demo: { ambient: 'Always' } })
  await page.goto('/?demo#/chats/new')
  await page.getByRole('textbox', { name: 'Message Inhouse' }).fill(QUESTION)
  await page.locator('[data-composer] [data-composer-send]').click()
  await expect(log(page).locator('[data-steps-label]')).toHaveText('Worked for 9s', { timeout: 20_000 })
  const padTop = () => log(page).evaluate(el => (el as HTMLElement).style.paddingTop)
  expect(await padTop()).toBe('')
  await log(page).locator('[data-steps] > button').click()
  await expect(log(page).locator('[data-fold-note]')).toHaveCount(3)
  expect(await padTop()).toBe('')
})

// A note just before a code mode call (the demo's chart turn: an orders read, then "Plain JS, no type annotations." and
// a script) is about the agent's code, not for the person: it draws in the live steps row from the start, as it ends up
// once folded, and never as a bubble; the opened row shows the script's step, not the note. It would fail if: the note
// drew as a bubble for any frame; the steps row wasn't there while the turn was live; or the opened row showed the note.
test('a note just before a code mode call is in the steps row from the start, never a bubble', async ({ page }) => {
  const NOTE = 'Plain JS, no type annotations.'
  await page.setViewportSize({ width: 1440, height: 900 })
  await fxFor(page, undefined).seed({ scenario: 'Normal', demo: { ambient: 'Always' } })
  await page.goto('/?demo#/chats/new')
  await page.evaluate(note => {
    const w = window as unknown as { __seen: { bubble: boolean; rowLive: boolean } }
    w.__seen = { bubble: false, rowLive: false }
    new MutationObserver(() => {
      if ([...document.querySelectorAll('[data-note]')].some(el => el.textContent?.includes(note))) w.__seen.bubble = true
      if (document.querySelector('[data-steps][data-folded]') && document.querySelector('[data-thinking]')) w.__seen.rowLive = true
    }).observe(document.body, { subtree: true, childList: true, characterData: true })
  }, NOTE)
  await page.getByRole('textbox', { name: 'Message Inhouse' }).fill('Show me a chart of revenue by channel')
  await page.locator('[data-composer] [data-composer-send]').click()
  await expect(log(page).locator('[data-answer-card]').last()).toContainText("Here's revenue by channel", { timeout: 20_000 })
  const seen = await page.evaluate(() => (window as unknown as { __seen: { bubble: boolean; rowLive: boolean } }).__seen)
  expect(seen.bubble, 'the note never drew as a bubble').toBe(false)
  expect(seen.rowLive, 'the steps row held it while the turn was live').toBe(true)
  const row = log(page).locator('[data-steps][data-folded]').last()
  await row.locator('> button').click()
  await expect(row.locator('[data-fold-notes]')).toContainText('Worked through your data')
  await expect(row).not.toContainText(NOTE)
})

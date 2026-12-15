// The live turn, frame by frame (the Chat flow milestone): the working line's clock, the answer's card from its first word,
// and the line through a question and its answer. Every animation frame is sampled in the page, so a one-frame gap or
// jump can't slip between two checks. It would fail if:
//  - the clock beside the line went missing on a frame of the line from its first second on, or counted back, or started
//    again at a new step (it counts the task, not the step);
//  - the answer drew in a note's look and changed to the card at the end: its box (fill, border, corners, padding) must
//    be the same on every frame from its first word to the end;
//  - a question left the thread without a word while it waited, or the line went blank between the click on an answer
//    and the reply the answer resumes; or the click changed nothing on its own frame;
//  - the clock started again when the answer resumed the chat.
import { expect, fxFor, test } from './support/fx.js'
import type { Page } from '@playwright/test'

// Off-script (no tool answers it): steps, then the answer's words as they are written (chat-writing.spec.ts).
const QUESTION = 'What is the weather like in Lisbon right now, and would light rain change how many people stop at an outdoor pop-up stand near the river?'
// The demo agent's own question in a chat (mock-chat-question.ts, chat-fold.spec.ts), and the reply the answer resumes
// (actions.json).
const ASK = 'Before you post the stock summary, ask me where it goes.'
const REPLY = "Got it. I'll keep the stock summary here in this task."

type Frame = {
  t: number
  /** The line's words, without its clock; null with no line. */
  line: string | null
  /** The clock's seconds beside the line, null when it shows none. */
  secs: number | null
  /** The newest text box in the log: a number per element, its look and its words (spaces collapsed). */
  box: { el: number; look: string; text: string } | null
  chosen: boolean
  reply: boolean
}
/** `clickedAt`: how many frames were sampled before the click on an answer (the next one is drawn after it). */
type Probe = { frames: Frame[]; sentAt: number | null; clickedAt: number | null; finalEl: number | null; done: boolean }

const log = (page: Page) => page.getByRole('log', { name: 'Conversation' })
const probe = (page: Page) => page.evaluate(() => (window as unknown as { __probe: Probe }).__probe)

/** Starts the sampler; it stops once `[data-probe-stop]` is set on the body, a few frames later. */
async function startProbe(page: Page, reply: string) {
  await page.evaluate(({ reply }) => {
    const w = window as unknown as { __probe: Probe }
    w.__probe = { frames: [], sentAt: null, clickedAt: null, finalEl: null, done: false }
    const ids = new WeakMap<Element, number>()
    let next = 0
    const idOf = (el: Element) => { if (!ids.has(el)) ids.set(el, ++next); return ids.get(el)! }
    // The click's time, before React handles it: the frame after it must already show what it did.
    document.addEventListener('click', e => {
      const b = (e.target as Element).closest('button')
      if (b?.matches('[data-composer-send]')) w.__probe.sentAt = performance.now()
      if (b?.closest('[data-composer-question]')) w.__probe.clickedAt = w.__probe.frames.length
    }, { capture: true })
    let stopAt: number | null = null
    const tick = (t: number) => {
      // Before the send opens the chat there is no thread yet.
      const logEl = document.querySelector('[role="log"]') ?? document.createDocumentFragment()
      const line = logEl.querySelector('[data-thinking]')
      const clock = line?.querySelector('[data-elapsed]')?.textContent ?? null
      const texts = logEl.querySelectorAll<HTMLElement>('[data-live-words], [data-note], [data-answer-card]')
      const newest = texts.length ? texts[texts.length - 1]! : null
      const s = newest ? getComputedStyle(newest) : null
      w.__probe.frames.push({
        t,
        line: line?.querySelector('[data-slot=trace-title]')?.textContent ?? null,
        secs: clock === null ? null : Number(/(\d+)s$/.exec(clock)?.[1] ?? NaN) + 60 * Number(/(\d+)m/.exec(clock)?.[1] ?? 0),
        box: newest && s ? { el: idOf(newest), look: [s.backgroundColor, s.borderTopColor, s.borderTopLeftRadius, s.paddingTop, s.paddingBottom].join(' '), text: (newest.textContent ?? '').replace(/\s+/g, ' ').trim() } : null,
        chosen: !!document.querySelector('[data-composer-question] [data-chosen]'),
        reply: !!logEl.textContent?.includes(reply),
      })
      if (stopAt === null && document.body.hasAttribute('data-probe-stop')) stopAt = t
      if (stopAt !== null && t - stopAt > 300) {
        const final = [...logEl.querySelectorAll('[data-answer-card]')].at(-1)
        w.__probe.finalEl = final ? idOf(final) : null
        w.__probe.done = true
        return
      }
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }, { reply })
}

async function stopProbe(page: Page) {
  await page.evaluate(() => document.body.setAttribute('data-probe-stop', ''))
  await expect.poll(async () => (await probe(page)).done).toBe(true)
  return probe(page)
}

/** Frames where the line shows its clock: its seconds never go back. */
function countsUp(frames: Frame[]) {
  const secs = frames.flatMap(f => (f.secs === null ? [] : [f.secs]))
  for (let i = 1; i < secs.length; i++) expect(secs[i]!, `the clock went from ${secs[i - 1]}s to ${secs[i]}s`).toBeGreaterThanOrEqual(secs[i - 1]!)
  return secs
}

test('the clock counts the task on every frame of the line, and the answer is in its card from its first word', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await fxFor(page, undefined).seed({ scenario: 'Normal', demo: { ambient: 'Always' } })
  await page.goto('/?demo#/chats/new')
  const field = page.getByRole('textbox', { name: 'Message Inhouse' })
  await expect(field).toBeVisible()
  await startProbe(page, REPLY)
  await field.fill(QUESTION)
  await page.locator('[data-composer] [data-composer-send]').click()
  // The demo answers an off-script question by saying what it can read (chat-writing.spec.ts).
  await expect(log(page).locator('[data-answer-card]').last()).toContainText("can't answer that from your tools yet", { timeout: 20_000 })
  await expect(log(page)).not.toHaveAttribute('aria-busy', 'true')
  const p = await stopProbe(page)

  // The clock: on every frame of the line from 1.2 s after Send (its first whole second, and a frame to draw it), and
  // through each new step without starting again.
  const lineFrames = p.frames.filter(f => f.line !== null && f.t - p.sentAt! >= 1200)
  expect(lineFrames.length, 'the line showed past its first second').toBeGreaterThan(10)
  expect(lineFrames.filter(f => f.secs === null).map(f => `${Math.round(f.t - p.sentAt!)}ms ${f.line}`), 'line frames with no clock').toEqual([])
  const secs = countsUp(p.frames)
  expect(new Set(p.frames.filter(f => f.secs !== null).map(f => f.line)).size, 'the clock ran through more than one state').toBeGreaterThan(1)
  expect(Math.max(...secs)).toBeGreaterThanOrEqual(2)

  // The answer's box: the same look on every frame it is the newest text, from its first word to the end.
  expect(p.finalEl).not.toBeNull()
  const looks = p.frames.filter(f => f.box?.el === p.finalEl).map(f => f.box!.look)
  expect(looks.length, 'the answer was sampled while it was written').toBeGreaterThan(5)
  expect([...new Set(looks)], 'the answer\'s box changed while it was written or as it finished').toHaveLength(1)
})

test('a question waits with a line under it; the answer moves the line on its own frame, through to the reply, with one clock', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await fxFor(page, undefined).seed({ scenario: 'Normal' })
  await page.goto('/?demo#/chats/new')
  const field = page.getByRole('textbox', { name: 'Message Inhouse' })
  await expect(field).toBeVisible()
  await startProbe(page, REPLY)
  await field.fill(ASK)
  await page.locator('[data-composer] [data-composer-send]').click()
  const question = page.locator('[data-composer] [data-composer-question]')
  await expect(question.getByRole('button', { name: 'Keep it in this task', exact: true })).toBeVisible({ timeout: 20_000 })
  // While it waits on the person: a calm line under the turn, the clock still counting.
  const line = log(page).locator('[data-thinking]')
  await expect(line).toHaveAttribute('data-status', 'waiting')
  await expect(line.locator('[data-slot=trace-title]')).toHaveText('Waiting for your answer')
  await question.getByRole('button', { name: 'Keep it in this task', exact: true }).click()
  await expect(log(page).getByText(REPLY)).toBeVisible({ timeout: 20_000 })
  await expect(line).toHaveCount(0)
  const p = await stopProbe(page)

  // The click's own frame already shows it: the line moved on from waiting.
  expect(p.clickedAt).not.toBeNull()
  const after = p.frames.slice(p.clickedAt!)
  const clickT = after[0]!.t
  const first = after[0]!
  expect(first.line !== null && first.line !== 'Waiting for your answer', JSON.stringify(first)).toBe(true)
  // From the click to the whole reply, on every frame the line or the reply's own words as they are written: the newest
  // text box holds the start of the reply. Its words count whether they are live or stored: as the last live words come
  // the stored part takes their place, and its reveal shows the last of them a tick later.
  const until = after.findIndex(f => f.reply)
  expect(until, 'the reply showed').toBeGreaterThan(0)
  const replyWords = (f: Frame) => f.box !== null && f.box.text !== '' && REPLY.startsWith(f.box.text)
  const blank = after.slice(0, until).filter(f => f.line === null && !replyWords(f)).map(f => `${Math.round(f.t - clickT)}ms ${JSON.stringify(f.box?.text ?? null)}`)
  expect(blank, 'frames after the click with neither the line nor the reply\'s words').toEqual([])
  // One clock from the message to the reply: through the wait and the resumed turn, never back.
  countsUp(p.frames.filter(f => f.t > p.sentAt!))
})

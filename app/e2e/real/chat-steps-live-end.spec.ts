// A plain answer ending live, on the test build: its turn sent no steps while it ran (no tool), so the steps row has none
// it saw and no stored summary. The row must still show the moment the turn ends ("Worked"), its time filled in once the
// trace (route 33) arrives, and the answer must not move: whether the turn ended done, or the person stopped it (or it
// was interrupted) after its words came. The build has no container turns, so the test plays the
// server's part (route 29 and the socket, as chat-files-reload.spec.ts does), and holds every trace read until it has
// sampled the frames after the end. The page, the client, the store and the screen are the real ones.
// It would fail if:
//  - the row is missing in a frame after the turn ended, or shows only once the trace is read (it popped in and pushed
//    the answer down);
//  - the answer card moves inside its row at any frame from the turn's end until the time is filled in.
import type { Route, WebSocketRoute } from '@playwright/test'
import { expect, test } from '../support/test-build/index.js'
import { open, signInAs } from '../support/clients/real.js'
import { createChat } from '../api/chat-kit.ts'
import { actor } from '../api/kit.ts'
import { SOCKET_PING } from '../../shared/contract/keys.ts'

const RUN = 'r_Plainendaaaaaaaaaaaaaa'
const TURN = 't_Plainendaaaaaaaaaaaaaa'
const AT = { iso: '2026-12-11T10:00:00.000Z', ms: Date.UTC(2026, 11, 11, 10, 0, 0) }
const QUESTION = 'What is our return window?'
const ANSWER = 'Thirty days from delivery, for any unworn item.'
/** What route 33 sends for it: the model's one call, no tool. */
const TRACE = {
  id: TURN, title: QUESTION, durationMs: 4_200, cost: { minor: 1, currency: 'USD' }, tokens: '1.2k',
  steps: [
    { label: 'Inhouse agent', kind: 'root', startMs: 0, endMs: 4_200, depth: 0, detail: '1 question' },
    { label: 'claude-sonnet-5-6', kind: 'model', startMs: 100, endMs: 4_100, depth: 1, detail: '1100 in · 100 out' },
  ],
}

interface Frame { steps: boolean; label: string; offset: number }

for (const outcome of ['done', 'stopped', 'interrupted'] as const) test(`a plain answer shows its steps row the moment its turn ends (${outcome}), and the answer never moves`, async ({ page, context, request }) => {
  const chatId = await createChat(request, actor('memberA'), undefined, `Plain answer, ${outcome}`)
  await page.route(`**/api/chats/${chatId}/turns`, route => (route.request().method() === 'POST'
    ? route.fulfill({ json: { runId: RUN, turnId: TURN, messageId: `${TURN}.u`, position: 'starting' } })
    : route.fallback()))
  // Every trace read held until the test lets it through.
  const held: Route[] = []
  let released = false
  await page.route('**/api/traces/**', async route => { if (released) await route.fulfill({ json: TRACE }); else held.push(route) })
  let socket: WebSocketRoute | null = null
  let attachedRun: (() => void) | null = null
  const attached = new Promise<void>(resolve => { attachedRun = resolve })
  await page.routeWebSocket(/\/api\/socket/, ws => {
    socket = ws
    ws.onMessage(raw => {
      // The client's heartbeat is a bare word, not a JSON message: a slow test sees one every 25 s.
      if (String(raw) === SOCKET_PING) return
      const m = JSON.parse(String(raw)) as { type: string; runId?: string }
      if (m.type === 'attach' && m.runId === RUN) { ws.send(JSON.stringify({ type: 'attached', runId: RUN, lastSeq: 0 })); attachedRun?.() }
    })
  })
  let seq = 0
  const frame = (event: Record<string, unknown>) => socket!.send(JSON.stringify({ type: 'frame', frame: { v: 1, chatId, runId: RUN, seq: ++seq, at: AT, event } }))

  await signInAs(context, 'dana')
  await open(page, 'dana', `#/chats/${chatId}`)
  // Every frame from the answer card's first one: whether the steps row is there, its words, and where the card sits in
  // its row (the row's own top, so the thread scrolling doesn't count).
  await page.evaluate(() => {
    const frames: Frame[] = []
    Object.assign(window, { endFrames: frames })
    const sample = () => {
      const card = document.querySelector('[data-answer] [data-answer-card]')
      const row = card?.closest('[data-answer]')
      if (card && row) {
        frames.push({
          steps: row.querySelector('[data-steps]') !== null, label: row.querySelector('[data-steps-label]')?.textContent ?? '',
          offset: card.getBoundingClientRect().top - row.getBoundingClientRect().top,
        })
      }
      requestAnimationFrame(sample)
    }
    requestAnimationFrame(sample)
  })
  const composer = page.locator('[data-composer]')
  await composer.getByRole('textbox').fill(QUESTION)
  await composer.locator('[data-composer-send]').click()
  await attached
  frame({ type: 'run.started', runId: RUN, chatId })
  frame({ type: 'turn.queued', turnId: TURN, messageId: `${TURN}.u`, text: QUESTION, attachments: [], priority: 'next', by: 'm_dana' })
  frame({ type: 'turn.started', turnId: TURN, model: 'sonnet' })
  frame({ type: 'part', turnId: TURN, messageId: `${TURN}.0`, part: { type: 'text', text: ANSWER }, model: 'sonnet', at: AT })
  frame({ type: 'turn.finished', turnId: TURN, outcome })
  frame({ type: 'run.finished', runId: RUN, turns: 1, durationMs: 4200, cost: { minor: 1, currency: 'USD' } })

  const log = page.getByRole('log', { name: 'Conversation' })
  await expect(log.locator('[data-answer-card]').getByText(ANSWER)).toBeVisible()
  const label = log.locator('[data-answer] [data-steps-label]')
  await expect(label, 'the row is there before its trace is read').toHaveText('Worked')
  await expect.poll(() => held.length, 'the row asked for its trace').toBeGreaterThan(0)
  // Some frames with the trace still held, then let it through.
  await page.evaluate(() => new Promise(r => { let n = 10; const tick = () => (--n === 0 ? r(null) : requestAnimationFrame(tick)); requestAnimationFrame(tick) }))
  released = true
  for (const r of held) await r.fulfill({ json: TRACE })
  await expect(label).toHaveText('Worked for 4s')
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))

  const frames = await page.evaluate(() => (window as unknown as { endFrames: Frame[] }).endFrames)
  expect(frames.length, 'frames with the answer card were sampled').toBeGreaterThan(10)
  expect(frames.filter(f => !f.steps), 'every frame from the turn\'s end has the steps row').toEqual([])
  expect([...new Set(frames.map(f => f.label))], 'the row says "Worked", then its time').toEqual(['Worked', 'Worked for 4s'])
  const shifts = frames.map(f => f.offset - frames[0]!.offset).filter(d => d !== 0)
  expect(shifts, 'the answer card never moves in its row (0 px)').toEqual([])
})

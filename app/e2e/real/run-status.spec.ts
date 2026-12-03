// The chat's status line and composer through one turn on the test build (U-01: W1, W6, W7 and the dead Stop). The build
// has no container turns, so the test plays the server's part: it answers the send (route 29) and holds the socket
// (route 34) with Playwright's `routeWebSocket`, sending each frame when it chooses. The page, the client's socket, its
// reducer and the screen are the real ones. It would fail if: the run's own first message showed as a queued chip, or the
// dock moved while the turn was placed (W1); the line said "Reading your question" or any word no event sent (W6); the
// line stayed once the answer's words showed (W7); or after `turn.finished`, with `run.finished` still held, the composer
// still offered Stop or the sidebar row still said "Answering now" (the dead Stop).
import type { WebSocketRoute } from '@playwright/test'
import { expect, test } from '../support/test-build/index.js'
import { open, signInAs } from '../support/clients/real.js'
import { createChat } from '../api/chat-kit.ts'
import { actor } from '../api/kit.ts'

const RUN = 'r_Statusaaaaaaaaaaaaaaaa'
const TURN = 't_Statusaaaaaaaaaaaaaaaa'
const AT = { iso: '2026-12-03T10:00:00.000Z', ms: Date.UTC(2026, 11, 3, 10, 0, 0) }

test('the line comes only from events and goes with the answer; the composer is back at turn.finished', async ({ page, context, request }) => {
  const chatId = await createChat(request, actor('memberA'), undefined, 'Status line')
  await page.route(`**/api/chats/${chatId}/turns`, route => (route.request().method() === 'POST'
    ? route.fulfill({ json: { runId: RUN, turnId: TURN, messageId: `${TURN}.u`, position: 'starting' } })
    : route.fallback()))
  let socket: WebSocketRoute | null = null
  let attachedRun: (() => void) | null = null
  const attached = new Promise<void>(resolve => { attachedRun = resolve })
  await page.routeWebSocket(/\/api\/socket/, ws => {
    socket = ws
    ws.onMessage(raw => {
      const m = JSON.parse(String(raw)) as { type: string; runId?: string }
      if (m.type === 'attach' && m.runId === RUN) { ws.send(JSON.stringify({ type: 'attached', runId: RUN, lastSeq: 0 })); attachedRun?.() }
    })
  })
  let seq = 0
  const frame = (event: Record<string, unknown>) => socket!.send(JSON.stringify({ type: 'frame', frame: { v: 1, chatId, runId: RUN, seq: ++seq, at: AT, event } }))

  await signInAs(context, 'dana')
  await open(page, 'dana', `#/chats/${chatId}`)
  const log = page.getByRole('log', { name: 'Conversation' })
  const line = page.locator('[data-thinking]')
  const composer = page.locator('[data-composer]')
  const field = composer.getByRole('textbox')
  await field.fill('How many orders shipped today?')
  await field.press('Enter')
  await attached

  frame({ type: 'run.started', runId: RUN, chatId })
  frame({ type: 'turn.queued', turnId: TURN, messageId: `${TURN}.u`, text: 'How many orders shipped today?', attachments: [], priority: 'next', by: 'm_dana' })
  // Placed, not started: no chip, the question once, the mark and "Thinking…", Stop.
  await expect(line).toHaveText('Thinking…')
  await expect(page.locator('[data-queued]')).toHaveCount(0)
  await expect(log.getByText('How many orders shipped today?')).toHaveCount(1)
  await expect(composer.getByRole('button', { name: 'Stop' })).toBeVisible()
  const dock = await page.locator('[data-bottom-dock]').boundingBox()

  frame({ type: 'turn.started', turnId: TURN, model: 'sonnet' })
  await expect(line).toHaveText('Thinking…')
  expect(await page.locator('[data-bottom-dock]').boundingBox(), 'the dock never moved while the turn was placed').toEqual(dock)

  frame({ type: 'step', turnId: TURN, stepId: `${TURN}.s0`, label: 'Searching memory', tool: 'mcp__inhouse__memory_search' })
  await expect(line).toHaveText('Searching memory')

  frame({ type: 'part', turnId: TURN, messageId: `${TURN}.0`, part: { type: 'text', text: 'Twelve orders shipped today.' }, model: 'sonnet', at: AT })
  await expect(log.getByText('Twelve orders shipped today.')).toBeVisible()
  await expect(line, 'the line goes once the answer shows').toHaveCount(0)

  frame({ type: 'turn.finished', turnId: TURN, outcome: 'done' })
  // run.finished is held: the runner is still releasing. The person is already back in charge.
  await expect(composer.getByRole('button', { name: 'Stop' })).toHaveCount(0)
  await expect(composer.locator('[data-composer-send]')).toHaveAttribute('aria-label', 'Send')
  await expect(page.locator('#sidebar').getByText('Answering now')).toHaveCount(0)
  await expect(page.getByText('Reading your question')).toHaveCount(0)

  frame({ type: 'run.finished', runId: RUN, turns: 1, durationMs: 1000, cost: { minor: 0, currency: 'USD' } })
  await expect(line).toHaveCount(0)
})

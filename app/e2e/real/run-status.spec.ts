// The chat's status line and composer through one turn on the test build (U-01: W1, W6, W7 and the dead Stop). The build
// has no container turns, so the test plays the server's part: it answers the send (route 29) and holds the socket
// (route 34) with Playwright's `routeWebSocket`, sending each frame when it chooses. The page, the client's socket, its
// reducer and the screen are the real ones. It would fail if: the run's own first message showed as a queued chip, or the
// dock moved while the turn was placed; the line said "Reading your question" or any word no event sent; the
// line stayed once the answer's words showed, or live words held a link or loaded a picture, or stayed by their stored
// part; or after `turn.finished`, with `run.finished` still held, the composer
// still offered Stop or the sidebar row still said "Working now" (the dead Stop).
import type { WebSocketRoute } from '@playwright/test'
import { expect, test } from '../support/test-build/index.js'
import { open, signInAs } from '../support/clients/real.js'
import { createChat } from '../api/chat-kit.ts'
import { actor } from '../api/kit.ts'
import { SOCKET_PING } from '../../shared/contract/keys.ts'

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
      // The client's heartbeat is a bare word, not a JSON message: a slow test sees one every 25 s.
      if (String(raw) === SOCKET_PING) return
      const m = JSON.parse(String(raw)) as { type: string; runId?: string }
      if (m.type === 'attach' && m.runId === RUN) { ws.send(JSON.stringify({ type: 'attached', runId: RUN, lastSeq: 0 })); attachedRun?.() }
    })
  })
  let seq = 0
  const frame = (event: Record<string, unknown>) => socket!.send(JSON.stringify({ type: 'frame', frame: { v: 1, chatId, runId: RUN, seq: ++seq, at: AT, event } }))
  const live = (frames: Record<string, unknown>[]) => socket!.send(JSON.stringify({ type: 'live', runId: RUN, frames }))

  await signInAs(context, 'dana')
  await open(page, 'dana', `#/chats/${chatId}`)
  const log = page.getByRole('log', { name: 'Conversation' })
  const line = page.locator('[data-thinking]')
  // The line's words, without the task's clock beside them ("· 2s").
  const said = line.locator('[data-slot=trace-title]')
  const composer = page.locator('[data-composer]')
  const field = composer.getByRole('textbox')
  await field.fill('How many orders shipped today?')
  // Send, not Enter: at phone width Enter is a new line.
  await composer.locator('[data-composer-send]').click()
  await attached

  frame({ type: 'run.started', runId: RUN, chatId })
  frame({ type: 'turn.queued', turnId: TURN, messageId: `${TURN}.u`, text: 'How many orders shipped today?', attachments: [], priority: 'next', by: 'm_dana' })
  // Placed, not started: no chip, the question once, the waiting dots and "Getting started" (the server took the send), Stop.
  await expect(said).toHaveText('Getting started')
  await expect(line).toHaveAttribute('data-status', 'starting')
  await expect(line.locator('[data-mark=starting]')).toHaveCount(1)
  await expect(page.locator('[data-queued]')).toHaveCount(0)
  await expect(log.getByText('How many orders shipped today?')).toHaveCount(1)
  await expect(composer.getByRole('button', { name: 'Stop' })).toBeVisible()
  const dock = await page.locator('[data-bottom-dock]').boundingBox()

  frame({ type: 'turn.started', turnId: TURN, model: 'sonnet' })
  // Started, nothing of the run's own yet: still Getting started, never a word no event sent.
  await expect(said).toHaveText('Getting started')
  expect(await page.locator('[data-bottom-dock]').boundingBox(), 'the dock never moved while the turn was placed').toEqual(dock)
  live([{ kind: 'state', turnId: TURN, state: 'thinking' }])
  await expect(said).toHaveText('Thinking')
  await expect(line).toHaveAttribute('data-status', 'thinking')

  // A stored step is newer than the live state: its words take the line.
  frame({ type: 'step', turnId: TURN, stepId: `${TURN}.s0`, label: 'Searching memory', tool: 'mcp__inhouse__memory_search' })
  await expect(said).toHaveText('Checking what it remembers')
  await expect(line.locator('[data-mark=searching]')).toHaveCount(1)

  // The answer's words as they're written: Writing your answer, then the words in the line's place, inert (a link, an in-app link
  // and a picture stay text and nothing is loaded), until their stored part takes their place.
  const words = page.locator('[data-live-words]')
  const pictures: string[] = []
  await page.route('**/live-picture.png', route => { pictures.push(route.request().url()); return route.abort() })
  live([{ kind: 'state', turnId: TURN, state: 'writing' }])
  await expect(said).toHaveText('Writing your answer')
  await expect(line.locator('[data-mark=writing]')).toHaveCount(1)
  live([{ kind: 'text', turnId: TURN, block: 0, offset: 0, text: 'Twelve orders ' }])
  await expect(words).toHaveText('Twelve orders')
  await expect(line, 'the line goes once the answer\'s words show').toHaveCount(0)
  const more = 'shipped [today](https://example.com/) ([the list](#/library)) ![chart](/live-picture.png)'
  live([{ kind: 'text', turnId: TURN, block: 0, offset: 'Twelve orders '.length, text: more }])
  await expect(words).toContainText('shipped today (the list)')
  await expect(words.locator('a, img')).toHaveCount(0)
  expect(pictures, 'a live picture is never fetched').toEqual([])

  frame({ type: 'part', turnId: TURN, messageId: `${TURN}.0`, part: { type: 'text', text: 'Twelve orders shipped today.' }, model: 'sonnet', at: AT })
  await expect(log.getByText('Twelve orders shipped today.')).toBeVisible()
  await expect(words, 'the stored part takes the live words\' place').toHaveCount(0)
  await expect(line, 'the line stays gone once the answer shows').toHaveCount(0)

  frame({ type: 'turn.finished', turnId: TURN, outcome: 'done' })
  // run.finished is held: the runner is still releasing. The person is already back in charge.
  await expect(composer.getByRole('button', { name: 'Stop' })).toHaveCount(0)
  await expect(composer.locator('[data-composer-send]')).toHaveAttribute('aria-label', 'Send')
  await expect(page.locator('#sidebar').getByText('Working now')).toHaveCount(0)
  await expect(page.getByText('Reading your question')).toHaveCount(0)

  frame({ type: 'run.finished', runId: RUN, turns: 1, durationMs: 1000, cost: { minor: 0, currency: 'USD' } })
  await expect(line).toHaveCount(0)
})

// An image the agent saved shows under its answer, from the Library's own signed-in file route; the page's CSP
// stays as it is (the image is same-origin), and the chip below keeps Download.
const PNG_1PX = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const FILE = 'f_Chartaaaaaaaaaaaaaaaaa'

test('an image the agent saved shows inline under its answer, from the Library file route', async ({ page, context, request }) => {
  const chatId = await createChat(request, actor('memberA'), undefined, 'Chart')
  const RUN2 = 'r_Imageaaaaaaaaaaaaaaaaa'
  const TURN2 = 't_Imageaaaaaaaaaaaaaaaaa'
  await page.route(`**/api/chats/${chatId}/turns`, route => (route.request().method() === 'POST'
    ? route.fulfill({ json: { runId: RUN2, turnId: TURN2, messageId: `${TURN2}.u`, position: 'starting' } })
    : route.fallback()))
  const imageReads: string[] = []
  await page.route(`**/api/library/${FILE}/download`, route => { imageReads.push(route.request().url()); return route.fulfill({ status: 200, contentType: 'image/png', body: PNG_1PX }) })
  let socket: WebSocketRoute | null = null
  let attachedRun: (() => void) | null = null
  const attached = new Promise<void>(resolve => { attachedRun = resolve })
  await page.routeWebSocket(/\/api\/socket/, ws => {
    socket = ws
    ws.onMessage(raw => {
      // The client's heartbeat is a bare word, not a JSON message: a slow test sees one every 25 s.
      if (String(raw) === SOCKET_PING) return
      const m = JSON.parse(String(raw)) as { type: string; runId?: string }
      if (m.type === 'attach' && m.runId === RUN2) { ws.send(JSON.stringify({ type: 'attached', runId: RUN2, lastSeq: 0 })); attachedRun?.() }
    })
  })
  let seq = 0
  const frame = (event: Record<string, unknown>) => socket!.send(JSON.stringify({ type: 'frame', frame: { v: 1, chatId, runId: RUN2, seq: ++seq, at: AT, event } }))
  await signInAs(context, 'dana')
  await open(page, 'dana', `#/chats/${chatId}`)
  const composer = page.locator('[data-composer]')
  const field = composer.getByRole('textbox')
  await field.fill('Chart the refunds by product')
  // Send, not Enter: at phone width Enter is a new line.
  await composer.locator('[data-composer-send]').click()
  await attached
  frame({ type: 'run.started', runId: RUN2, chatId })
  frame({ type: 'turn.queued', turnId: TURN2, messageId: `${TURN2}.u`, text: 'Chart the refunds by product', attachments: [], priority: 'next', by: 'm_dana' })
  frame({ type: 'turn.started', turnId: TURN2, model: 'sonnet' })
  frame({ type: 'part', turnId: TURN2, messageId: `${TURN2}.0`, part: { type: 'text', text: 'Here is the chart.' }, model: 'sonnet', at: AT })
  frame({ type: 'file', turnId: TURN2, fileId: FILE, name: 'refunds.png', bytes: PNG_1PX.length, contentType: 'image/png' })
  frame({ type: 'turn.finished', turnId: TURN2, outcome: 'done' })
  frame({ type: 'run.finished', runId: RUN2, turns: 1, durationMs: 1000, cost: { minor: 0, currency: 'USD' } })
  const img = page.locator('[data-output-image]')
  await expect(img).toBeVisible()
  await expect(img).toHaveAttribute('alt', 'refunds.png')
  expect(await img.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBe(1)
  expect(new URL(imageReads[0]!).origin, 'same origin: no outside host').toBe(new URL(page.url()).origin)
  await expect(page.getByRole('button', { name: /Download refunds\.png/ })).toBeVisible()
})

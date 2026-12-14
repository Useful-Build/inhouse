// An answer's saved files after a page reload, on the test build. The build has no container turns, so the test plays the
// server's part for the live turn (route 29 and the socket, as run-status.spec.ts does) and, after the reload, for the
// stored turn: route 24 answers the chat as the server keeps it, its turn's messages and the files that turn saved
// (server/api/chats.test.ts proves the server's read). The page, the client, the store and the screen are the real ones.
// It would fail if: a reload lost the file chips or the inline picture; the chip no longer opened the side panel; or the
// panel opened by itself after the reload (only a live file of a turn this tab sent opens it).
import type { WebSocketRoute } from '@playwright/test'
import { expect, test } from '../support/test-build/index.js'
import { open, signInAs } from '../support/clients/real.js'
import { createChat } from '../api/chat-kit.ts'
import { actor } from '../api/kit.ts'
import { PAGE_CSP } from '../../shared/files/safe-markup.ts'
import { SOCKET_PING } from '../../shared/contract/keys.ts'

const RUN = 'r_Reloadfilesaaaaaaaaaaa'
const TURN = 't_Reloadfilesaaaaaaaaaaa'
const AT = { iso: '2026-12-03T10:00:00.000Z', ms: Date.UTC(2026, 11, 3, 10, 0, 0) }
const PNG_1PX = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const FILES = [
  { turnId: TURN, fileId: 'f_Reloadpageaaaaaaaaaaaa', name: 'board.html', bytes: 64, contentType: 'text/html' },
  { turnId: TURN, fileId: 'f_Reloadsheetaaaaaaaaaaa', name: 'week.csv', bytes: 22, contentType: 'text/csv' },
  { turnId: TURN, fileId: 'f_Reloadchartaaaaaaaaaaa', name: 'chart.png', bytes: PNG_1PX.length, contentType: 'image/png' },
]
const QUESTION = "Make a dashboard of this week's numbers"
const ANSWER = 'Here is the dashboard, with its numbers as a sheet.'

test('a reload keeps the files an answer saved: their chips, the picture, and the chip opens the panel, which never opens by itself', async ({ page, context, request }, info) => {
  test.skip(info.project.name === 'real-phone', 'The side panel is desktop only.')
  const chatId = await createChat(request, actor('memberA'), undefined, 'Files after a reload')
  await page.route(`**/api/chats/${chatId}/turns`, route => (route.request().method() === 'POST'
    ? route.fulfill({ json: { runId: RUN, turnId: TURN, messageId: `${TURN}.u`, position: 'starting' } })
    : route.fallback()))
  // What the server keeps once the turn is stored: route 24 with the turn's messages and the files it saved.
  let stored = false
  await page.route(`**/api/chats/${chatId}`, async route => {
    if (!stored || route.request().method() !== 'GET') return route.fallback()
    const real = await (await route.fetch()).json() as Record<string, unknown>
    return route.fulfill({ json: {
      ...real,
      messages: [
        { id: `${TURN}.0`, role: 'agent', part: { type: 'text', text: ANSWER }, trace: TURN, model: 'sonnet', turnId: TURN, runId: RUN, pos: 1, at: AT },
        { id: `${TURN}.u`, role: 'user', text: QUESTION, turnId: TURN, runId: RUN, pos: 0, at: AT },
      ],
      files: FILES,
      runs: [],
    } })
  })
  // With the preview's own CSP, as route 172 sends it (server/http.ts HTML_PREVIEW_HEADERS): the guard checks the frame too.
  await page.route(`**/api/library/${FILES[0]!.fileId}/preview`, route => route.fulfill({
    status: 200, contentType: 'text/html', body: '<!DOCTYPE html><h1>Weekly numbers</h1>',
    headers: { 'Content-Security-Policy': `${PAGE_CSP}; frame-ancestors 'self'; sandbox allow-scripts` },
  }))
  await page.route(`**/api/files/${FILES[1]!.fileId}`, route => route.fulfill({ status: 200, contentType: 'text/csv', body: 'Day,Orders\nMon,12\nTue,9\n' }))
  await page.route(`**/api/library/${FILES[2]!.fileId}/download`, route => route.fulfill({ status: 200, contentType: 'image/png', body: PNG_1PX }))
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
  const log = page.getByRole('log', { name: 'Conversation' })
  const composer = page.locator('[data-composer]')
  await composer.getByRole('textbox').fill(QUESTION)
  await composer.locator('[data-composer-send]').click()
  await attached
  frame({ type: 'run.started', runId: RUN, chatId })
  frame({ type: 'turn.queued', turnId: TURN, messageId: `${TURN}.u`, text: QUESTION, attachments: [], priority: 'next', by: 'm_dana' })
  frame({ type: 'turn.started', turnId: TURN, model: 'sonnet' })
  frame({ type: 'part', turnId: TURN, messageId: `${TURN}.0`, part: { type: 'text', text: ANSWER }, model: 'sonnet', at: AT })
  for (const f of FILES) frame({ type: 'file', ...f })
  frame({ type: 'turn.finished', turnId: TURN, outcome: 'done' })
  frame({ type: 'run.finished', runId: RUN, turns: 1, durationMs: 1000, cost: { minor: 0, currency: 'USD' } })
  // Live: the page this tab asked for opens beside the chat by itself, with every chip under the answer.
  const pagePanel = page.getByRole('region', { name: 'File: board.html' })
  await expect(pagePanel).toBeVisible()
  for (const f of FILES) await expect(log.getByRole('button', { name: `Download ${f.name}` })).toBeVisible()

  stored = true
  await page.reload()
  await expect(log.getByText(ANSWER)).toBeVisible()
  // The same chips and the picture, from the history alone; the panel stays shut.
  for (const f of FILES) await expect(log.getByRole('button', { name: `Download ${f.name}` })).toBeVisible()
  await expect(page.locator('[data-output-image]')).toHaveAttribute('alt', 'chart.png')
  await expect(log.getByRole('button', { name: 'Open board.html' })).toBeVisible()
  await expect(log.getByRole('button', { name: 'Open chart.png' }), 'a picture has no panel').toHaveCount(0)
  await expect(page.locator('[data-side-panel]'), 'a reload never opens the panel by itself').toHaveCount(0)
  // The chips open it, as they did live.
  await log.getByRole('button', { name: 'Open week.csv' }).click()
  const sheetPanel = page.getByRole('region', { name: 'File: week.csv' })
  await expect(sheetPanel.getByRole('cell', { name: 'Mon' })).toBeVisible()
  await log.getByRole('button', { name: 'Open board.html' }).click()
  await expect(pagePanel.frameLocator('iframe').getByRole('heading', { name: 'Weekly numbers' })).toBeVisible()
})

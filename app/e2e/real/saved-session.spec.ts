// The browser's saved session on the product (src/state/store-session.ts): a chat started from Today, its answer, a
// reload and another member. The build has no container turns, so the test plays the server's part for the turn (route
// 29 and the socket, as run-status.spec.ts does); the chat's create is the real one. The page, the client and the store
// are the real ones. It would fail if: the saved session held the question or the answer; a reload sent the chat's
// create again (the server has it); a draft typed in the chat was gone after a reload; or another member signing in on
// the same browser found the first one's draft (or their session still saved).
import type { Page, WebSocketRoute } from '@playwright/test'
import { expect, test } from '../support/test-build/index.js'
import { open, signInAs, storedSession } from '../support/clients/real.js'
import { sendFromToday } from '../support/today-ask.js'
import { SOCKET_PING } from '../../shared/contract/keys.ts'

const RUN = 'r_Savedsessionaaaaaaaaaa'
const TURN = 't_Savedsessionaaaaaaaaaa'
const AT = { iso: '2026-12-03T10:00:00.000Z', ms: Date.UTC(2026, 11, 3, 10, 0, 0) }
const ANSWER = 'Forty two parkas went out.'
const DRAFT = 'and by colour next'

const savedSession = async (page: Page) => JSON.parse(await storedSession(page) ?? 'null') as Record<string, unknown> | null

test('the saved session keeps no chat text, a reload creates nothing and keeps the draft, another member starts clean', async ({ page, context }, info) => {
  test.skip(info.project.name === 'real-phone', 'The sidebar is a drawer on a phone; the saved session is the same.')
  // Six words, so the chat's title is the question as typed; its own tag, as every run adds a chat on the same server.
  const QUESTION = `Count winter parkas sold, tag ${crypto.randomUUID().slice(0, 8)}`
  await page.route('**/api/chats/*/turns', route => (route.request().method() === 'POST'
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

  await signInAs(context, 'dana')
  await open(page, 'dana', '#/today')
  const composer = page.locator('[data-composer]')
  // Today stays and the chat starts in the background: it's opened from Recent tasks. Send, not Enter: at phone width
  // Enter is a new line.
  await sendFromToday(page, async () => {
    await composer.getByRole('textbox').fill(QUESTION)
    await composer.locator('[data-composer-send]').click()
  })
  const chatId = decodeURIComponent(new URL(page.url()).hash.replace('#/chats/', ''))
  await attached
  let seq = 0
  const frame = (event: Record<string, unknown>) => socket!.send(JSON.stringify({ type: 'frame', frame: { v: 1, chatId, runId: RUN, seq: ++seq, at: AT, event } }))
  frame({ type: 'run.started', runId: RUN, chatId })
  frame({ type: 'turn.queued', turnId: TURN, messageId: `${TURN}.u`, text: QUESTION, attachments: [], priority: 'next', by: 'm_dana' })
  frame({ type: 'turn.started', turnId: TURN, model: 'sonnet' })
  frame({ type: 'part', turnId: TURN, messageId: `${TURN}.0`, part: { type: 'text', text: ANSWER }, model: 'sonnet', at: AT })
  frame({ type: 'turn.finished', turnId: TURN, outcome: 'done' })
  frame({ type: 'run.finished', runId: RUN, turns: 1, durationMs: 1000, cost: { minor: 0, currency: 'USD' } })
  const log = page.getByRole('log', { name: 'Conversation' })
  await expect(log.getByText(ANSWER)).toBeVisible()

  // A draft in the chat after the answer: its save is one made with the question and the answer on screen.
  await composer.getByRole('textbox').fill(DRAFT)
  await expect.poll(async () => ((await savedSession(page))?.drafts as Record<string, { text: string }> | undefined)?.[chatId]?.text).toBe(DRAFT)
  const raw = await storedSession(page)
  expect(raw, 'the question is not saved').not.toContain('parkas sold')
  expect(raw, 'the answer is not saved').not.toContain(ANSWER)
  const first = await savedSession(page)
  expect(first?.started, 'no started chat is saved').toEqual([])
  expect(typeof first?.member, 'the session is the signed-in member\'s').toBe('string')

  // A reload: the chat is the server's, so nothing creates it again; the draft is back in its composer.
  const creates: string[] = []
  page.on('request', r => { if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/chats') creates.push(r.url()) })
  await page.reload()
  await expect(composer.getByRole('textbox')).toHaveValue(DRAFT)
  await expect(page.getByRole('group', { name: 'Recent tasks' }).getByText(QUESTION, { exact: true })).toBeVisible()
  expect(creates, 'a reload sends no create').toEqual([])

  // Another member signs in on this browser: the first one's session goes as their page loads, draft and all.
  await signInAs(context, 'leo')
  await page.evaluate(() => { location.hash = '#/today' })
  await page.reload()
  await expect(composer.getByRole('textbox')).toBeVisible()
  const next = await savedSession(page)
  expect(next?.member, 'the first member\'s session is gone').not.toBe(first?.member)
  expect(JSON.stringify(next), 'nothing of theirs is saved').not.toContain(DRAFT)
})

// Opening a chat on the test build: its newest page is read before the person asks for it where that can be known (the
// pointer resting on its row, the row taking keyboard focus, the newest chats once the page is idle), and as the app
// starts for the chat its address names, so the open paints from memory or from that one read. The page is real; the test
// answers route 24 for its own chats itself (Playwright's `page.route`, with words only this test knows) and holds every
// read after the first, so a click that needs the network for its words can't have them.
// It would fail if:
//  - nothing is read when the pointer rests on a row, or when the row takes keyboard focus, so the click reads the chat and
//    waits for the network (the words never show while the later reads are held);
//  - the open reads the chat again although its page is already in memory (more than one read of the chat in all);
//  - the page read ahead isn't the one shown (another chat's words, or none);
//  - the newest chats in Recent tasks aren't read once the list is in and the page is idle, with no pointer or key near them;
//  - a reload of a chat's address waits for the chat list before it reads the chat, or shows the new-task screen meanwhile;
//  - an answer shows as raw markdown because its page came in before the markdown renderer did.
import type { Page } from '@playwright/test'
import { createChat } from '../api/chat-kit.ts'
import { actor, call } from '../api/kit.ts'
import { open, signInAs } from '../support/clients/real.js'
import { expect, test } from '../support/test-build/index.js'

const dana = actor('memberA')
const TURN = 't_AAAAAAAAAAAAAAAAAAAAAA'
const RUN = 'r_AAAAAAAAAAAAAAAAAAAAAA'
// Every stored turn has its steps summary (route 24). Without one the thread draws the turn's steps row until its trace
// answers, and this made-up turn has no trace, so the row would go and move everything under it.
const STEPS = { count: 1, durationMs: 3000 }
const WORDS = 'words that only this test put in the chat'

// Count reads due to opening the chat alone. An approvals notice on the shared server can mark even a
// prefetched page stale (store-live.ts lateCards), so opening it rightly refreshes the words behind the scenes.
test.beforeEach(async ({ page }) => {
  await page.routeWebSocket(/\/api\/socket/, () => {})
})

/** A chat, and the page the test answers for it: the chat as the server has it, with one message of ours (and an answer, when given). */
async function chatWithWords(request: Parameters<typeof createChat>[0], words = WORDS, answer?: string | { type: 'memory'; rule: { key: string; rev: number; text: string } }, owner = dana): Promise<{ id: string; title: string; words: string; page: unknown }> {
  const title = `Read ahead ${Date.now().toString(36)}`
  const id = await createChat(request, owner, undefined, title)
  const real = await call(request, owner, 'GET', `/api/chats/${id}`)
  expect(real.status, real.text).toBe(200)
  const at = { iso: new Date(1_800_000_000_000).toISOString(), ms: 1_800_000_000_000 }
  const messages = [
    ...(answer === undefined ? [] : [{ id: `${TURN}.0`, role: 'agent', part: typeof answer === 'string' ? { type: 'text', text: answer } : answer, trace: TURN, model: 'sonnet', steps: STEPS, turnId: TURN, runId: RUN, pos: 1, at }]),
    { id: `${TURN}.u`, role: 'user', text: words, turnId: TURN, runId: RUN, pos: 0, at },
  ]
  return { id, title, words, page: { ...real.json, messages } }
}

/** Holds what `matches` names until `release`, then lets it through. Returns how many requests it held. */
async function holdRoute(page: Page, matches: (url: URL) => boolean) {
  let held = 0
  let release!: () => void
  const gate = new Promise<void>(r => { release = r })
  await page.route(matches, async route => {
    held++
    await gate
    await route.fallback()
  })
  return { held: () => held, release }
}

/** Answers the chat's first read with the page, and holds every later one until `release`. Returns how many reads were asked. */
async function answerOnce(page: Page, id: string, body: unknown) {
  let reads = 0
  let release!: () => void
  const held = new Promise<void>(r => { release = r })
  await page.route(`**/api/chats/${id}`, async route => {
    reads++
    if (reads === 1) { await route.fulfill({ json: body }); return }
    await held
    await route.fallback()
  })
  return { reads: () => reads, release }
}

for (const how of ['the pointer rests on its row', 'the row takes keyboard focus'] as const) {
  test(`a chat opened after ${how} paints from the page already read: no read of its own`, async ({ page, context, request }) => {
    const chat = await chatWithWords(request)
    await signInAs(context, 'dana')
    const served = await answerOnce(page, chat.id, chat.page)
    await open(page, 'dana', '#/today')
    const row = page.locator(`[data-chat-row="${chat.id}"] [data-chat-open]`)
    try {
      if (how === 'the pointer rests on its row') await row.hover()
      else await row.focus()
      await expect.poll(served.reads, 'the page was read ahead').toBe(1)
      await row.click()
      await expect(page.locator('[data-chat-msg]').filter({ hasText: WORDS })).toBeVisible()
      expect(served.reads(), 'opening it read nothing more').toBe(1)
    } finally { served.release() }
  })
}

test('once the list is in and the page is idle, the newest chats in Recent tasks are read with no pointer near them, and opening one reads nothing more', async ({ page, context, request }) => {
  // Made last, so they are the top of Recent tasks.
  const chats = []
  for (let n = 1; n <= 5; n++) chats.push(await chatWithWords(request, `${WORDS}, chat ${n}`))
  await signInAs(context, 'dana')
  const served = []
  for (const chat of chats) served.push(await answerOnce(page, chat.id, chat.page))
  await open(page, 'dana', '#/today')
  try {
    // Idle comes within the app's 4 s limit for it (App.tsx); the reads take a moment more.
    for (const [n, s] of served.entries()) await expect.poll(s.reads, { message: `chat ${n + 1} was read ahead`, timeout: 10_000 }).toBe(1)
    const last = chats.at(-1)!
    await page.locator(`[data-chat-row="${last.id}"] [data-chat-open]`).click()
    await expect(page.locator('[data-chat-msg]').filter({ hasText: last.words })).toBeVisible()
    expect(served.map(s => s.reads()), 'opening it read nothing more').toEqual([1, 1, 1, 1, 1])
  } finally { for (const s of served) s.release() }
})

test('loading a chat\'s address (a reload, a link) reads the chat while the chat list is still out, and shows it without the new-task screen', async ({ page, context, request }) => {
  const chat = await chatWithWords(request)
  await signInAs(context, 'dana')
  const served = await answerOnce(page, chat.id, chat.page)
  const list = await holdRoute(page, url => url.pathname === '/api/chats')
  try {
    await open(page, 'dana', `#/chats/${chat.id}`)
    await expect(page.locator('[data-chat-msg]').filter({ hasText: WORDS })).toBeVisible()
    expect(list.held(), 'the chat list was asked for and is still held').toBeGreaterThan(0)
    expect(served.reads(), 'the chat was read once').toBe(1)
    await expect(page.getByRole('heading', { name: 'What should we work on today?' })).toHaveCount(0)
  } finally { list.release(); served.release() }
})

test('loading a chat\'s address with the markdown renderer late: the answer never shows as raw markdown', async ({ page, context, request }) => {
  const chat = await chatWithWords(request, WORDS, 'Three things stand out:\n\n- **Ridge 30L**: 41 refunds.\n- **Kestrel**: 12.')
  await signInAs(context, 'dana')
  const served = await answerOnce(page, chat.id, chat.page)
  // Counts every time raw markdown is in the page, before it can paint (a mutation's callback runs before the next frame).
  await page.addInitScript(() => {
    const w = window as unknown as { rawMarkdown: number }
    w.rawMarkdown = 0
    new MutationObserver(() => { if (document.querySelector('[data-markdown-loading]')) w.rawMarkdown++ }).observe(document, { subtree: true, childList: true })
  })
  const renderer = await holdRoute(page, url => /\/assets\/renderer-[^/]*\.js$/.test(url.pathname))
  try {
    await open(page, 'dana', `#/chats/${chat.id}`)
    await expect.poll(served.reads, 'the chat was read').toBe(1)
    await expect.poll(renderer.held, 'the renderer was asked for and is held').toBeGreaterThan(0)
    // The page is in: the thread waits for the renderer with its loading state, not with the answer's raw text.
    await expect(page.locator('[data-chat-loading]')).toBeVisible()
  } finally { renderer.release(); served.release() }
  await expect(page.locator('[data-answer-card] strong').filter({ hasText: 'Ridge 30L' })).toBeVisible()
  expect(await page.evaluate(() => (window as unknown as { rawMarkdown: number }).rawMarkdown), 'raw markdown in the page').toBe(0)
})

test('the last message stays in place when an Admin’s waiting team rule loads', async ({ page, context, request }) => {
  const rule = { key: 'mem_AAAAAAAAAAAAAAAAAAAAAA', rev: 1, text: 'Restock on Fridays.' }
  const chat = await chatWithWords(request, 'Stock by supplier\n'.repeat(80), { type: 'memory', rule }, actor('admin'))
  await signInAs(context, 'admin')
  await page.route(`**/api/chats/${chat.id}`, route => route.fulfill({ json: chat.page }))
  const path = `/api/memory/brand/${rule.key}/proposals/1`
  await page.route(`**${path}`, route => route.fulfill({ json: {
    state: 'waiting', now: { ...rule, source: 'Sam', scope: 'brand', kind: 'memory', waiting: true },
  } }))
  const read = await holdRoute(page, url => url.pathname === path)
  const card = page.locator('[data-rule-card]')
  const position = () => card.evaluate(async el => {
    await document.fonts.ready
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    const { top, bottom } = el.getBoundingClientRect()
    return { top, bottom }
  })
  let before
  try {
    await open(page, 'admin', `#/chats/${chat.id}`)
    await expect(card).toHaveAttribute('data-rule-card', 'loading')
    await expect(card).toBeInViewport()
    before = await position()
  } finally { read.release() }
  await expect(card).toHaveAttribute('data-rule-card', 'waiting')
  await expect(card.getByRole('button', { name: /Approve/ })).toBeEnabled()
  await expect.poll(position).toEqual(before)
})

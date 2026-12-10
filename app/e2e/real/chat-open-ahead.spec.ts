// Opening a chat from the sidebar on the test build: the chat's newest page is read when the pointer rests on its row (or
// the row takes keyboard focus), so the click paints from memory. The page is real; the test answers route 24 for one chat
// itself (Playwright's `page.route`, with words only this test knows) and holds every read after the first, so a click that
// needs the network for its words can't have them.
// It would fail if:
//  - nothing is read when the pointer rests on a row, or when the row takes keyboard focus, so the click reads the chat and
//    waits for the network (the words never show while the later reads are held);
//  - the open reads the chat again although its page is already in memory (more than one read of the chat in all);
//  - the page read ahead isn't the one shown (another chat's words, or none).
import type { Page } from '@playwright/test'
import { createChat } from '../api/chat-kit.ts'
import { actor, call } from '../api/kit.ts'
import { open, signInAs } from '../support/clients/real.js'
import { expect, test } from '../support/test-build/index.js'

const dana = actor('memberA')
const TURN = 't_AAAAAAAAAAAAAAAAAAAAAA'
const RUN = 'r_AAAAAAAAAAAAAAAAAAAAAA'
const WORDS = 'words that only this test put in the chat'

/** A chat of dana's, and the page the test answers for it: the chat as the server has it, with one message of ours. */
async function chatWithWords(request: Parameters<typeof createChat>[0]): Promise<{ id: string; title: string; page: unknown }> {
  const title = `Read ahead ${Date.now().toString(36)}`
  const id = await createChat(request, dana, undefined, title)
  const real = await call(request, dana, 'GET', `/api/chats/${id}`)
  expect(real.status, real.text).toBe(200)
  const at = { iso: new Date(1_800_000_000_000).toISOString(), ms: 1_800_000_000_000 }
  return { id, title, page: { ...real.json, messages: [{ id: `${TURN}.u`, role: 'user', text: WORDS, turnId: TURN, runId: RUN, pos: 0, at }] } }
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

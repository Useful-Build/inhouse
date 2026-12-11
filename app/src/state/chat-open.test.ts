// Opening a chat and sending into a new one, on the real client over a fake server. Ways it could fail, written first:
//  - the first question of a new chat waits for the chat's save before it shows (the person looks at an empty screen for
//    the length of a round trip), or its turn waits for that save before it leaves (the answer starts a round trip later);
//  - a chat whose row the pointer rested on reads its page again when it opens, or the open waits for a read of its own,
//    instead of painting from the page already read;
//  - the page read ahead is kept for the next person on the same tab;
//  - a chat opens with a read more than its one page, or "Show earlier messages" asks for more than the one earlier page
//    (count guards: the numbers are pinned in the tests that name them).
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { SocketLike } from '../agent/http/stream/socket'
import { chatRow, reads, server } from '../agent/http/testing/fake-server'
import { countGuard } from '../../shared/testing/count-guard'

const FILE = 'src/state/chat-open.test.ts'
const OPEN = 'when a chat opens in the browser'
const EARLIER = 'for each earlier page of a chat in the browser'
const RANDOM = 'AAAAAAAAAAAAAAAAAAAAAA'
const RUN = `r_${RANDOM}`
const TURN = `t_${RANDOM}`
const Q = 'scenario:hello a first question 4c1f'
const AT = { iso: new Date(1000).toISOString(), ms: 1000 }

beforeEach(() => {
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => { storage.set(k, v) }, removeItem: (k: string) => { storage.delete(k) } })
  vi.stubGlobal('window', { addEventListener: () => {} })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.doUnmock('@client') })

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise<void>(r => setTimeout(r, 0)) }

/** A socket that never opens: these tests follow no run. */
class IdleSocket implements SocketLike {
  onopen: (() => void) | null = null
  onmessage: ((e: { data: unknown }) => void) | null = null
  onclose: ((e: { code: number }) => void) | null = null
  send() {}
  close() {}
}

/** The server: what it was asked, in order, with the chat's save and a page read held back when the test says so. */
function backend(o: { chats?: string[] } = {}) {
  const asked: string[] = []
  const hold: { save: (() => void) | null; saving: Promise<void> | null } = { save: null, saving: null }
  const base = server(reads({ chats: (o.chats ?? []).map(id => chatRow(id)) }))
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input), 'http://x.test')
    const at = `${init?.method ?? 'GET'} ${decodeURIComponent(url.pathname)}${url.search}`
    const answer = (body: unknown) => new Response(JSON.stringify(body), { status: 200 })
    asked.push(at)
    if (at === 'POST /api/chats') {
      const c = JSON.parse(String(init?.body)) as { id: string; title: string }
      await hold.saving
      return answer(chatRow(c.id, { title: c.title }))
    }
    if (/^POST \/api\/chats\/[^/]+\/turns$/.test(at)) return answer({ runId: RUN, turnId: TURN, messageId: `${TURN}.u`, position: 'starting' })
    // The newest page says an earlier one is there; an earlier page is the first.
    const read = /^GET \/api\/chats\/([^/?]+)(\?cursor=.+)?$/.exec(at)
    if (read) {
      return answer({
        chat: chatRow(read[1]!), runs: [], files: [], nextCursor: read[2] === undefined ? 'cDE' : null,
        messages: [{ id: `${TURN}.u`, role: 'user', text: `stored words of ${read[1]}`, turnId: TURN, runId: RUN, pos: 0, at: AT }],
      })
    }
    return base.fetch(input, init)
  }
  return { fetch, asked, holdSave: () => { hold.saving = new Promise<void>(r => { hold.save = r }) }, releaseSave: () => hold.save?.() }
}

async function load(be: ReturnType<typeof backend>) {
  vi.resetModules()
  vi.doMock('@client', async () => {
    const { HttpAgent } = await import('../agent/http/client')
    const agent = new HttpAgent({ fetch: be.fetch, origin: '', openSocket: () => new IdleSocket() })
    return { default: { agent, demo: null, now: () => Date.now() } }
  })
  const store = await import('./store')
  const { agent } = await import('../agent')
  await (agent as unknown as { whenLoaded(): Promise<void> }).whenLoaded()
  await settle()
  return { store, agent, ui: () => store.useUi.getState() }
}

test("the first question of a new chat shows at once, and its turn leaves beside the chat's save, before the save answers", async () => {
  const be = backend()
  be.holdSave()
  const page = await load(be)
  page.ui().go('today')
  page.ui().patch({ todayDraft: Q })
  void page.ui().ask(Q, { fromComposer: true })
  await settle()
  const id = page.ui().chatId as string
  expect(be.asked.filter(a => a === 'POST /api/chats'), 'the save is out').toHaveLength(1)
  expect(page.ui().extras.map(m => (m.role === 'user' ? m.text : m.role)), 'the question is on screen').toEqual([Q])
  expect(Object.keys(page.ui().runs), 'and the chat is answering').toEqual([id])
  // The chat's run code loads with the first send (a dynamic import), so the turn is waited for, with the save still held.
  await vi.waitFor(() => expect(be.asked.filter(a => a.endsWith('/turns')), 'the turn is out while the save is still held').toEqual([`POST /api/chats/${id}/turns`]))
  be.releaseSave()
  await settle()
  expect(be.asked.filter(a => a === 'POST /api/chats' || a.endsWith('/turns')), 'each once').toEqual(['POST /api/chats', `POST /api/chats/${id}/turns`])
})

test('a chat the pointer rested on opens from the page already read: one read of it, none at the open, and no loading state', async () => {
  const id = 'c-rested'
  const be = backend({ chats: [id] })
  const page = await load(be)
  const reads = () => be.asked.filter(a => a === `GET /api/chats/${id}`).length
  page.ui().prefetchChat(id)
  await settle()
  expect(reads(), countGuard(OPEN, 'reads of the chat while the pointer rests on it', FILE)).toBe(1)
  page.ui().openChat(id)
  page.ui().loadHistory(id)
  expect(page.ui().history[id]).toMatchObject({ state: 'ready' })
  expect(page.ui().history[id]!.messages.map(m => (m as { text: string }).text)).toEqual([`stored words of ${id}`])
  await settle()
  expect(reads(), countGuard(OPEN, 'reads of the chat once it is opened after a hover', FILE)).toBe(1)
})

test('a chat opened with no hover first makes one request, its newest page, and nothing else', async () => {
  const id = 'c-cold'
  const be = backend({ chats: [id] })
  const page = await load(be)
  const before = be.asked.length
  page.ui().openChat(id)
  page.ui().loadHistory(id)
  await settle()
  expect(be.asked.slice(before), countGuard(OPEN, 'requests', FILE)).toEqual([`GET /api/chats/${id}`])
})

test('a page read ahead is gone when the person signs out', async () => {
  const id = 'c-rested'
  const be = backend({ chats: [id] })
  const page = await load(be)
  page.ui().prefetchChat(id)
  await settle()
  expect(Object.keys(page.ui().history)).toEqual([id])
  page.ui().dropKeptChats()
  expect(page.ui().history).toEqual({})
})

test('an earlier page of an open chat makes one request, that page, and nothing else', async () => {
  const id = 'c-earlier'
  const be = backend({ chats: [id] })
  const page = await load(be)
  page.ui().openChat(id)
  page.ui().loadHistory(id)
  await settle()
  const before = be.asked.length
  page.ui().loadHistory(id, true)
  await settle()
  expect(be.asked.slice(before), countGuard(EARLIER, 'requests', FILE)).toEqual([`GET /api/chats/${id}?cursor=cDE`])
  expect(page.ui().history[id]).toMatchObject({ state: 'ready', next: null })
})

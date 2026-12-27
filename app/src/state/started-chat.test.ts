// A question asked from Today, on the real client over a fake server and socket: the chat it starts is listed once. Ways
// this can fail, written first:
//  1. the chat shows twice in the lists (once as started here, once as the agent's own list now carries it);
//  2. the same, after a reload (the saved session lists it, and so does the server's first page);
//  3. a second chat is made on the server for the one question (a second create under a new id);
//  4. the reload creates the chat again (the product's server has it from its first create on), or the saved session
//     still lists it as started (the chat screen would treat a stored chat as new);
//  5. a reload before the server answered the create loses the chat, or the question asked in it;
//  6. a create that failed is never sent again: every Try again asks in a chat the server doesn't have;
//  7. deleted in another tab, it stays in the lists of the tab that started it until a reload;
//  8. a create that failed twice takes the chat off the list: the second try's own row passed for the server's;
//  9. the same after one refused create, when a rename waits behind it and is refused too: the row kept for the rename
//     passed for the server's.
// The ship spec S5 is the end-to-end proof of the same thing.
// Each step waits for the store to reach the state it checks, never for a count of timer turns: the send loads the chat
// code and the client's schemas on first use, and those imports take as long as the machine makes them.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { SocketLike } from '../agent/http/stream/socket'
import { chatRow, reads, server } from '../agent/http/testing/fake-server'
import { shortTitleOf } from './chat-title'

const RANDOM = 'AAAAAAAAAAAAAAAAAAAAAA'
const RUN = `r_${RANDOM}`
const TURN = `t_${RANDOM}`
const Q = 'scenario:hello an old question 07a7587e'
/** The chat's title: the question, with a capital first (chat-title.ts). */
const TITLE = 'Scenario:hello an old question 07a7587e'

let storage: Map<string, string>
/** The open page's `pagehide` listeners: a reload runs them first, as the browser does. */
let pagehide: (() => void)[]
beforeEach(() => {
  storage = new Map()
  pagehide = []
  vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => { storage.set(k, v) }, removeItem: (k: string) => { storage.delete(k) } })
  vi.stubGlobal('window', { addEventListener: (type: string, fn: () => void) => { if (type === 'pagehide') pagehide.push(fn) } })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.doUnmock('@client') })


const KEY = 'inhouse.ui.session.v1'
const saved = () => JSON.parse(storage.get(KEY) ?? 'null') as { started: { id: string }[]; queued: Record<string, { text: string }[]> } | null

/** The server: the chats it was asked to make, by id, and every create it was sent. `holdFirstCreate`: the first create
 *  never answers (the page leaves before it does) and makes nothing. */
function backend(o: { refuseTurns?: boolean; holdFirstCreate?: boolean; failFirstCreate?: boolean; failCreates?: number; failFirstTurn?: boolean } = {}) {
  let turns = 0
  const files: string[] = []
  const down = () => new Response(JSON.stringify({ error: { code: 'unavailable' } }), { status: 503 })
  const missing = () => new Response(JSON.stringify({ error: { code: 'not_found' } }), { status: 404 })
  const chats = new Map<string, { id: string; title: string }>()
  const creates: string[] = []
  /** Chats the server has that the list's first page doesn't hold. */
  const older = new Map<string, { id: string; title: string }>()
  const base = server(reads())
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input), 'http://x.test')
    const at = `${init?.method ?? 'GET'} ${decodeURIComponent(url.pathname)}${url.search}`
    const answer = (body: unknown) => new Response(JSON.stringify(body), { status: 200 })
    if (at === 'POST /api/chats') {
      const c = JSON.parse(String(init?.body)) as { id: string; title: string }
      creates.push(c.id)
      if (o.holdFirstCreate && creates.length === 1) return new Promise<Response>(() => {})
      if (creates.length <= (o.failCreates ?? (o.failFirstCreate ? 1 : 0))) return down()
      if (!chats.has(c.id)) chats.set(c.id, c)
      return answer(chatRow(c.id, { title: chats.get(c.id)!.title }))
    }
    if (at === 'GET /api/chats?limit=50') return answer({ items: [...chats.values()].map(c => chatRow(c.id, { title: c.title })), nextCursor: null })
    if (at === 'GET /api/runs/active') return answer({ runs: [] })
    // Route 24: a chat the server has, or a 404.
    const read = /^GET \/api\/chats\/([^/?]+)$/.exec(at)
    if (read) {
      const c = chats.get(read[1]!) ?? older.get(read[1]!)
      return c ? answer({ chat: chatRow(c.id, { title: c.title }), messages: [], files: [], nextCursor: null, runs: [] }) : missing()
    }
    if (o.refuseTurns && /^POST \/api\/chats\/[^/]+\/turns$/.test(at)) return new Response(JSON.stringify({ error: { code: 'unavailable', message: 'The agent is paused.' } }), { status: 503 })
    const renamed = /^PUT \/api\/chats\/([^/]+)\/title$/.exec(at)
    if (renamed && !chats.has(renamed[1]!)) return missing()
    const file = /^POST \/api\/chats\/([^/]+)\/attachments$/.exec(at)
    if (file) {
      if (!chats.has(file[1]!)) return missing()
      files.push(file[1]!)
      return answer({ fileId: `f_${RANDOM}`, kind: 'input', path: `inputs/f_${RANDOM}-stock.csv`, name: 'stock.csv', bytes: 1, contentType: 'text/csv', atMs: 1000 })
    }
    const turn = /^POST \/api\/chats\/([^/]+)\/turns$/.exec(at)
    if (turn) {
      if (o.failFirstTurn && ++turns === 1) return down()
      // Route 29: a chat the server doesn't have is made only by a turn that carries its title.
      const title = (JSON.parse(String(init?.body)) as { title?: string }).title
      if (!chats.has(turn[1]!)) { if (title === undefined) return missing(); chats.set(turn[1]!, { id: turn[1]!, title }) }
    }
    if (turn) return answer({ runId: RUN, turnId: TURN, messageId: `${TURN}.u`, position: 'starting' })
    return base.fetch(input, init)
  }
  return { fetch, chats, older, creates, files }
}

/** A socket that answers an attach with the whole run: a short answer, then the run's end. */
class RunSocket implements SocketLike {
  onopen: (() => void) | null = null
  onmessage: ((e: { data: unknown }) => void) | null = null
  onclose: ((e: { code: number }) => void) | null = null
  private readonly chatId: () => string
  constructor(chatId: () => string) { this.chatId = chatId; setTimeout(() => this.onopen?.(), 0) }
  close() {}
  send(d: string) {
    const m = JSON.parse(d) as { type: string; runId: string }
    if (m.type !== 'attach') return
    const at = { iso: new Date(5000).toISOString(), ms: 5000 }
    const events = [
      { type: 'run.started', runId: RUN, chatId: this.chatId() },
      { type: 'turn.started', turnId: TURN, model: 'opus' },
      { type: 'part', turnId: TURN, messageId: `${TURN}.0`, part: { type: 'text', text: 'Hello from the scripted model.' }, model: 'opus', at },
      { type: 'turn.finished', turnId: TURN, outcome: 'done' },
      { type: 'run.finished', runId: RUN, turns: 1, durationMs: 10, cost: { minor: 1, currency: 'USD' } },
    ]
    setTimeout(() => {
      this.onmessage?.({ data: JSON.stringify({ type: 'attached', runId: RUN, lastSeq: events.length, live: true }) })
      events.forEach((event, n) => this.onmessage?.({ data: JSON.stringify({ type: 'frame', frame: { v: 1, chatId: this.chatId(), runId: RUN, seq: n + 1, at, event } }) }))
    }, 0)
  }
}

/** The app as a page load sees it: a fresh store on the product client, over the same server and the same saved session. */
async function load(be: ReturnType<typeof backend>) {
  for (const fn of pagehide.splice(0)) fn()
  vi.resetModules()
  let open = () => ''
  const sockets: RunSocket[] = []
  vi.doMock('@client', async () => {
    const { HttpAgent } = await import('../agent/http/client')
    const agent = new HttpAgent({ fetch: be.fetch, origin: '', openSocket: () => { const w = new RunSocket(() => open()); sockets.push(w); return w } })
    return { default: { agent, demo: null, now: () => Date.now() } }
  })
  const { agent } = await import('../agent')
  // The chats the store tells the agent about while it is made (a page load): a create's request may leave later.
  const creating = vi.spyOn(agent, 'createChat')
  const store = await import('./store')
  const bootCreates = creating.mock.calls.map(([c]) => c.id)
  await (agent as unknown as { whenLoaded(): Promise<void> }).whenLoaded()
  const ui = () => store.useUi.getState()
  open = () => ui().chatId ?? ''
  /** What the sidebar's Recent chats and All chats list. */
  const listed = () => store.chatEntries(agent.read(), ui().started, agent.getSnapshot())
  /** Resolves on the store change that makes `ok` true (at once if it is already). */
  const until = (ok: (s: ReturnType<typeof ui>) => boolean) => new Promise<void>(resolve => {
    if (ok(ui())) { resolve(); return }
    const off = store.useUi.subscribe(s => { if (ok(s)) { off(); resolve() } })
  })
  /** Every answer this page follows has ended. */
  const answered = () => until(s => Object.keys(s.runs).length === 0)
  /** The server's notice that the chat list changed elsewhere. */
  const chatsChanged = () => sockets.at(-1)!.onmessage?.({ data: JSON.stringify({ type: 'changed', lists: ['chat'] }) })
  return { store, agent, ui, listed, answered, until, bootCreates, chatsChanged }
}

test('one question from Today makes one chat, listed once, before and after a reload', async () => {
  const be = backend()
  const page = await load(be)
  page.ui().go('today')
  page.ui().patch({ todayDraft: Q })
  await page.ui().ask(Q, { fromComposer: true })
  const id = page.ui().chatId as string
  expect(id).toBeTruthy()
  await page.answered()
  expect(page.ui().extras.map(m => (m.role === 'user' ? m.text : m.role === 'agent' && m.part.type === 'text' ? m.part.text : m.role)))
    .toEqual([Q, 'Hello from the scripted model.'])
  expect(page.listed().map(c => [c.id, c.title]), 'listed once').toEqual([[id, TITLE]])

  const again = await load(be)
  expect(saved()?.started, 'the server confirmed the create: the saved session lists no started chat').toEqual([])
  expect(again.ui().started, 'nor does the reloaded page').toEqual([])
  expect(again.bootCreates, 'the reload creates nothing the server has').toEqual([])
  expect(again.listed().map(c => [c.id, c.title]), 'listed once after the reload').toEqual([[id, TITLE]])
  expect([...be.chats.keys()], 'one chat on the server').toEqual([id])
  expect(be.creates, 'one create, before the reload: the reload made none').toEqual([id])
})

test('a chat started here and deleted in another tab leaves the lists, and stays gone when another is started', async () => {
  const be = backend()
  const page = await load(be)
  page.ui().go('today')
  await page.ui().ask(Q, { fromComposer: true })
  const id = page.ui().chatId as string
  await page.answered()
  expect(page.listed().map(c => c.id)).toEqual([id])

  be.chats.delete(id)
  page.chatsChanged()
  await vi.waitFor(() => expect(page.agent.read().chat.chats, 'the list was read again').toEqual([]))
  expect(page.listed()).toEqual([])

  page.ui().newChat()
  await page.ui().ask('Another question', { fromComposer: true })
  await page.answered()
  expect(page.listed().map(c => c.id)).toEqual([page.ui().chatId])
})

test('the open chat this tab started, deleted in another tab, is marked gone', async () => {
  const be = backend()
  const page = await load(be)
  page.ui().go('today')
  await page.ui().ask(Q, { fromComposer: true })
  const id = page.ui().chatId as string
  await page.answered()

  be.chats.delete(id)
  page.chatsChanged()
  await vi.waitFor(() => expect(page.ui().history[id]?.gone).toBe(true))
})

test('the open chat this tab did not start: deleted elsewhere it is gone, merely off the first page it stays open', async () => {
  const be = backend()
  be.chats.set('c_deleted', { id: 'c_deleted', title: 'Deleted' })
  be.chats.set('c_older', { id: 'c_older', title: 'Older' })
  const page = await load(be)
  const open = async (id: string) => {
    page.ui().openChat(id)
    page.ui().loadHistory(id)
    await page.until(s => s.history[id]?.state === 'ready')
  }
  await open('c_older')
  be.older.set('c_older', be.chats.get('c_older')!)
  be.chats.delete('c_older')
  page.chatsChanged()
  // Dropped by the list, then put back by its own read.
  await vi.waitFor(() => expect(page.listed().map(c => c.id)).toEqual(expect.arrayContaining(['c_older', 'c_deleted'])))
  expect(page.ui().history.c_older?.gone).toBeUndefined()

  await open('c_deleted')
  be.chats.delete('c_deleted')
  page.chatsChanged()
  await vi.waitFor(() => expect(page.ui().history.c_deleted?.gone).toBe(true))
  expect(page.listed().map(c => c.id)).not.toContain('c_deleted')
})

test('a reload before the server answered the create keeps the chat and its question, and creates it once', async () => {
  const be = backend({ holdFirstCreate: true })
  const page = await load(be)
  page.ui().go('today')
  page.ui().patch({ todayDraft: Q })
  // The ask waits on the create, which never answers: the page shows the question and the person reloads.
  void page.ui().ask(Q, { fromComposer: true })
  await page.until(s => s.extras.some(m => m.role === 'user' && m.text === Q))
  const id = page.ui().chatId as string
  expect(be.chats.has(id), 'the server has no chat yet').toBe(false)

  const again = await load(be)
  expect(saved()?.started.map(c => c.id), 'the unconfirmed chat is saved').toEqual([id])
  expect(saved()?.queued[id]?.map(q => q.text), 'its question is saved as a message waiting to be sent').toEqual([Q])
  await again.until(s => s.started.length === 0)
  expect(be.creates, 'created again once the list was read without it').toEqual([id, id])
  expect([...be.chats.keys()], 'one chat on the server').toEqual([id])
  expect(again.listed().map(c => [c.id, c.title]), 'listed once').toEqual([[id, TITLE]])
  expect(again.ui().queued[id]?.map(q => [q.text, q.paused]), 'the question waits, paused').toEqual([[Q, true]])

  // The next reload: the server has it, so nothing is saved as started and nothing is created.
  const third = await load(be)
  expect(saved()?.started).toEqual([])
  expect(third.bootCreates).toEqual([])
  await third.until(s => s.started.length === 0)
  expect(be.creates).toEqual([id, id])
})

const LONG = "Create for me a nice dashboard about this week's numbers, by channel and by product, and send it to the whole team"

test('a long first message never becomes the title: the chat is made with its short cut, shows a bar until the run ends, then the cut', async () => {
  const be = backend()
  const page = await load(be)
  const { startedChat } = await import('./store-helpers')
  const made = startedChat(LONG)
  expect(made.title).toBe(shortTitleOf(LONG))
  expect(made.title.split(' ').length).toBeLessThanOrEqual(6)
  expect(made.naming).toBe(true)
  // While the run is on, the lists draw the bar (`naming`), a rename of the person's own ends it at once.
  const row = (started: typeof made[]) => page.store.chatEntries(page.agent.read(), started, page.agent.getSnapshot())[0]
  expect(row([made])).toMatchObject({ title: shortTitleOf(LONG), naming: true })
  expect(row([{ ...made, naming: undefined }]).naming).toBeFalsy()
  // The side model's title lands mid-run (the agent lists the chat under it): the words show at once, before the run ends.
  const data = page.agent.read()
  const listedAs = (title: string) => page.store.chatEntries({ ...data, chat: { ...data.chat, chats: [{ ...data.chat.chats[0], ...made, title }, ...data.chat.chats] } }, [made], page.agent.getSnapshot())[0]
  expect(listedAs('Weekly numbers dashboard')).toMatchObject({ title: 'Weekly numbers dashboard', naming: false })
  expect(listedAs(made.title).naming, 'still the cut: the bar stays').toBe(true)

  page.ui().go('today')
  page.ui().patch({ todayDraft: LONG })
  await page.ui().ask(LONG, { fromComposer: true })
  const id = page.ui().chatId as string
  expect(be.chats.get(id)?.title, 'the server was told the cut, never the message').toBe(shortTitleOf(LONG))
  await page.answered()
  expect(page.listed().find(c => c.id === id)).toMatchObject({ title: shortTitleOf(LONG) })
  expect(page.listed().find(c => c.id === id)?.naming, 'the run ended: the words show').toBeFalsy()
})

test('a first send the server refuses never leaves the title bar waiting', async () => {
  const be = backend({ refuseTurns: true })
  const page = await load(be)
  page.ui().go('today')
  page.ui().patch({ todayDraft: LONG })
  // The refused send's ask ends once its failed line shows.
  await page.ui().ask(LONG, { fromComposer: true })
  const id = page.ui().chatId as string
  expect(page.ui().extras.at(-1), 'the refusal shows').toMatchObject({ role: 'agent', part: { type: 'error' } })
  expect(page.listed().find(c => c.id === id)?.naming, 'no run.finished will come: the words show').toBeFalsy()
})

test('a reload while the short title is made ends the bar: the chat shows its cut, never a bar for good', async () => {
  const be = backend()
  const first = await load(be)
  const { startedChat } = await import('./store-helpers')
  const { SESSION_KEY } = await import('./store-session')
  const made = startedChat(LONG)
  expect(made.naming).toBe(true)
  // Saved mid-run: the reload stops following the answer, so no run.finished will end the bar. The product keeps a session
  // for its member only (store-session.ts): one saved with none is an older build's and goes.
  storage.set(SESSION_KEY, JSON.stringify({ started: [made], member: first.agent.me()!.memberId }))
  expect(first.ui().started).toEqual([])
  const again = await load(be)
  expect(again.listed().find(c => c.id === made.id)).toMatchObject({ title: shortTitleOf(LONG), naming: false })
})

test('the create and the first send both failed: Try again creates the chat and the question is answered', async () => {
  const be = backend({ failFirstCreate: true, failFirstTurn: true })
  const page = await load(be)
  page.ui().go('today')
  await page.ui().ask(Q)
  const id = page.ui().chatId as string
  await page.until(s => s.extras.some(m => m.role === 'agent' && m.part.type === 'error'))
  expect(be.chats.size, 'the server has no chat').toBe(0)
  const line = page.ui().extras.at(-1)!
  page.ui().retryAnswer(line.id, '', Q)
  await page.until(s => s.extras.some(m => m.role === 'agent' && m.part.type === 'text'))
  await page.answered()
  expect([...be.chats.keys()]).toEqual([id])
  expect(page.listed().map(c => c.id)).toEqual([id])
  expect(page.ui().extras.map(m => m.role)).toEqual(['user', 'agent'])
})

test('the create failed twice: the chat stays listed and saved, and a third try creates it', async () => {
  const be = backend({ failCreates: 2, refuseTurns: true })
  const page = await load(be)
  page.ui().go('today')
  await page.ui().ask(Q)
  const id = page.ui().chatId as string
  const failed = () => page.until(s => { const m = s.extras.at(-1); return m?.role === 'agent' && m.part.type === 'error' }).then(() => vi.mocked(page.agent.createChat).mock.results.at(-1)!.value.catch(() => undefined))
  const tryAgain = async () => { const line = page.ui().extras.at(-1)!; page.ui().retryAnswer(line.id, '', Q); await page.until(s => s.extras.at(-1)?.id !== line.id); await failed() }
  await failed()
  await tryAgain()
  expect(be.creates).toEqual([id, id])
  expect(page.listed().map(c => c.id)).toEqual([id])
  expect(page.ui().started).toMatchObject([{ id }])
  expect(page.ui().started[0]).not.toHaveProperty('made')
  await tryAgain()
  expect([...be.chats.keys()]).toEqual([id])
  expect(page.listed().map(c => c.id)).toEqual([id])
})

test('the create is refused while a rename waits behind it, and the rename is refused too: the chat stays listed and saved', async () => {
  const be = backend({ failFirstCreate: true, refuseTurns: true })
  const gate = () => { let open = () => {}; const opened = new Promise<void>(resolve => { open = resolve }); return { open, opened } }
  const create = gate()
  const rename = gate()
  const page = await load({ ...be, fetch: async (input, init) => {
    const at = `${init?.method ?? 'GET'} ${new URL(String(input), 'http://x.test').pathname}`
    if (at === 'POST /api/chats') await create.opened
    if (at.startsWith('PUT /api/chats/')) await rename.opened
    return be.fetch(input, init)
  } })
  const renaming = vi.spyOn(page.agent, 'renameChat')
  const ended = (call: { mock: { results: { value: unknown }[] } }) => Promise.resolve(call.mock.results.at(-1)!.value).catch(() => undefined)
  page.ui().go('today')
  const asked = page.ui().ask(Q)
  await vi.waitFor(() => expect(page.agent.allChatIds()).toEqual([page.ui().chatId]))
  const id = page.ui().chatId as string
  page.ui().renameChat(id, 'Weekly numbers')
  create.open()
  await ended(vi.mocked(page.agent.createChat))
  // Any other answer that lands while the rename is on its way.
  await page.agent.listChats({ limit: 50 })
  rename.open()
  await ended(renaming)
  await asked
  expect(be.chats.size, 'the server has no chat').toBe(0)
  expect(page.ui().started).toMatchObject([{ id }])
  expect(page.ui().started[0]).not.toHaveProperty('made')
  expect(page.listed().map(c => c.id)).toEqual([id])
})

test('only the create failed, and the question has a file: Try again creates the chat, then the file goes up and the question is answered', async () => {
  const be = backend({ failFirstCreate: true })
  const page = await load(be)
  const { keepFile } = await import('./pending-files')
  page.ui().newChat()
  page.ui().patch({ atts: [{ name: 'stock.csv', meta: '1 B', icon: 'description', pending: keepFile(new File(['a'], 'stock.csv')) }] })
  await page.ui().ask(Q, { fromComposer: true })
  const id = page.ui().chatId as string
  await page.until(s => s.extras.some(m => m.role === 'agent' && m.part.type === 'error'))
  page.ui().retryAnswer(page.ui().extras.at(-1)!.id, '', Q)
  await page.until(s => s.extras.some(m => m.role === 'agent' && m.part.type === 'text'))
  expect([...be.chats.keys()]).toEqual([id])
  expect(be.files).toEqual([id])
})

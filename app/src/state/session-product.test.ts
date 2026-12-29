// The product's saved session (store-session.ts), on the real client over a fake server. It keeps ids, drafts and view
// choices only, and only for the member signed in. Ways it could fail, written first:
//  1. a chat's messages (seen live or added here), the title of a chat the server has, a message sent into a run, a
//     queued message's quote or file details, or a draft's file details reach the saved session, from this tab's state or from what another tab
//     (or an older build) left in storage;
//  2. a session saved before sessions had a member (it may hold chat text) is read, or stays in storage;
//  3. a reload loses the drafts, the model pick, the Library view or the messages the person deleted;
//  4. another member signing in on this browser sees the drafts of the one before, or their session stays saved, or a
//     page open as the one before keeps showing (and saving) what it held;
//  5. Sign out leaves the session saved, or the page saves it again as it leaves (pagehide);
//  6. a Sign out in another tab is undone by this tab's next save, or ends the saves of a tab loaded after it;
//  7. every live part schedules a save (the whole session written to storage while an answer streams);
//  8. a chat started before a reload whose create wasn't confirmed is lost, or one the server lists is created again
//     or stays in `started` (where the chat screen treats it as new);
//  9. a chat one member started is created in the account of the next member signed in on this browser;
// 10. a message queued over an answer is lost to a reload before the agent has it, or after its send failed;
// 11. words typed in New Task are lost by looking at another task, or by a reload.
// The demo's own session (everything, until Reset demo) is session.property.test.ts; started-chat.test.ts proves a
// reload creates no chat the server has, and keeps one whose create was held.
import { fc } from '@fast-check/vitest'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { SocketLike } from '../agent/http/stream/socket'
import type { ChatMessage } from '../agent/types'
import type { UiState } from './store'
import { ME_ID, chatRow, me, reads, server } from '../agent/http/testing/fake-server'
import { runs } from '../../shared/testing/prop-runs.ts'
import { STARTED_CHAT_PREFIX } from './chatIds'

const KEY = 'inhouse.ui.session.v1'
const CHAT = 'c_Stored'
/** In every message, started chat title and run here, never in a draft: fc.string() makes printable ASCII only. */
const MARK = 'ÆmsgÆ'
const params: fc.Parameters<unknown> = { numRuns: runs('default') }

let storage: Map<string, string>
let writes: number
let listeners: { pagehide: (() => void)[] }
/** Every page of a test, to leave at its end: a save one still has planned must not land in the next test's storage. */
let pages: (() => void)[] = []
beforeEach(() => {
  storage = new Map()
  writes = 0
  listeners = { pagehide: [] }
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => { writes++; storage.set(k, v) },
    removeItem: (k: string) => { storage.delete(k) },
  })
  vi.stubGlobal('window', { addEventListener: (type: string, fn: () => void) => { if (type === 'pagehide') { listeners.pagehide.push(fn); pages.push(fn) } } })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => { for (const leave of pages.splice(0)) leave(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.doUnmock('@client') })

class IdleSocket implements SocketLike {
  onopen: (() => void) | null = null
  onmessage: ((e: { data: unknown }) => void) | null = null
  onclose: ((e: { code: number }) => void) | null = null
  send() {}
  close() {}
}

/** A page load on the product client, signed in as `member`: the page before it leaves first (its pagehide runs).
 *  `readFirst`: the agent has read everything before the store loads, as on a slow machine.
 *  `holdCreates` keeps a chat create from confirming, so the chat stays unconfirmed in `started`.
 *  `meAfterChats` holds `/api/me` until the chat list is read (the two leave together; either may answer first). */
async function load(member = ME_ID, listed: string[] = [], { meAfterChats = false, readFirst = false, holdCreates = false } = {}) {
  for (const fn of listeners.pagehide.splice(0)) fn()
  vi.resetModules()
  let signedIn = member
  const be = server({
    ...reads({ chats: [CHAT, ...listed].map(c => chatRow(c)) }), 'GET /api/me': () => ({ body: me({ memberId: signedIn }) }), 'GET /api/runs/active': { body: { runs: [] } },
    'POST /api/chats': r => ({ body: chatRow((JSON.parse(r.body ?? '{}') as { id: string }).id) }),
  })
  let createSeen = () => {}
  const created = new Promise<void>(resolve => { createSeen = resolve })
  vi.doMock('@client', async () => {
    const { HttpAgent } = await import('../agent/http/client')
    let chatsRead = () => {}
    const listRead = new Promise<void>(resolve => { chatsRead = resolve })
    const fetch: typeof be.fetch = async (input, init) => {
      if (meAfterChats && String(input).endsWith('/api/me')) await listRead
      const isCreate = init?.method === 'POST' && String(input).endsWith('/api/chats')
      const res = await be.fetch(input, init)
      if (isCreate) createSeen()
      // A create that never confirms keeps the chat unconfirmed in `started`.
      return holdCreates && isCreate ? new Promise(() => {}) : res
    }
    const agent = new HttpAgent({ fetch, origin: '', openSocket: () => new IdleSocket() })
    agent.subscribe(() => { if (agent.read().resources.chat.status !== 'loading') chatsRead() })
    return { default: { agent, demo: null, now: () => Date.now() } }
  })
  if (readFirst) await ((await import('../agent')).agent as unknown as { whenLoaded(): Promise<void> }).whenLoaded()
  const store = await import('./store')
  const { agent } = await import('../agent')
  await (agent as unknown as { whenLoaded(): Promise<void> }).whenLoaded()
  const ui = () => store.useUi.getState()
  /** The page leaves now (a reload, a close): a save scheduled by a change runs. */
  const leave = () => { for (const fn of listeners.pagehide.splice(0)) fn() }
  /** Resolves on the store change that makes `ok` true (at once if it is already). */
  const until = (ok: (s: ReturnType<typeof ui>) => boolean) => new Promise<void>(resolve => {
    if (ok(ui())) { resolve(); return }
    const off = store.useUi.subscribe(st => { if (ok(st)) { off(); resolve() } })
  })
  const creates = () => be.calls.filter(c => c.method === 'POST' && c.path === '/api/chats').map(c => (JSON.parse(c.body ?? '{}') as { id: string }).id)
  /** Someone else signs in on this browser (another tab), and this page reads who is signed in again. */
  const signInElsewhere = async (other: string) => { signedIn = other; await (agent as unknown as { refreshMe(): Promise<void> }).refreshMe() }
  return { store, ui, leave, until, creates, created, signInElsewhere }
}
const saved = (): Record<string, unknown> | null => { const v = storage.get(KEY); return v === undefined ? null : JSON.parse(v) as Record<string, unknown> }

/** What a product session may hold: these keys, chats with no messages, started chats with id, title and time only,
 *  queued messages with the person's words and model only (and whether each had a file or a quote), a card's answers so far as option places and own words, no run. */
function expectContentFree(s: Record<string, unknown> | null, member: string) {
  expect(s).not.toBeNull()
  // A view choice another tab's save left out merges as missing (read back as its default).
  const allowed = new Set(['answering', 'chats', 'drafts', 'feedback', 'libraryView', 'member', 'modelSel', 'queued', 'questionSteps', 'started', 'todayAbout', 'todayDraft'])
  expect(Object.keys(s!).filter(k => !allowed.has(k))).toEqual([])
  expect(s!.member).toBe(member)
  for (const c of s!.started as object[]) expect(Object.keys(c).sort()).toEqual(['at', 'id', 'title'])
  for (const list of Object.values(s!.queued as Record<string, object[]>)) for (const q of list) {
    const { lostFiles, lostQuote, ...rest } = q as Record<string, unknown>
    expect(Object.keys(rest).sort()).toEqual(['id', 'model', 'text'])
    // That there was a file or a quote, never which.
    expect([undefined, true]).toContain(lostFiles)
    expect([undefined, true]).toContain(lostQuote)
  }
  for (const d of Object.values(s!.drafts as Record<string, { atts: unknown[] }>)) expect(d.atts).toEqual([])
  // The attached card: which card and the question, never its title or facts.
  const about = s!.todayAbout as Record<string, unknown> | null | undefined
  if (about) expect([about.title, about.quote]).toEqual(['', ''])
  expect(s!.answering).toEqual([])
  // An option by its place, never the agent's words.
  for (const list of Object.values((s!.questionSteps ?? {}) as Record<string, unknown[]>)) for (const a of list) {
    if (typeof a !== 'number') expect(Object.keys(a as object)).toEqual(['text'])
  }
  for (const c of Object.values(s!.chats as Record<string, { extras: unknown[]; hidden: unknown }>)) {
    expect(c.extras).toEqual([])
    expect(Object.keys(c).sort()).toEqual(['extras', 'hidden'])
  }
}

// ---------- arbitraries: every place the store holds chat content, each carrying MARK ----------
const marked = fc.string().map(s => `${MARK}${s}`)
const id = fc.string({ minLength: 1, maxLength: 12 })
/** A message the server has: never a `local-` id (that is a question whose send hasn't answered, below). */
const mid = id.map(x => `m${x}`)
const message: fc.Arbitrary<ChatMessage> = fc.oneof(
  fc.record({ id: mid, role: fc.constant('user' as const), text: marked, quote: marked }),
  fc.record({ id: mid, role: fc.constant('event' as const), text: marked }),
  fc.record({ id: mid, role: fc.constant('agent' as const), trace: id, part: fc.oneof(
    fc.record({ type: fc.constant('text' as const), text: marked }),
    fc.record({ type: fc.constant('error' as const), text: marked, retryQuestion: marked }),
    fc.record({ type: fc.constant('suggestions' as const), questions: fc.array(marked, { minLength: 1, maxLength: 2 }) }),
  ) }),
)
/** The person's own question whose send hasn't answered: kept as a queued message, so its words are theirs (no MARK). */
const unsent: fc.Arbitrary<ChatMessage> = fc.record({ id: id.map(x => `local-${x}`), role: fc.constant('user' as const), text: fc.string() })
const thread = fc.array(fc.oneof({ weight: 4, arbitrary: message }, { weight: 1, arbitrary: unsent }), { maxLength: 3 })
const adds = fc.record({ extras: thread, hidden: fc.dictionary(id, fc.constant(true as const), { maxKeys: 2 }) })
const chatId = fc.constantFrom(CHAT, 'c_Other', `${STARTED_CHAT_PREFIX}x1`)
const at = fc.constant({ iso: new Date(1000).toISOString(), ms: 1000 })
/** Files whose details (name, size, stored id) are not the person's words to keep. */
const files = fc.array(fc.record({ name: marked, meta: marked, icon: fc.constant('description'), fileId: marked }), { maxLength: 2 })
/** A queued message: the person's words, with a quoted answer and files. */
const queuedMsg = (text: fc.Arbitrary<string>) => fc.record({ id, text, model: fc.constant(null), quote: marked, atts: files })
const state: fc.Arbitrary<Pick<UiState, 'started' | 'stash' | 'extras' | 'chatId' | 'runs' | 'drafts' | 'queued' | 'todayDraft' | 'questionSteps'>> = fc.record({
  // A chat the server confirmed is never saved (its title carries MARK); one whose create is unconfirmed stays, its
  // title a cut of the person's own question.
  started: fc.uniqueArray(fc.oneof(
    fc.record({ id: chatId, title: marked, at, naming: fc.constant(true as const), made: fc.constant(true as const) }),
    fc.record({ id: fc.stringMatching(/^[A-Za-z0-9_-]{1,8}$/).map(x => `${STARTED_CHAT_PREFIX}u${x}`), title: fc.string({ minLength: 1, maxLength: 40 }), at, naming: fc.constant(true as const) }),
  ), { selector: c => c.id, maxLength: 3 }),
  stash: fc.dictionary(chatId, adds, { maxKeys: 3 }),
  extras: thread,
  chatId: fc.option(chatId, { nil: null }),
  runs: fc.dictionary(chatId, fc.record({ runId: fc.constant('r_x'), turnId: fc.constant(null), token: fc.nat(), sent: fc.array(queuedMsg(marked), { maxLength: 2 }), sends: fc.constant(0), asked: fc.constant(null) }), { maxKeys: 2 }),
  // The person's own unsent words: drafts and the words of their paused queue are theirs to keep.
  drafts: fc.dictionary(fc.oneof(chatId, fc.constant('today')), fc.record({ text: fc.string(), atts: files }), { maxKeys: 2 }),
  queued: fc.dictionary(chatId, fc.array(queuedMsg(fc.string()), { minLength: 1, maxLength: 2 }), { maxKeys: 2 }),
  todayDraft: fc.string(),
  // A card answered part way: the person's own words, an option by its place.
  questionSteps: fc.dictionary(id, fc.array(fc.oneof(fc.nat(3), fc.record({ text: fc.string() })), { minLength: 1, maxLength: 3 }), { maxKeys: 2 }),
})
/** What another tab, or a build from before this rule, may have left in storage: content and all. */
const storedBefore = fc.record({
  started: fc.array(fc.record({ id: chatId, title: marked, at }), { maxLength: 2 }),
  chats: fc.dictionary(chatId, adds, { maxKeys: 3 }),
  answering: fc.array(chatId, { maxLength: 2 }),
  queued: fc.dictionary(chatId, fc.array(queuedMsg(marked), { minLength: 1, maxLength: 2 }), { maxKeys: 2 }),
  todayDraft: fc.string(),
})

describe('the product saves no chat content', () => {
  test('for any store state and anything left in storage, the saved session holds ids, drafts and view choices only', async () => {
    await fc.assert(fc.asyncProperty(state, storedBefore, fc.boolean(), async (s, before, olderTab) => {
      storage.clear()
      const page = await load()
      page.store.useUi.setState(s)
      // Another tab of an older build wrote its whole session meanwhile: what this save merges over.
      if (olderTab) storage.set(KEY, JSON.stringify(before))
      page.store.useUi.getState().patch({ todayDraft: `${s.todayDraft}.` })
      page.leave()
      expect(storage.get(KEY)).not.toContain(MARK)
      expectContentFree(saved(), ME_ID)
      const unconfirmed = s.started.filter(c => !c.made).map(c => c.id)
      expect((saved()!.started as { id: string }[]).map(c => c.id), 'only the chats whose create is unconfirmed').toEqual(unconfirmed)
      // A reload reads it back with nothing of a chat's messages, and creates only those chats.
      const again = await load()
      expect(JSON.stringify({ started: again.ui().started, stash: again.ui().stash, extras: again.ui().extras, queued: again.ui().queued })).not.toContain(MARK)
      await again.until(u => u.started.length === 0)
      expect(again.creates().sort()).toEqual([...unconfirmed].sort())
    }), params)
  })

  test('a page whose agent knew the member before the store loaded saves too', async () => {
    const page = await load(ME_ID, [], { readFirst: true })
    page.store.useUi.getState().patch({ todayDraft: 'kept' })
    page.leave()
    expect(saved()).toMatchObject({ member: ME_ID, todayDraft: 'kept' })
  })

  test('a session saved with no member (an older build, possibly holding chat text) is removed when the page loads', async () => {
    storage.set(KEY, JSON.stringify({ started: [{ id: `${STARTED_CHAT_PREFIX}old`, title: MARK, at: { iso: new Date(1000).toISOString(), ms: 1000 } }], chats: { [CHAT]: { extras: [{ id: 'm1', role: 'user', text: MARK }], hidden: {} } }, todayDraft: 'kept?' }))
    const page = await load()
    expect(storage.has(KEY)).toBe(false)
    expect(page.ui().started).toEqual([])
    expect(page.ui().todayDraft).toBe('')
  })

  test('a live part in the open chat schedules no save; a deleted message does', async () => {
    const page = await load()
    page.store.useUi.setState({ todayDraft: 'first' })
    page.leave()
    const after = writes
    const again = await load()
    expect(writes, 'the reload loaded and wrote nothing').toBe(after)
    const m: ChatMessage = { id: 't_x.0', role: 'agent', trace: 't_x', part: { type: 'text', text: MARK } }
    again.store.useUi.setState({ page: 'chats', chatId: CHAT })
    again.leave()
    const opened = writes
    // The newest chat is the open one after a reload: its live parts land in `extras`.
    const live = await load()
    live.store.useUi.setState(u => ({ extras: [...u.extras, m] }))
    live.leave()
    expect(writes, 'a part seen is not saved').toBe(opened)
    const back = await load()
    back.store.useUi.setState(u => ({ stash: { ...u.stash, c_Older: { extras: [], hidden: { 't_x.0': true } } } }))
    back.leave()
    expect(writes).toBe(opened + 1)
    expect((saved()!.chats as Record<string, unknown>).c_Older).toEqual({ extras: [], hidden: { 't_x.0': true } })
  })
})

describe('a chat started before a reload', () => {
  test('one whose create was unconfirmed is created once the list is read; one the list holds leaves `started` and is not created', async () => {
    const entry = (n: string) => ({ id: `${STARTED_CHAT_PREFIX}${n}`, title: `Question ${n}`, at: { iso: new Date(1000).toISOString(), ms: 1000 } })
    storage.set(KEY, JSON.stringify({ member: ME_ID, started: [entry('held'), entry('listed')], drafts: { [`${STARTED_CHAT_PREFIX}held`]: { text: 'its question', atts: [] } } }))
    const page = await load(ME_ID, [`${STARTED_CHAT_PREFIX}listed`])
    await page.until(u => u.started.length === 0)
    expect(page.creates(), 'only the chat the server doesn\'t list').toEqual([`${STARTED_CHAT_PREFIX}held`])
    expect(page.ui().drafts[`${STARTED_CHAT_PREFIX}held`]?.text, 'its question waits as its draft').toBe('its question')
    page.leave()
    expect(saved()?.started, 'both confirmed: none is saved').toEqual([])
  })

  test('another member signed in: the chat is not created in their account, even when the list answers before who they are', async () => {
    const entry = { id: `${STARTED_CHAT_PREFIX}theirs`, title: 'the first member\'s question', at: { iso: new Date(1000).toISOString(), ms: 1000 } }
    storage.set(KEY, JSON.stringify({ member: 'm_Before', started: [entry] }))
    const page = await load('m_After', [], { meAfterChats: true })
    await page.until(u => u.started.length === 0)
    // The same member, the same way round: their chat is created (and by then a create the first page sent has been too).
    page.leave()
    storage.set(KEY, JSON.stringify({ member: 'm_Before', started: [entry] }))
    const same = await load('m_Before', [], { meAfterChats: true })
    await same.until(u => u.started.length === 0)
    expect(same.creates()).toEqual([entry.id])
    expect(page.creates(), 'nothing created for the member signed in after').toEqual([])
  })

  test('readFirst: a saved unconfirmed chat is created once even when nothing changes after the store loads', async () => {
    const entry = { id: `${STARTED_CHAT_PREFIX}held`, title: 'Question held', at: { iso: new Date(1000).toISOString(), ms: 1000 } }
    storage.set(KEY, JSON.stringify({ member: ME_ID, started: [entry] }))
    const page = await load(ME_ID, [], { readFirst: true, holdCreates: true })
    await page.created
    expect(page.ui().started.map(c => c.id)).toEqual([entry.id])
    expect(page.creates()).toEqual([entry.id])
    await page.signInElsewhere(ME_ID)
    expect(page.creates(), 'one later change does not run the recovery again').toEqual([entry.id])
    page.leave()
    expect((saved()!.started as { id: string }[]).map(c => c.id)).toEqual([entry.id])
  })

  test('readFirst: another member\'s saved unconfirmed chat is not created', async () => {
    const entry = { id: `${STARTED_CHAT_PREFIX}theirs`, title: 'the first member\'s question', at: { iso: new Date(1000).toISOString(), ms: 1000 } }
    storage.set(KEY, JSON.stringify({ member: 'm_Before', started: [entry] }))
    const page = await load('m_After', [], { readFirst: true, meAfterChats: true })
    await page.signInElsewhere('m_After')
    expect(page.creates(), 'nothing created for the member signed in after').toEqual([])
    expect(page.ui().started).toEqual([])
  })

  test('readFirst: a saved chat the server already lists leaves `started` and is not created', async () => {
    const id = `${STARTED_CHAT_PREFIX}listed`
    const entry = { id, title: 'Question listed', at: { iso: new Date(1000).toISOString(), ms: 1000 } }
    storage.set(KEY, JSON.stringify({ member: ME_ID, started: [entry] }))
    const page = await load(ME_ID, [id], { readFirst: true })
    await page.until(u => u.started.length === 0)
    expect(page.creates()).toEqual([])
  })
})

describe('a reload keeps what is the person\'s own', () => {
  // A card of several questions answered part way survives too (`questionSteps`).
  test('drafts of a stored chat and of Today, the model pick, the Library view, thumbs and deleted messages survive a reload', async () => {
    const page = await load()
    // The stored chat is open, with a message deleted in it; Today's draft and the chat's are filed under their keys.
    page.store.useUi.setState({
      page: 'chats', chatId: CHAT, hidden: { 't_x.1': true },
      todayDraft: 'a Today draft', drafts: { [CHAT]: { text: 'a draft in a stored chat', atts: [] } }, modelSel: 'sonnet', libraryView: 'list',
      feedback: { 't_x.0': 'up' }, questionSteps: { q_x: [{ text: 'Only the outlet' }, 1] },
    })
    const again = await load()
    expect(again.ui()).toMatchObject({
      todayDraft: 'a Today draft', drafts: { [CHAT]: { text: 'a draft in a stored chat', atts: [] } }, modelSel: 'sonnet', libraryView: 'list',
      feedback: { 't_x.0': 'up' }, stash: { [CHAT]: { extras: [], hidden: { 't_x.1': true } } }, started: [],
      questionSteps: { q_x: [{ text: 'Only the outlet' }, 1] },
    })
  })
})

describe('a message queued over a running answer', () => {
  /** The stored chat answering on `page`, a follow-up typed (with `atts`) and queued in it. */
  const queue = (page: Awaited<ReturnType<typeof load>>, atts: UiState['atts'] = []) => {
    page.store.useUi.setState({
      page: 'chats', chatId: CHAT, fresh: false,
      runs: { [CHAT]: { runId: 'r_x', turnId: null, token: 1, sent: [], sends: 0, asked: null } },
    })
    page.ui().patch({ chatDraft: 'Only the outlet', atts })
    page.ui().queueMessage()
    expect(page.ui().chatDraft, 'the composer is free for the next one').toBe('')
  }

  test('its words survive a reload while its file uploads', async () => {
    const page = await load()
    const { keepFile } = await import('./pending-files')
    vi.spyOn((await import('../agent')).agent, 'uploadFile').mockReturnValue(new Promise(() => {}))
    queue(page, [{ name: 'stock.csv', meta: '2 KB', icon: 'description', pending: keepFile(new File(['a'], 'stock.csv')) }])
    const again = await load()
    expect(again.ui().queued[CHAT]?.map(q => [q.text, q.paused])).toEqual([['Only the outlet', true]])
    expectContentFree(saved(), ME_ID)
  })

  test('and after its send failed: it waits paused, before and after the reload', async () => {
    const page = await load()
    const { AgentError } = await import('../agent/types')
    vi.spyOn((await import('../agent')).agent, 'send').mockRejectedValue(new AgentError('offline', 'x'))
    queue(page)
    await page.until(u => u.extras.some(m => m.role === 'agent' && m.part.type === 'error'))
    expect(page.ui().queued[CHAT]?.map(q => [q.text, q.paused])).toEqual([['Only the outlet', true]])
    const again = await load()
    expect(again.ui().queued[CHAT]?.map(q => [q.text, q.paused])).toEqual([['Only the outlet', true]])
  })
})

// A question asked in an idle chat, before the agent has it. Ways it fails: its words are gone after a reload when the
// composer holds others, or when a second one is unsent; or it comes back without saying its file is gone.
describe('a question the agent does not have yet', () => {
  type Page = Awaited<ReturnType<typeof load>>
  const file = async () => {
    const { keepFile } = await import('./pending-files')
    return [{ name: 'stock.csv', meta: '2 KB', icon: 'description', pending: keepFile(new File(['a'], 'stock.csv')) }]
  }
  const openChat = (page: Page) => page.store.useUi.setState({ page: 'chats', chatId: CHAT, fresh: false })
  /** The open chat's question `text`, its send refused. */
  const failedAsk = async (page: Page, text: string) => {
    const { AgentError } = await import('../agent/types')
    vi.spyOn((await import('../agent')).agent, 'send').mockRejectedValue(new AgentError('offline', 'x'))
    await page.ui().ask(text)
    expect(page.ui().extras.some(m => m.role === 'agent' && m.part.type === 'error')).toBe(true)
  }
  const waiting = (page: Page) => page.ui().queued[CHAT]?.map(q => [q.text, q.paused])

  test('waits paused after a reload, and the words in the composer stay a draft', async () => {
    const page = await load()
    openChat(page)
    await failedAsk(page, 'Which orders are stuck?')
    page.ui().patch({ chatDraft: 'something else' })
    const again = await load()
    expect(waiting(again)).toEqual([['Which orders are stuck?', true]])
    expect(again.ui().drafts[CHAT]?.text).toBe('something else')
    expectContentFree(saved(), ME_ID)
  })

  test('two of them, one failed and one still uploading its file, both wait after a reload, in order', async () => {
    const page = await load()
    openChat(page)
    await failedAsk(page, 'Which orders are stuck?')
    vi.spyOn((await import('../agent')).agent, 'uploadFile').mockReturnValue(new Promise(() => {}))
    void page.ui().ask('Only the outlet', { atts: await file() })
    const again = await load()
    expect(waiting(again)).toEqual([['Which orders are stuck?', true], ['Only the outlet', true]])
  })

  test('says after a reload that its file and its quote are gone, and still after the next one', async () => {
    const page = await load()
    openChat(page)
    vi.spyOn((await import('../agent')).agent, 'uploadFile').mockReturnValue(new Promise(() => {}))
    void page.ui().ask('Only the outlet', { atts: await file() })
    page.store.useUi.setState({ queued: { [CHAT]: [
      { id: 'q1', text: 'Quoted', model: null, quote: 'a line of the answer', paused: true }, { id: 'q2', text: 'Words only', model: null, paused: true },
    ] } })
    const lost = (p: Page) => p.ui().queued[CHAT]?.map(q => [q.text, q.lostFiles === true, q.lostQuote === true])
    const says = [['Only the outlet', true, false], ['Quoted', false, true], ['Words only', false, false]]
    const again = await load()
    expect(lost(again)).toEqual(says)
    expectContentFree(saved(), ME_ID)
    const third = await load()
    expect(lost(third)).toEqual(says)
  })

  test('is sent after a reload on the model it was asked on, not the one picked since', async () => {
    const page = await load()
    openChat(page)
    const models = (await import('../agent')).agent.read().models.map(m => m.id)
    expect(models.length).toBeGreaterThan(1)
    page.ui().patch({ modelSel: models[1] })
    await failedAsk(page, 'Which orders are stuck?')
    page.store.useUi.setState({ queued: { [CHAT]: [{ id: 'q1', text: 'Queued', model: models[1]!, paused: true }] } })
    page.ui().patch({ modelSel: models[0] })
    const again = await load()
    expect(again.ui().queued[CHAT]?.map(q => [q.text, q.model])).toEqual([['Which orders are stuck?', models[1]], ['Queued', models[1]]])
  })

  test('edited and sent in a new version, the old one does not come back after a reload', async () => {
    const page = await load()
    openChat(page)
    await failedAsk(page, 'Which orders are stuk?')
    const [question, line] = page.ui().extras
    vi.spyOn((await import('../agent')).agent, 'send').mockResolvedValue({ runId: 'r_AAAAAAAAAAAAAAAAAAAAAA', turnId: 't_AAAAAAAAAAAAAAAAAAAAAA', messageId: 't_AAAAAAAAAAAAAAAAAAAAAA.u', position: 'starting' })
    page.ui().startEdit(question as Extract<ChatMessage, { role: 'user' }>, [question!.id, line!.id])
    page.ui().patch({ chatDraft: 'Which orders are stuck?' })
    page.ui().sendEdit()
    await page.until(u => u.extras.some(m => m.id === 't_AAAAAAAAAAAAAAAAAAAAAA.u'))
    const again = await load()
    expect(again.ui().queued[CHAT]).toBeUndefined()
  })

  test('stays saved while another tab sends into the same task', async () => {
    const other = await load()
    openChat(other)
    let answer!: (r: { runId: string; turnId: string; messageId: string; position: 'starting' }) => void
    vi.spyOn((await import('../agent')).agent, 'send').mockReturnValue(new Promise(resolve => { answer = resolve }))
    const save = listeners.pagehide[0]!
    const page = await load()
    openChat(page)
    await failedAsk(page, 'Which orders are stuck?')
    page.leave()
    const stored = () => (saved()?.queued as Record<string, { text: string }[]> | undefined)?.[CHAT]?.map(q => q.text) ?? []
    void other.ui().ask('Any refunds today?')
    save()
    expect(stored()).toEqual(['Any refunds today?', 'Which orders are stuck?'])
    answer({ runId: 'r_AAAAAAAAAAAAAAAAAAAAAA', turnId: 't_AAAAAAAAAAAAAAAAAAAAAA', messageId: 't_AAAAAAAAAAAAAAAAAAAAAA.u', position: 'starting' })
    await other.until(u => u.extras.some(m => m.id === 't_AAAAAAAAAAAAAAAAAAAAAA.u'))
    save()
    expect(stored()).toEqual(['Which orders are stuck?'])
    const again = await load()
    expect(waiting(again)).toEqual([['Which orders are stuck?', true]])
  })

  test('says its files are gone after the next reload too, when Send now failed', async () => {
    const page = await load()
    openChat(page)
    page.store.useUi.setState({ queued: { [CHAT]: [{ id: 'local-kx1', text: 'Only the outlet', model: null, paused: true, lostFiles: true }] } })
    const { AgentError } = await import('../agent/types')
    vi.spyOn((await import('../agent')).agent, 'send').mockRejectedValue(new AgentError('offline', 'x'))
    page.ui().sendQueuedNow('local-kx1')
    await page.until(u => u.extras.some(m => m.role === 'agent' && m.part.type === 'error'))
    const again = await load()
    expect(again.ui().queued[CHAT]?.map(q => [q.text, q.lostFiles])).toEqual([['Only the outlet', true]])
  })
})

describe('files added in New Task and not sent', () => {
  const file = (name: string) => ({ name, meta: '1 KB', icon: 'description' })

  test('never come back: New Task starts without any, pressed again or opened after another task or page; its words stay', async () => {
    const page = await load()
    for (const leave of [() => {}, () => { page.ui().openChat(CHAT) }, () => { page.ui().go('today') }]) {
      page.ui().newChat()
      page.ui().patch({ chatDraft: 'half typed', atts: [file('new-chat.csv')] })
      leave()
      page.ui().newChat()
      expect(page.ui().atts).toEqual([])
      expect(page.ui().chatDraft).toBe('half typed')
    }
  })

  test('are said to be gone beside the words that stay, until those are sent, cleared or given a file again', async () => {
    const page = await load()
    const lost = () => page.ui().draftLostFiles
    const back = () => {
      page.ui().newChat()
      page.ui().patch({ chatDraft: 'half typed', atts: [file('new-chat.csv')] })
      page.ui().openChat(CHAT)
      expect(lost(), 'the other task lost nothing').toBe(false)
      page.ui().newChat()
      expect(page.ui().chatDraft).toBe('half typed')
      expect(lost()).toBe(true)
    }
    back()
    page.ui().go('today')
    page.ui().newChat()
    expect(lost(), 'still so after another look elsewhere').toBe(true)
    page.ui().patch({ chatDraft: '' })
    page.ui().patch({ chatDraft: 'other words' })
    expect(lost()).toBe(false)
    back()
    page.ui().patch({ atts: [file('again.csv')] })
    page.ui().patch({ atts: [] })
    expect(lost()).toBe(false)
    back()
    page.ui().newChat('In Shopify, ')
    expect(lost(), 'words a button put there').toBe(false)
    back()
    void page.ui().ask('half typed', { fromComposer: true })
    expect(lost()).toBe(false)
    page.ui().newChat()
    expect(lost()).toBe(false)
  })

  test('pressing New Task again says so too, and says nothing when there were no words', async () => {
    const page = await load()
    page.ui().newChat()
    page.ui().patch({ chatDraft: 'half typed', atts: [file('new-chat.csv')] })
    page.ui().newChat()
    expect(page.ui().draftLostFiles).toBe(true)
    page.ui().patch({ chatDraft: '', atts: [file('new-chat.csv')] })
    page.ui().newChat()
    expect(page.ui().draftLostFiles).toBe(false)
  })

  test('another task keeps its own', async () => {
    const page = await load()
    page.ui().openChat(CHAT)
    page.ui().patch({ atts: [file('refunds.csv')] })
    page.ui().newChat()
    expect(page.ui().atts).toEqual([])
    page.ui().patch({ atts: [file('new-chat.csv')] })
    page.ui().openChat(CHAT)
    expect(page.ui().atts.map(a => a.name)).toEqual(['refunds.csv'])
  })
})

describe('words typed in New Task and not sent', () => {
  test('are there again after a look at another task or page, and after pressing New Task twice', async () => {
    const page = await load()
    page.ui().newChat()
    page.ui().patch({ chatDraft: 'half typed' })
    page.ui().openChat(CHAT)
    expect(page.ui().chatDraft, 'the other task has its own draft').toBe('')
    page.ui().newChat()
    expect(page.ui().chatDraft).toBe('half typed')
    page.ui().newChat()
    expect(page.ui().chatDraft).toBe('half typed')
    page.ui().go('today')
    page.ui().newChat()
    expect(page.ui().chatDraft).toBe('half typed')
  })

  test('are there again after a reload', async () => {
    const page = await load()
    page.ui().newChat()
    page.ui().patch({ chatDraft: 'half typed' })
    const again = await load()
    again.ui().openChat(CHAT)
    expect(again.ui().chatDraft).toBe('')
    again.ui().newChat()
    expect(again.ui().chatDraft).toBe('half typed')
  })

  test('give way to a prefill, and are gone once sent', async () => {
    const page = await load()
    page.ui().newChat()
    page.ui().patch({ chatDraft: 'half typed' })
    page.ui().go('today')
    page.ui().newChat('In Shopify, ')
    expect(page.ui().chatDraft).toBe('In Shopify, ')
    vi.spyOn((await import('../agent')).agent, 'send').mockReturnValue(new Promise(() => {}))
    void page.ui().ask('In Shopify, what sold?', { fromComposer: true })
    expect(page.ui().chatDraft, 'the task it started has an empty composer').toBe('')
    page.ui().newChat()
    expect(page.ui().chatDraft).toBe('')
  })

  test('stay for New Task when Today or a suggestion starts a task instead', async () => {
    const page = await load()
    vi.spyOn((await import('../agent')).agent, 'send').mockReturnValue(new Promise(() => {}))
    page.ui().newChat()
    page.ui().patch({ chatDraft: 'half typed' })
    page.ui().go('today')
    void page.ui().ask('What sold today?')
    expect(page.ui().chatDraft).toBe('')
    page.ui().newChat()
    expect(page.ui().chatDraft).toBe('half typed')
  })
})

describe('the saved session is the signed-in member\'s', () => {
  test('another member signing in on this browser: the session is removed and its drafts never reach the store', async () => {
    const page = await load('m_Before')
    page.store.useUi.setState({ todayDraft: 'the first member\'s words', drafts: { [CHAT]: { text: 'theirs', atts: [] } }, modelSel: 'haiku', questionSteps: { q_x: [{ text: 'theirs' }] } })
    const next = await load('m_After')
    expect(next.ui()).toMatchObject({ todayDraft: '', drafts: {}, modelSel: null, questionSteps: {} })
    expect(storage.has(KEY), 'removed at once, before any save').toBe(false)
    next.store.useUi.setState({ todayDraft: 'the second member\'s' })
    next.leave()
    expectContentFree(saved(), 'm_After')
    expect(storage.get(KEY)).not.toContain('first member')
  })

  test("the helpers' kept colours go when another member signs in, also after a sign-out in another tab; the same member keeps theirs", async () => {
    const CREW = 'inhouse.ui.crew'
    const kept = JSON.stringify({ member: 'm_Before', kinds: { books: 'money' } })
    const page = await load('m_Before')
    page.store.useUi.setState({ todayDraft: 'saved' })
    page.leave()
    sessionStorage.setItem(CREW, kept)
    await load('m_Before')
    expect(sessionStorage.getItem(CREW)).toBe(kept)
    await load('m_After')
    expect(sessionStorage.getItem(CREW)).toBeNull()
    // Another tab signed out: the shared session is gone, so nothing there names the member before, and this tab's copy stayed.
    storage.delete(KEY)
    sessionStorage.setItem(CREW, kept)
    await load('m_After')
    expect(sessionStorage.getItem(CREW)).toBeNull()
  })

  test('the same member keeps their session', async () => {
    const page = await load('m_Same')
    page.store.useUi.setState({ todayDraft: 'mine' })
    expect((await load('m_Same')).ui().todayDraft).toBe('mine')
  })

  test('Sign out removes the session, and the page saves nothing as it leaves', async () => {
    const page = await load()
    page.store.useUi.setState({ todayDraft: 'before signing out' })
    page.leave()
    expect(storage.has(KEY)).toBe(true)
    const again = await load()
    // A change still waiting to be saved when Sign out is chosen.
    again.store.useUi.setState({ todayDraft: 'typed just before' })
    const { endSession } = await import('./store-session')
    localStorage.setItem('inhouse.figure-sizes', '[["abc",640,300]]')
    endSession()
    expect(storage.has(KEY)).toBe(false)
    expect(storage.has('inhouse.figure-sizes'), 'the diagram sizes kept across tabs go too').toBe(false)
    again.leave()
    expect(storage.has(KEY), 'pagehide saved it again').toBe(false)
  })

  test('Sign out leaves its signed-out time before the session goes, so another tab\'s save never lands between them', async () => {
    const page = await load()
    page.store.useUi.setState({ todayDraft: 'saved' })
    page.leave()
    const order: string[] = []
    const set = localStorage.setItem.bind(localStorage), remove = localStorage.removeItem.bind(localStorage)
    vi.spyOn(localStorage, 'setItem').mockImplementation((k, v) => { order.push(`set ${k}`); set(k, v) })
    vi.spyOn(localStorage, 'removeItem').mockImplementation(k => { order.push(`remove ${k}`); remove(k) })
    const { endSession } = await import('./store-session')
    endSession()
    expect(order.filter(x => x === 'set inhouse.ui.signedOut' || x === `remove ${KEY}`)).toEqual(['set inhouse.ui.signedOut', `remove ${KEY}`])
  })

  test('a Sign out in another tab is not undone by this tab\'s next save; a page loaded after it saves again', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000)
    const page = await load()
    page.store.useUi.setState({ todayDraft: 'here' })
    page.leave()
    const tab = await load()
    // Another tab signs out (store-session.ts endSession): the session goes, and the time it went is left.
    const { endSession } = await import('./store-session')
    clock.mockReturnValue(2_000)
    endSession()
    expect(storage.has(KEY)).toBe(false)
    // This tab's change was waiting for its save: it never writes the session back.
    tab.store.useUi.setState({ todayDraft: 'typed after the other tab signed out' })
    tab.leave()
    expect(storage.has(KEY)).toBe(false)
    // The person signs in again: the next page saves as before.
    clock.mockReturnValue(3_000)
    const next = await load()
    next.store.useUi.setState({ todayDraft: 'after signing in again' })
    next.leave()
    expect(saved()?.todayDraft).toBe('after signing in again')
  })

  test('another member signing in while this page is open reloads it, and it saves nothing of the one before', async () => {
    const reload = vi.fn()
    vi.stubGlobal('location', { reload })
    const page = await load('m_Before')
    page.store.useUi.setState({ todayDraft: 'saved before' })
    page.leave()
    page.store.useUi.setState({ todayDraft: 'typed as the switch happened' })
    await page.signInElsewhere('m_After')
    expect(reload).toHaveBeenCalledTimes(1)
    page.leave()
    expect(saved()?.member, 'the page as it leaves wrote nothing').toBe('m_Before')
    expect(saved()?.todayDraft).toBe('saved before')
    // The next page is the new member's: the one before's session goes, with what it put in this tab.
    const next = await load('m_After')
    expect(next.ui().todayDraft).toBe('')
    expect(reload).toHaveBeenCalledTimes(1)
  })

  test('a sign-out in another tab, a save here, then another member signing in: this page still reloads', async () => {
    const reload = vi.fn()
    vi.stubGlobal('location', { reload })
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000)
    const page = await load('m_Before')
    // Another tab signs out after this page loaded; this tab's next save sees it and saves nothing more.
    clock.mockReturnValue(2_000)
    localStorage.setItem('inhouse.ui.signedOut', '2000')
    page.store.useUi.setState({ todayDraft: 'typed after the other tab signed out' })
    page.leave()
    await page.signInElsewhere('m_After')
    expect(reload).toHaveBeenCalledTimes(1)
  })

  test('two tabs of one member, then another member: the second tab to learn of it keeps what the first saved', async () => {
    const page = await load('m_Before')
    page.store.useUi.setState({ todayDraft: 'the first member\'s' })
    page.leave()
    // Both tabs loaded the first member's session; the first to learn of the new member saves the new one's draft.
    const first = await load('m_After')
    first.store.useUi.setState({ todayDraft: 'the second member\'s' })
    first.leave()
    expectContentFree(saved(), 'm_After')
    const { claimSession } = await import('./store-session')
    // A tab that read the old session before the first tab's save: its claim leaves the new member's session in place.
    storage.set(KEY, JSON.stringify({ ...saved(), member: 'm_After' }))
    expect(claimSession('m_After')).toBe(false)
    expect(saved()?.todayDraft).toBe('the second member\'s')
  })
})

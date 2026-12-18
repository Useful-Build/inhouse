// Chat pages read ahead and kept (store-history.ts), on the store over the demo client. Ways it could fail, written first:
//  - a chat opened after the pointer rested on its row reads again, or waits for a read of its own, instead of painting
//    from the page already in memory; or a second read starts when one for it is already out;
//  - more than 3 reads ahead are out at once;
//  - a failed read ahead shows the person an error for a chat they never opened, or blocks the real read on opening;
//  - the 11th opened chat leaves 11 pages in memory, or a pointer sweeping the list pushes opened chats out;
//  - the chat on screen, or a chat being read, is dropped;
//  - a page of the person before (signed out, another person signed in) stays, or lands after they left;
//  - anything about a chat reaches the browser's disk;
//  - a burst of notices for the open chat starts a read each.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { MockAgent } from '../agent/mock'
import { AgentError } from '../agent/types'
import { KEEP_AHEAD, KEEP_OPENED, READS_AHEAD_AT_ONCE } from './history-keep'

// A chat's page waits for the markdown renderer's chunk (store-history.ts), which these tests of pages don't draw.
vi.mock('../screens/chat/markdown', async real => ({ ...await real<typeof import('../screens/chat/markdown')>(), preloadMarkdown: async () => {} }))

let storage: Map<string, string>
let writes: string[]
beforeEach(() => {
  storage = new Map()
  writes = []
  vi.useFakeTimers()
  vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => { writes.push(`${k}=${v}`); storage.set(k, v) }, removeItem: (k: string) => { storage.delete(k) } })
  vi.stubGlobal('window', { addEventListener: () => {} })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

async function load() {
  vi.resetModules()
  const store = await import('./store')
  const { agent } = await import('../agent')
  await import('../screens/chat/run')
  // A page's cards seed the thread's card store, which the read loads beside the page (store-history.ts).
  await import('../screens/chat/card-fold')
  await import('../screens/chat/card-code')
  const mock = agent as unknown as MockAgent
  await mock.preload()
  /** The chats the agent keeps (no sample turns): the ones a read ahead may read. */
  const kept = mock.read().chat.chats.filter(c => c.turns.length === 0).map(c => c.id)
  /** The chat on screen is never dropped: the newest, until another is picked. */
  const shown = store.openChatKey(store.useUi.getState(), mock.read())!
  return { mock, ui: () => store.useUi.getState(), kept, ids: mock.allChatIds(), shown, sample: mock.read().chat.chats.find(c => c.turns.length > 0)!.id }
}
const settle = () => vi.advanceTimersByTimeAsync(0)
const AT = { iso: '2026-11-20T00:00:00.000Z', ms: 1 }
const T = 't_AAAAAAAAAAAAAAAAAAAAAA', R = 'r_AAAAAAAAAAAAAAAAAAAAAA'
const page = (id: string, text = `words of ${id}`) => ({
  chat: { id, title: 't', customTitle: null, pinned: false, deleted: false, at: AT, rev: 1, running: false, openedAt: null },
  messages: [{ id: `${T}.0`, role: 'user' as const, text, turnId: T, runId: R, pos: 0, at: AT }],
  files: [], nextCursor: null, runs: [],
})
/** A read the test answers itself, when it likes. */
function held(l: Awaited<ReturnType<typeof load>>) {
  const open: { id: string; answer(p?: ReturnType<typeof page>): void; fail(e: unknown): void }[] = []
  const get = vi.spyOn(l.mock, 'getChat').mockImplementation(id => new Promise((resolve, reject) => { open.push({ id, answer: p => resolve(p ?? page(id)), fail: reject }) }))
  return { get, open }
}

describe('a chat read ahead', () => {
  test('is read once, and opening it paints from memory: no second read, no loading state', async () => {
    const l = await load()
    const id = l.kept[0]!
    const get = vi.spyOn(l.mock, 'getChat').mockImplementation(async i => page(i))
    l.ui().prefetchChat(id)
    l.ui().prefetchChat(id)
    await settle()
    expect(get).toHaveBeenCalledTimes(1)
    l.ui().loadHistory(id)
    // Synchronously after the open, before anything could be waited for.
    expect(l.ui().history[id]).toMatchObject({ state: 'ready' })
    expect(l.ui().history[id]!.messages.map(m => (m as { text: string }).text)).toEqual([`words of ${id}`])
    await settle()
    expect(get).toHaveBeenCalledTimes(1)
  })

  test('is joined by the open while its read is still out: one read, shown when it lands', async () => {
    const l = await load()
    const id = l.kept[0]!
    const { get, open } = held(l)
    l.ui().prefetchChat(id)
    l.ui().loadHistory(id)
    await settle()
    expect(get).toHaveBeenCalledTimes(1)
    expect(l.ui().history[id]).toMatchObject({ state: 'loading' })
    open[0]!.answer()
    await settle()
    expect(l.ui().history[id]).toMatchObject({ state: 'ready' })
    expect(get).toHaveBeenCalledTimes(1)
  })

  test('reads nothing for a chat already held or a sample chat with turns of its own; a stored chat this tab started is read', async () => {
    const l = await load()
    const get = vi.spyOn(l.mock, 'getChat').mockImplementation(async i => page(i))
    l.ui().prefetchChat(l.sample)
    l.ui().prefetchChat('c-not-a-chat')
    await settle()
    expect(get).not.toHaveBeenCalled()
    const id = l.kept[0]!
    l.ui().loadHistory(id)
    await settle()
    expect(get).toHaveBeenCalledTimes(1)
    l.ui().prefetchChat(id)
    await settle()
    expect(get, 'held already').toHaveBeenCalledTimes(1)
    const mine = l.kept[1]!
    l.ui().patch({ started: [{ id: mine, title: 'Mine', at: AT }] })
    l.ui().prefetchChat(mine)
    await settle()
    // Its stored page is worth reading ahead as any other's: the read waits for the chat's own save (http/client.ts).
    expect(get, 'started here').toHaveBeenCalledTimes(2)
  })

  test('has at most 3 reads out at once: a fourth waits for the pointer to come back, once a place is free', async () => {
    const l = await load()
    const { get, open } = held(l)
    for (const id of l.kept.slice(0, 5)) l.ui().prefetchChat(id)
    await settle()
    expect(get).toHaveBeenCalledTimes(READS_AHEAD_AT_ONCE)
    // The ones refused left nothing behind: no loading entry for a chat nobody read.
    expect(Object.keys(l.ui().history).sort()).toEqual(l.kept.slice(0, 3).sort())
    open[0]!.answer()
    await settle()
    l.ui().prefetchChat(l.kept[3]!)
    await settle()
    expect(get).toHaveBeenCalledTimes(4)
  })

  test('at idle, the newest chats are read in order, 3 at a time, each next one as a read ends, and opening one reads nothing more', async () => {
    const l = await load()
    const { get, open } = held(l)
    const newest = l.kept.slice(0, KEEP_AHEAD)
    expect(newest, 'the demo keeps enough chats for the test').toHaveLength(KEEP_AHEAD)
    // A sample chat (nothing stored) in the list is passed over without taking a place.
    l.ui().warmChats([l.sample, ...newest])
    await settle()
    expect(get.mock.calls.map(c => c[0])).toEqual(newest.slice(0, READS_AHEAD_AT_ONCE))
    for (let n = 0; n < KEEP_AHEAD; n++) {
      open[n]!.answer()
      await settle()
    }
    expect(get.mock.calls.map(c => c[0])).toEqual(newest)
    for (const id of newest) expect(l.ui().history[id], id).toMatchObject({ state: 'ready' })
    l.ui().openChat(newest[4]!)
    expect(l.ui().history[newest[4]!], 'opened from memory').toMatchObject({ state: 'ready' })
    await settle()
    expect(get).toHaveBeenCalledTimes(KEEP_AHEAD)
  })

  test('that fails leaves nothing and says nothing to the person; opening the chat reads it for real', async () => {
    const l = await load()
    const id = l.kept[0]!
    const { get, open } = held(l)
    l.ui().prefetchChat(id)
    open[0]!.fail(new AgentError('offline', 'x'))
    await settle()
    expect(l.ui().history[id]).toBeUndefined()
    expect(l.ui().toasts).toEqual([])
    l.ui().loadHistory(id)
    await settle()
    expect(get).toHaveBeenCalledTimes(2)
    expect(l.ui().history[id]).toMatchObject({ state: 'loading' })
    open[1]!.answer()
    await settle()
    expect(l.ui().history[id]).toMatchObject({ state: 'ready' })
  })

  test('that fails after the chat was opened shows the usual failed state, with Try again', async () => {
    const l = await load()
    const id = l.kept[0]!
    const { open } = held(l)
    l.ui().prefetchChat(id)
    l.ui().loadHistory(id)
    open[0]!.fail(new AgentError('offline', 'x'))
    await settle()
    expect(l.ui().history[id]).toMatchObject({ state: 'error' })
  })
})

describe('the pages kept in memory', () => {
  test('are the last 10 chats opened: the 11th drops the oldest, which reads again when it opens', async () => {
    const l = await load()
    const get = vi.spyOn(l.mock, 'getChat').mockImplementation(async i => page(i))
    // Not the newest chat: it is on screen, and is kept whatever else is opened.
    const ids = l.ids.filter(id => id !== l.shown).slice(0, KEEP_OPENED + 1)
    for (const id of ids) { l.ui().loadHistory(id); await settle() }
    expect(Object.keys(l.ui().history).sort()).toEqual(ids.slice(1).sort())
    expect(get).toHaveBeenCalledTimes(KEEP_OPENED + 1)
    l.ui().loadHistory(ids[0]!)
    expect(l.ui().history[ids[0]!]).toMatchObject({ state: 'loading' })
    await settle()
    expect(get).toHaveBeenCalledTimes(KEEP_OPENED + 2)
    // The oldest left is now the one that went.
    expect(l.ui().history[ids[1]!]).toBeUndefined()
  })

  test('are not pushed out by chats only read ahead, which keep to 5 of their own', async () => {
    const l = await load()
    vi.spyOn(l.mock, 'getChat').mockImplementation(async i => page(i))
    const opened = l.ids.filter(id => !l.kept.includes(id)).slice(0, KEEP_OPENED)
    // A sample chat is on screen, so none of the agent's own is held for that.
    l.ui().openChat(l.sample)
    for (const id of opened) { l.ui().loadHistory(id); await settle() }
    for (const id of l.kept) { l.ui().prefetchChat(id); await settle() }
    const have = Object.keys(l.ui().history)
    expect(l.kept.length, 'the demo has more than 5 chats of the agent\'s own').toBeGreaterThan(KEEP_AHEAD)
    for (const id of opened) expect(have).toContain(id)
    expect(have.filter(id => l.kept.includes(id))).toHaveLength(KEEP_AHEAD)
  })

  test('never drop the chat on screen, or one still being read', async () => {
    const l = await load()
    const get = vi.spyOn(l.mock, 'getChat').mockImplementation(async i => page(i))
    const ids = l.ids.filter(id => id !== l.shown).slice(0, KEEP_OPENED + 1)
    l.ui().openChat(ids[0]!)
    l.ui().loadHistory(ids[0]!)
    await settle()
    for (const id of ids.slice(1)) { l.ui().loadHistory(id); await settle() }
    // The first chat is the oldest, but the person is looking at it: the second oldest goes.
    expect(l.ui().history[ids[0]!]).toBeDefined()
    expect(l.ui().history[ids[1]!]).toBeUndefined()
    expect(get).toHaveBeenCalledTimes(KEEP_OPENED + 1)
    // The newest chat, on screen until another was opened, was never read here and is not kept either.
    expect(l.ui().history[l.shown]).toBeUndefined()
  })

  test('go when the person signs out, and a page still on its way then is not shown', async () => {
    const l = await load()
    const { open } = held(l)
    l.ui().loadHistory(l.ids[0]!)
    l.ui().prefetchChat(l.kept.find(id => id !== l.ids[0])!)
    open[0]!.answer()
    await settle()
    expect(Object.keys(l.ui().history)).toContain(l.ids[0]!)
    // The reader's place in a chat and its row keys (view-memory.ts) are the person's too.
    const views = await import('../ui/agent/view-memory')
    views.keepPlace(l.ids[0]!, { row: 'm1', offset: 12 })
    views.rowKeysIn(l.ids[0]!).set('m1', 'turn:top:m1')
    l.ui().dropKeptChats()
    expect(l.ui().history).toEqual({})
    expect(views.placeOf(l.ids[0]!), "the reader's place goes with the kept chats").toBeNull()
    expect(views.rowKeysIn(l.ids[0]!).size, 'and its row keys').toBe(0)
    open[1]!.answer()
    await settle()
    expect(l.ui().history, 'a read that began before the drop never lands').toEqual({})
  })

  test('go when another person signs in, and stay when the same person is told again', async () => {
    const l = await load()
    vi.spyOn(l.mock, 'getChat').mockImplementation(async i => page(i))
    const who = vi.spyOn(l.mock, 'me')
    const tell = () => (l.mock as unknown as { listeners: Set<() => void> }).listeners.forEach(f => f())
    who.mockReturnValue({ memberId: 'm_one' } as ReturnType<MockAgent['me']>)
    tell()
    l.ui().loadHistory(l.ids[0]!)
    await settle()
    tell()
    expect(Object.keys(l.ui().history)).toEqual([l.ids[0]!])
    who.mockReturnValue({ memberId: 'm_two' } as ReturnType<MockAgent['me']>)
    tell()
    expect(l.ui().history).toEqual({})
  })

  test('are never written to the browser: not in local storage and not in the saved session', async () => {
    const l = await load()
    vi.spyOn(l.mock, 'getChat').mockImplementation(async i => page(i, 'a private sentence nobody else may read'))
    for (const id of l.kept) { l.ui().prefetchChat(id); await settle() }
    for (const id of l.ids.slice(0, 4)) { l.ui().loadHistory(id); await settle() }
    // The page's pagehide saves the session; nothing a chat's history held is in it.
    l.ui().patch({ chatDraft: 'x' })
    await vi.advanceTimersByTimeAsync(1000)
    expect(writes.length, 'the session was saved').toBeGreaterThan(0)
    expect(writes.join('\n')).not.toContain('a private sentence nobody else may read')
  })
})

describe('the open chat re-read', () => {
  test('after a burst of notices is one read out and one after it, never one each', async () => {
    const l = await load()
    const id = l.kept[0]!
    const get = vi.spyOn(l.mock, 'getChat').mockResolvedValueOnce(page(id))
    l.ui().loadHistory(id)
    await settle()
    let answer!: (p: ReturnType<typeof page>) => void
    get.mockReturnValueOnce(new Promise(r => { answer = r as typeof answer })).mockResolvedValue(page(id, 'newest'))
    // Five approvals notices in a row: each marks the page stale and the open chat asks again.
    for (let i = 0; i < 5; i++) {
      ;(l.mock as unknown as { listeners: Set<() => void> }).listeners.forEach(f => f())
      l.ui().patch({ history: { ...l.ui().history, [id]: { ...l.ui().history[id]!, stale: true } } })
      l.ui().loadHistory(id)
    }
    await settle()
    expect(get).toHaveBeenCalledTimes(2)
    answer(page(id, 'older'))
    await settle()
    expect(get).toHaveBeenCalledTimes(3)
    await settle()
    expect(get, 'no further read').toHaveBeenCalledTimes(3)
    expect((l.ui().history[id]!.messages[0] as { text: string }).text).toBe('newest')
  })
})

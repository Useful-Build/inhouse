// An open chat after a gap in the live updates (the socket dropped, the laptop slept, the window was away). Ways it
// could fail, written first:
//  - a turn that started and ended inside the gap never shows: no run is live to follow, and the history read once is
//    never read again;
//  - the read again blanks the thread (a loading state), drops the older pages the person had loaded, or shows a
//    message twice;
//  - more than a page written in the gap is glued onto the old page, with the turns between silently missing;
//  - a read again that fails turns the thread into an error, or asks again in a loop;
//  - two reads again answer out of order, and the older page puts the messages it lacks in front of the thread;
//  - an older page asked for before a read again replaced the thread lands in front of the new page, turns missing between;
//  - the rows this tab saw live, older than the page read again, land under the newest answer;
//  - a run that starts in a chat opened by its link (older than the list's first page) is not followed.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { MockAgent } from '../agent/mock'
import { AgentError } from '../agent/types'
import type { ChatMessage, LiveHandlers } from '../agent/types'
import { newestPageInto } from './store-helpers'

// A chat's page waits for the markdown renderer's chunk (store-history.ts), which these tests of pages don't draw.
vi.mock('../screens/chat/markdown', async real => ({ ...await real<typeof import('../screens/chat/markdown')>(), preloadMarkdown: async () => {} }))

beforeEach(() => {
  const storage = new Map<string, string>()
  vi.useFakeTimers()
  vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => { storage.set(k, v) }, removeItem: (k: string) => { storage.delete(k) } })
  vi.stubGlobal('window', { addEventListener: () => {} })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

/** The store over the demo client, with what the store told `agent.live` (the demo never calls it: the test does). */
async function load() {
  vi.resetModules()
  const { agent } = await import('../agent')
  const live = vi.spyOn(agent, 'live')
  const store = await import('./store')
  await import('../screens/chat/run')
  // A page's cards seed the thread's card store, which the read loads beside the page (store-history.ts).
  await import('../screens/chat/card-fold')
  await import('../screens/chat/card-code')
  await (agent as unknown as MockAgent).preload()
  const on = live.mock.calls[0]![0] as LiveHandlers
  return { mock: agent as unknown as MockAgent, ui: () => store.useUi.getState(), on }
}
const settle = () => vi.advanceTimersByTimeAsync(0)
const AT = { iso: '2026-11-20T00:00:00.000Z', ms: 1 }
const T = 't_AAAAAAAAAAAAAAAAAAAAAA', R = 'r_AAAAAAAAAAAAAAAAAAAAAA'
const page = (id: string, pos: number[], next: string | null) => ({
  chat: { id, title: 't', customTitle: null, pinned: false, deleted: false, at: AT, rev: 1, running: false, openedAt: null },
  messages: pos.map(p => ({ id: `${T}.${p}`, role: 'user' as const, text: `m${p}`, turnId: T, runId: R, pos: p, at: AT })),
  files: [], nextCursor: next, runs: [],
})
const texts = (l: Awaited<ReturnType<typeof load>>, id: string) => l.ui().history[id]!.messages.map(m => (m as { text: string }).text)

describe('a chat read before a gap', () => {
  test('reads its newest page again behind what is shown: the turn it missed joins the end, the older pages stay', async () => {
    const l = await load()
    const id = l.mock.allChatIds()[0]
    const get = vi.spyOn(l.mock, 'getChat')
      .mockResolvedValueOnce(page(id, [3, 2], 'older')).mockResolvedValueOnce(page(id, [1, 0], null))
      // After the gap: two more messages, so the newest page has moved on by one page's worth less one.
      .mockResolvedValueOnce(page(id, [4, 3], 'older2'))
    l.ui().loadHistory(id)
    await settle()
    l.ui().loadHistory(id, true)
    await settle()
    expect(texts(l, id)).toEqual(['m0', 'm1', 'm2', 'm3'])
    // Nothing is stale until a gap: a second open reads nothing.
    l.ui().loadHistory(id)
    await settle()
    expect(get).toHaveBeenCalledTimes(2)

    l.on.caughtUp()
    expect(l.ui().history[id]!.stale).toBe(true)
    l.ui().loadHistory(id)
    // Behind what is shown: never a loading state, and the same messages until the answer.
    expect(l.ui().history[id]).toMatchObject({ state: 'ready' })
    expect(texts(l, id)).toEqual(['m0', 'm1', 'm2', 'm3'])
    await settle()
    expect(get).toHaveBeenLastCalledWith(id, undefined)
    expect(texts(l, id)).toEqual(['m0', 'm1', 'm2', 'm3', 'm4'])
    // The older pages are all in, as before the gap.
    expect(l.ui().history[id]!.next).toBeNull()
    expect(l.ui().history[id]!.stale).toBeUndefined()
    l.ui().loadHistory(id)
    await settle()
    expect(get).toHaveBeenCalledTimes(3)
  })

  test('a read again that fails leaves the thread as it was, and asks again only after the next gap', async () => {
    const l = await load()
    const id = l.mock.allChatIds()[0]
    const get = vi.spyOn(l.mock, 'getChat').mockResolvedValueOnce(page(id, [1, 0], null)).mockRejectedValueOnce(new AgentError('offline', 'x')).mockResolvedValueOnce(page(id, [2, 1, 0], null))
    l.ui().loadHistory(id)
    await settle()
    l.on.caughtUp()
    l.ui().loadHistory(id)
    await settle()
    expect(l.ui().history[id]).toMatchObject({ state: 'ready' })
    expect(texts(l, id)).toEqual(['m0', 'm1'])
    l.ui().loadHistory(id)
    await settle()
    expect(get).toHaveBeenCalledTimes(2)
    l.on.caughtUp()
    l.ui().loadHistory(id)
    await settle()
    expect(texts(l, id)).toEqual(['m0', 'm1', 'm2'])
  })

  test('two reads again that answer out of order keep the newer page: the older one never lands on it', async () => {
    const l = await load()
    const id = l.mock.allChatIds()[0]
    let slow!: (p: ReturnType<typeof page>) => void
    const get = vi.spyOn(l.mock, 'getChat').mockResolvedValueOnce(page(id, [1, 0], null))
      .mockReturnValueOnce(new Promise(r => { slow = r as typeof slow }))
      .mockResolvedValueOnce(page(id, [3, 2, 1, 0], null))
    l.ui().loadHistory(id)
    await settle()
    // Two gaps close together (the window back, then the socket open again): the first read is still out at the second,
    // so the second waits for it and is one read after it: the older page can't answer after the newer one.
    l.on.caughtUp()
    l.ui().loadHistory(id)
    l.on.caughtUp()
    l.ui().loadHistory(id)
    await settle()
    expect(get, 'one read out, the second waiting').toHaveBeenCalledTimes(2)
    expect(texts(l, id)).toEqual(['m0', 'm1'])
    // The first read's page left before m3 was stored: it lands first, and the read after it brings m3 behind it.
    slow(page(id, [2, 1, 0], null))
    await settle()
    expect(get).toHaveBeenCalledTimes(3)
    expect(texts(l, id)).toEqual(['m0', 'm1', 'm2', 'm3'])
  })

  test('an older page asked for while a read again replaces the thread is dropped: no turns go missing between', async () => {
    const l = await load()
    const id = l.mock.allChatIds()[0]
    let fresh!: (p: ReturnType<typeof page>) => void, older!: (p: ReturnType<typeof page>) => void
    const get = vi.spyOn(l.mock, 'getChat').mockResolvedValueOnce(page(id, [3, 2], 'c2'))
      .mockReturnValueOnce(new Promise(r => { fresh = r as typeof fresh }))
      .mockReturnValueOnce(new Promise(r => { older = r as typeof older }))
      .mockResolvedValueOnce(page(id, [7, 6], 'c6'))
    l.ui().loadHistory(id)
    await settle()
    l.on.caughtUp()
    l.ui().loadHistory(id)
    // "Show earlier messages" while the read again is out: it asks for the page before m2.
    l.ui().loadHistory(id, true)
    await settle()
    expect(get).toHaveBeenLastCalledWith(id, 'c2')
    // More than a page was written in the gap: the newest page shares nothing with the thread and replaces it.
    fresh(page(id, [9, 8], 'c8'))
    await settle()
    older(page(id, [1, 0], null))
    await settle()
    expect(texts(l, id)).toEqual(['m8', 'm9'])
    expect(l.ui().history[id]).toMatchObject({ state: 'ready', next: 'c8' })
    // The next ask goes on from the new page.
    l.ui().loadHistory(id, true)
    await settle()
    expect(get).toHaveBeenLastCalledWith(id, 'c8')
    expect(texts(l, id)).toEqual(['m6', 'm7', 'm8', 'm9'])
  })

  describe('and what this tab saw live is more than the page read again holds', () => {
    const at = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })
    /** Turn `n`: its question and nine parts, ten rows from position 10n. */
    const turnId = (n: number) => `t_${String(n).padStart(22, 'T')}`
    const row = (pos: number) => {
      const n = Math.floor(pos / 10), i = pos % 10, where = { turnId: turnId(n), runId: R, pos, at: at(1000 * n + i) }
      return i === 0 ? { id: `${turnId(n)}.u`, role: 'user' as const, text: `m${pos}`, ...where }
        : { id: `${turnId(n)}.${i - 1}`, role: 'agent' as const, trace: turnId(n), part: { type: 'text' as const, text: `m${pos}` }, ...where }
    }
    /** The stored rows `from` to `to`, newest first, as the server answers. */
    const stored = (id: string, from: number, to: number) => ({ ...page(id, [], from > 0 ? 'older' : null), messages: Array.from({ length: to - from + 1 }, (_, i) => row(to - i)) })
    /** The chat read empty, then turns `turns` answered live in it. */
    async function live(turns: number[]) {
      const l = await load()
      const id = l.mock.allChatIds()[0]
      l.ui().openChat(id)
      l.ui().dropKeptChats()
      const get = vi.spyOn(l.mock, 'getChat').mockResolvedValueOnce(page(id, [], null))
      l.ui().loadHistory(id)
      await settle()
      const { reduce, emptyView } = await import('../screens/chat/view')
      let v = emptyView()
      for (const n of turns) {
        v = reduce(v, { type: 'turn.queued', turnId: turnId(n), messageId: `${turnId(n)}.u`, text: `m${n * 10}`, attachments: [], priority: 'next', by: 'm_sam' }, at(1000 * n), R)
        v = reduce(v, { type: 'turn.started', turnId: turnId(n), model: 'sonnet' }, at(1000 * n), R)
        for (let i = 1; i < 10; i++) v = reduce(v, { type: 'part', turnId: turnId(n), messageId: `${turnId(n)}.${i - 1}`, part: { type: 'text', text: `m${n * 10 + i}` }, model: 'sonnet', at: at(1000 * n + i) }, at(1000 * n + i), R)
        v = reduce(v, { type: 'turn.finished', turnId: turnId(n), outcome: 'done' }, at(1000 * n + 10), R)
      }
      l.ui().patch({ views: { [id]: v }, extras: v.messages })
      const { mergeHistory } = await import('../screens/chat/notes')
      const shown = () => mergeHistory(l.ui().history[id]!.messages, [], l.ui().extras).map(m => m.id)
      const again = async (p: ReturnType<typeof stored>) => { get.mockResolvedValueOnce(p); l.on.caughtUp(); l.ui().loadHistory(id); await settle() }
      return { l, id, get, shown, again }
    }
    const rows = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => row(from + i).id)

    test('the older rows stay before the page', async () => {
      const t = await live([0, 1, 2, 3, 4, 5])
      await t.again(stored(t.id, 10, 59))
      expect(t.shown()).toEqual(rows(0, 59))
    })

    test('the task went on elsewhere by more than a page: the older rows leave the thread, and come back with the earlier page', async () => {
      const t = await live([0, 1])
      await t.again(stored(t.id, 50, 99))
      expect(t.shown(), 'never under the newest answer').toEqual(rows(50, 99))
      t.get.mockResolvedValueOnce(stored(t.id, 0, 49))
      t.l.ui().loadHistory(t.id, true)
      await settle()
      expect(t.shown()).toEqual(rows(0, 99))
    })

    test('and then on here again: only what is before the gap leaves', async () => {
      const t = await live([0, 1, 9])
      await t.again(stored(t.id, 50, 99))
      expect(t.shown()).toEqual(rows(50, 99))
    })
  })

  test('a chat whose first read is still out, or failed, is not marked: its own read or its Retry is the way on', async () => {
    const l = await load()
    const [a, b] = l.mock.allChatIds()
    vi.spyOn(l.mock, 'getChat').mockReturnValueOnce(new Promise(() => {})).mockRejectedValueOnce(new AgentError('offline', 'x'))
    l.ui().loadHistory(a)
    l.ui().loadHistory(b)
    await settle()
    l.on.caughtUp()
    expect(l.ui().history[a]).toMatchObject({ state: 'loading' })
    expect(l.ui().history[a]!.stale).toBeUndefined()
    expect(l.ui().history[b]!.stale).toBeUndefined()
  })
})

describe('a run that starts in a chat the list does not hold', () => {
  test('is followed once the chat was opened here (its history read), and not before', async () => {
    const l = await load()
    const id = l.mock.allChatIds()[0]
    // An older chat, opened by its link: the list's first page doesn't hold it.
    vi.spyOn(l.mock, 'allChatIds').mockReturnValue([])
    const attach = vi.spyOn(l.mock, 'attach').mockReturnValue(() => {})
    l.on.runStarted({ runId: R, chatId: id })
    await settle()
    expect(attach).not.toHaveBeenCalled()
    vi.spyOn(l.mock, 'getChat').mockResolvedValueOnce(page(id, [0], null))
    l.ui().loadHistory(id)
    await settle()
    l.on.runStarted({ runId: R, chatId: id })
    await settle()
    expect(attach).toHaveBeenCalledTimes(1)
    expect(l.ui().runs[id]?.runId).toBe(R)
  })
})

describe('newestPageInto', () => {
  const m = (...ids: string[]): ChatMessage[] => ids.map(id => ({ id, role: 'user', text: id, at: AT }) as ChatMessage)
  const ids = (r: { messages: ChatMessage[] }) => r.messages.map(x => x.id)
  test.each([
    { name: 'nothing new', held: ['a', 'b'], next: 'c1', page: ['a', 'b'], pageNext: 'c1', want: ['a', 'b'], wantNext: 'c1' },
    { name: 'new messages push old ones off the page: they stay in front, with the cursor held', held: ['a', 'b', 'c'], next: 'c1', page: ['c', 'd', 'e'], pageNext: 'c2', want: ['a', 'b', 'c', 'd', 'e'], wantNext: 'c1' },
    { name: 'older pages already read stay, and stay read', held: ['a', 'b', 'c', 'd'], next: null, page: ['d', 'e'], pageNext: 'c9', want: ['a', 'b', 'c', 'd', 'e'], wantNext: null },
    { name: 'more than a page was written: the thread starts over from the new page', held: ['a', 'b'], next: null, page: ['x', 'y'], pageNext: 'c5', want: ['x', 'y'], wantNext: 'c5' },
    { name: 'nothing was held', held: [], next: null, page: ['a'], pageNext: null, want: ['a'], wantNext: null },
    { name: 'a page read before the newest message held was stored (an earlier read answering late) changes nothing', held: ['a', 'b', 'c', 'd'], next: 'c1', page: ['b', 'c'], pageNext: 'c0', want: ['a', 'b', 'c', 'd'], wantNext: 'c1' },
  ])('$name', c => {
    const got = newestPageInto({ messages: m(...c.held), next: c.next }, m(...c.page), c.pageNext)
    expect(ids(got)).toEqual(c.want)
    expect(got.next).toBe(c.wantNext)
  })
})

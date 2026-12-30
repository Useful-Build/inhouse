// The store reading a chat's history (`loadHistory`). Ways it could fail, written first:
//  - the same page read twice (two renders of the same chat), or a page read while another is on its way;
//  - the history shown newest first (the thread reads oldest first, by stored position);
//  - an older page that replaces what is shown instead of coming before it;
//  - a failed read that is lost, or that can't be tried again.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { MockAgent } from '../agent/mock'
import { AgentError } from '../agent/types'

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

async function load() {
  vi.resetModules()
  const store = await import('./store')
  const { agent } = await import('../agent')
  await import('../screens/chat/run')
  // A page's cards seed the thread's card store, which the read loads beside the page (store-history.ts).
  await import('../screens/chat/card-fold')
  // A page with a card waits for the card's code, loaded here first.
  await (await import('../screens/chat/card-code')).preloadCard()
  await import('../agent/mock-actions')
  await import('../agent/mock-chat')
  await import('../agent/mock-jobs')
  await import('../agent/mock-library')
  await import('../agent/mock-scenes')
  await import('../agent/traces')
  await import('../screens/chat/HelpersLine')
  await import('../screens/chat/markdown/renderer')
  await (agent as unknown as MockAgent).preload()
  return { mock: agent as unknown as MockAgent, ui: () => store.useUi.getState() }
}
const settle = () => vi.advanceTimersByTimeAsync(0)

describe('loadHistory', () => {
  test('reads the chat once, oldest first by position, and a second call while shown reads nothing', async () => {
    const l = await load()
    void l.ui().ask('Which orders are stuck over 3 days?')
    await vi.advanceTimersByTimeAsync(60_000)
    const id = l.ui().chatId as string
    const read = vi.spyOn(l.mock, 'getChat')
    l.ui().loadHistory(id)
    l.ui().loadHistory(id)
    await settle()
    expect(read).toHaveBeenCalledTimes(1)
    const h = l.ui().history[id]
    expect(h.state).toBe('ready')
    expect(h.messages[0]).toMatchObject({ role: 'user', text: 'Which orders are stuck over 3 days?' })
    expect(h.messages.map(m => m.id)).toEqual(l.ui().extras.map(m => m.id))
    l.ui().loadHistory(id)
    await settle()
    expect(read).toHaveBeenCalledTimes(1)
  })

  test('a page with a helper turn shows once the helpers\' code is in, so its steps row draws the crew in its first frame', async () => {
    const l = await load()
    const { helpersReady } = await import('../screens/chat/helpers-part')
    const id = l.mock.allChatIds()[0]
    const at = { iso: '2026-11-20T00:00:00.000Z', ms: 1 }
    const T = 't_AAAAAAAAAAAAAAAAAAAAAA'
    const steps = { count: 3, durationMs: 27_000, helpers: { count: 2, failed: 0, crew: [{ end: 'done' as const }, { end: 'done' as const }] } }
    vi.spyOn(l.mock, 'getChat').mockResolvedValueOnce({
      chat: { id, title: 't', customTitle: null, pinned: false, deleted: false, at, rev: 1, running: false, openedAt: null },
      messages: [
        { id: `${T}.u`, role: 'user' as const, text: 'q', turnId: T, runId: 'r_AAAAAAAAAAAAAAAAAAAAAA', pos: 0, at },
        { id: `${T}.1`, role: 'agent' as const, part: { type: 'text' as const, text: 'a' }, trace: T, steps },
      ],
      files: [], nextCursor: null, runs: [],
    } as never)
    expect(helpersReady()).toBe(false)
    l.ui().loadHistory(id)
    await vi.waitFor(() => expect(l.ui().history[id]?.state).toBe('ready'))
    expect(helpersReady()).toBe(true)
  })

  test.each([
    { type: 'approval', problemId: 'p' }, { type: 'table', table: { title: 't', summary: '', rows: [], sources: [] } }, { type: 'skill', skillId: 's' }, { type: 'routine', routineId: 'r' },
  ])("a page with a card ($type) shows only once the card's code is in", async part => {
    const l = await load()
    const { cardCode, madeCode } = await import('../screens/chat/card-code')
    const { questionCode } = await import('../screens/chat/question-code')
    let loaded!: () => void
    const out = new Promise<never>(ok => { loaded = () => ok(undefined as never) })
    for (const c of [cardCode, questionCode, madeCode]) {
      vi.spyOn(c, 'get').mockReturnValue(undefined)
      vi.spyOn(c, 'load').mockReturnValue(out)
    }
    const id = l.mock.allChatIds()[0]
    const at = { iso: '2026-11-20T00:00:00.000Z', ms: 1 }
    const T = 't_AAAAAAAAAAAAAAAAAAAAAA'
    vi.spyOn(l.mock, 'getChat').mockResolvedValueOnce({
      chat: { id, title: 't', customTitle: null, pinned: false, deleted: false, at, rev: 1, running: false, openedAt: null },
      messages: [{ id: `${T}.0`, role: 'agent' as const, part, trace: T }],
      files: [], nextCursor: null, runs: [],
    } as never)
    l.ui().loadHistory(id)
    await settle()
    expect(l.ui().history[id]?.state).toBe('loading')
    loaded()
    await settle()
    expect(l.ui().history[id]?.state).toBe('ready')
  })

  test('an older page comes before what is shown; with no older page `more` reads nothing', async () => {
    const l = await load()
    const id = l.mock.allChatIds()[0]
    const page = (pos: number[], next: string | null) => ({
      chat: { id, title: 't', customTitle: null, pinned: false, deleted: false, at: { iso: '2026-11-20T00:00:00.000Z', ms: 1 }, rev: 1, running: false, openedAt: null },
      messages: pos.map(p => ({ id: `t_AAAAAAAAAAAAAAAAAAAAAA.${p === 0 ? 'u' : p}`, role: 'user' as const, text: `m${p}`, turnId: 't_AAAAAAAAAAAAAAAAAAAAAA', runId: 'r_AAAAAAAAAAAAAAAAAAAAAA', pos: p, at: { iso: '2026-11-20T00:00:00.000Z', ms: 1 } })),
      files: [], nextCursor: next, runs: [],
    })
    const get = vi.spyOn(l.mock, 'getChat').mockResolvedValueOnce(page([3, 2], 'older')).mockResolvedValueOnce(page([1, 0], null))
    l.ui().loadHistory(id)
    await settle()
    expect(l.ui().history[id].messages.map(m => (m as { text: string }).text)).toEqual(['m2', 'm3'])
    expect(l.ui().history[id].next).toBe('older')
    l.ui().loadHistory(id, true)
    await settle()
    expect(l.ui().history[id].messages.map(m => (m as { text: string }).text)).toEqual(['m0', 'm1', 'm2', 'm3'])
    expect(get).toHaveBeenLastCalledWith(id, 'older')
    l.ui().loadHistory(id, true)
    await settle()
    expect(get).toHaveBeenCalledTimes(2)
  })

  test("an answer's saved files come back with its history, the same files the live answer showed", async () => {
    const l = await load()
    void l.ui().ask("Make a dashboard of this week's numbers")
    await vi.advanceTimersByTimeAsync(60_000)
    const id = l.ui().chatId as string
    const live = l.ui().views[id]!.files
    expect(live.map(f => f.name), 'the demo saved its page and its sheet').toEqual(['weekly-numbers-dashboard.html', 'weekly-numbers.csv', 'refunds-by-product.svg'])
    l.ui().loadHistory(id)
    await settle()
    expect(l.ui().history[id]!.files).toEqual(live)
  })

  test('a turn on two pages names its files once, the older page\'s first, after the files already shown', async () => {
    const l = await load()
    const id = l.mock.allChatIds()[0]
    const T1 = 't_AAAAAAAAAAAAAAAAAAAAAA', T2 = 't_BBBBBBBBBBBBBBBBBBBBBB'
    const at = { iso: '2026-11-20T00:00:00.000Z', ms: 1 }
    const f = (turnId: string, k: string) => ({ turnId, fileId: `f_${k.repeat(22)}`, name: `${k}.csv`, bytes: 1, contentType: 'text/csv' })
    const page = (pos: number[], files: ReturnType<typeof f>[], next: string | null) => ({
      chat: { id, title: 't', customTitle: null, pinned: false, deleted: false, at, rev: 1, running: false, openedAt: null },
      messages: pos.map(p => ({ id: `${p < 2 ? T1 : T2}.${p}`, role: 'event' as const, text: `m${p}`, turnId: p < 2 ? T1 : T2, runId: 'r_AAAAAAAAAAAAAAAAAAAAAA', pos: p, at })),
      files, nextCursor: next, runs: [],
    })
    vi.spyOn(l.mock, 'getChat')
      .mockResolvedValueOnce(page([3, 2, 1], [f(T1, 'B'), f(T2, 'C')], 'older'))
      .mockResolvedValueOnce(page([0], [f(T1, 'A'), f(T1, 'B')], null))
    l.ui().loadHistory(id)
    await settle()
    l.ui().loadHistory(id, true)
    await settle()
    expect(l.ui().history[id]!.files.map(x => x.name)).toEqual(['A.csv', 'B.csv', 'C.csv'])
  })

  test('a failed read is kept as an error, and trying again reads the page', async () => {
    const l = await load()
    const id = l.mock.allChatIds()[0]
    const get = vi.spyOn(l.mock, 'getChat').mockRejectedValueOnce(new AgentError('offline', 'x'))
    l.ui().loadHistory(id)
    await settle()
    expect(l.ui().history[id].state).toBe('error')
    get.mockRestore()
    l.ui().loadHistory(id)
    await settle()
    expect(l.ui().history[id].state).toBe('ready')
  })
})

describe('history around a chat just started', () => {
  test('a chat this tab started that the agent does not have (not_found) reads as empty, not as an error; a chat it did not start still errors', async () => {
    const l = await load()
    void l.ui().ask('A question')
    await settle()
    const started = l.ui().started[0].id
    const get = vi.spyOn(l.mock, 'getChat').mockRejectedValue(new (await import('../agent/types')).AgentError('not_found', 'gone'))
    l.ui().loadHistory(started)
    await settle()
    expect(l.ui().history[started]).toEqual({ messages: [], files: [], next: null, state: 'ready' })
    const other = l.mock.allChatIds().find(c => c !== started)!
    l.ui().loadHistory(other)
    await settle()
    expect(l.ui().history[other].state).toBe('error')
    expect(get).toHaveBeenCalledTimes(2)
  })

  test('openModelMenu asks the composer once per call', async () => {
    const l = await load()
    const before = l.ui().modelMenuAsk
    l.ui().openModelMenu(); l.ui().openModelMenu()
    expect(l.ui().modelMenuAsk).toBe(before + 2)
  })

  test('opening a chat follows the runs its page names (the live run and an ended one not stored yet), from the first event', async () => {
    const l = await load()
    const id = l.mock.allChatIds()[0]
    const R1 = 'r_AAAAAAAAAAAAAAAAAAAAAA', R2 = 'r_BBBBBBBBBBBBBBBBBBBBBB'
    const attach = vi.spyOn(l.mock, 'attach').mockReturnValue(() => {})
    vi.spyOn(l.mock, 'getChat').mockResolvedValue({
      chat: { id, title: 't', customTitle: null, pinned: false, deleted: false, at: { iso: '2026-11-20T00:00:00.000Z', ms: 1 }, rev: 1, running: true, openedAt: null },
      messages: [], files: [], nextCursor: null, runs: [{ runId: R1, chatId: id, lastSeq: 9, live: true }, { runId: R2, chatId: id, lastSeq: 3, live: false }],
    })
    l.ui().loadHistory(id)
    await settle()
    // One run is followed per chat at a time (the first); each from seq 0.
    expect(attach).toHaveBeenCalledTimes(1)
    expect(attach.mock.calls[0].slice(0, 1)).toEqual([R1])
    expect(attach.mock.calls[0][2]).toBe(0)
    expect(l.ui().runs[id]?.runId).toBe(R1)
  })

  test('a chat whose page names an ended run and then a live one: the live one is followed once the first has ended', async () => {
    const l = await load()
    const id = l.mock.allChatIds()[0]
    const R1 = 'r_AAAAAAAAAAAAAAAAAAAAAA', R2 = 'r_BBBBBBBBBBBBBBBBBBBBBB'
    const at = { iso: '2026-11-20T00:00:00.000Z', ms: 1 }
    const attach = vi.spyOn(l.mock, 'attach').mockReturnValue(() => {})
    vi.spyOn(l.mock, 'getChat').mockResolvedValue({
      chat: { id, title: 't', customTitle: null, pinned: false, deleted: false, at, rev: 1, running: true, openedAt: null },
      messages: [], files: [], nextCursor: null, runs: [{ runId: R1, chatId: id, lastSeq: 2, live: false }, { runId: R2, chatId: id, lastSeq: 1, live: true }],
    })
    l.ui().loadHistory(id)
    await settle()
    const frame = attach.mock.calls[0][1]
    frame({ runId: R1, seq: 1, at, event: { type: 'run.started', runId: R1, chatId: id } })
    frame({ runId: R1, seq: 2, at, event: { type: 'run.finished', runId: R1, turns: 1, durationMs: 1, cost: { minor: 0, currency: 'USD' } } })
    await settle()
    expect(attach.mock.calls.map(c => [c[0], c[2]])).toEqual([[R1, 0], [R2, 0]])
    expect(l.ui().runs[id]?.runId).toBe(R2)
    // Listed again while the live one is followed, the older run isn't kept for after it. The end leaves nothing to follow.
    vi.spyOn(l.mock, 'activeRuns').mockResolvedValue([{ runId: R1, chatId: id, lastSeq: 2, live: false }, { runId: R2, chatId: id, lastSeq: 1, live: true }])
    l.ui().followActiveRuns()
    await settle()
    attach.mock.calls[1][1]({ runId: R2, seq: 1, at, event: { type: 'run.started', runId: R2, chatId: id } })
    attach.mock.calls[1][1]({ runId: R2, seq: 2, at, event: { type: 'run.finished', runId: R2, turns: 1, durationMs: 1, cost: { minor: 0, currency: 'USD' } } })
    await settle()
    expect(attach).toHaveBeenCalledTimes(2)
    expect(l.ui().runs[id]).toBeUndefined()
  })

  test('one unknown-chat navigation raises one notice: the demo\'s getChat on an unknown id is itself a notice, so opening it must not ask for it', async () => {
    const l = await load()
    const heard: string[] = []
    l.mock.onNotice(n => heard.push(n.type === 'error' ? n.text : n.type))
    // What the app does when a link names a chat that doesn't exist: it opens it, and the open reads nothing for a chat the
    // demo's agent doesn't hold (notes.ts `chatSource`).
    const id = 'no-such-chat'
    l.ui().openChat(id)
    await settle()
    expect(heard).toEqual([])
    // The read itself would have raised the second notice (this is the double the e2e saw).
    await l.mock.getChat(id).catch(() => undefined)
    expect(heard).toEqual(["That task isn't available. It may have been deleted."])
  })
})

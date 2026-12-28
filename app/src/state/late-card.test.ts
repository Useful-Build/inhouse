// A card that reaches a turn after it ended. The agent's question (or its action's card) is put on the asking turn by a
// hook, and that hook can run after the turn has ended: the live stream then never carries the card, and only the
// stored thread holds it. Ways it could fail, written first:
//  - the open chat shows the turn without its card until a reload (seen on the deployment: one run in fourteen);
//  - the thread is read again while its run is still being written here, and the read's page lands under the live turn;
//  - a question asked in the middle of a run that is followed here, whose late card nothing reads once the run ends;
//  - every chat this tab ever opened is read again on each notice, open or not.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { MockAgent } from '../agent/mock'
import type { LiveHandlers, LiveRead, RunFrame } from '../agent/types'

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

/** The store over the demo client, with what it told `agent.live` and `agent.onChanged` (the demo calls neither: the test does). */
async function load() {
  vi.resetModules()
  const { agent } = await import('../agent')
  const live = vi.spyOn(agent, 'live')
  const heard: { lists: readonly LiveRead[]; l: () => void }[] = []
  vi.spyOn(agent, 'onChanged').mockImplementation((lists, l) => { heard.push({ lists, l }); return () => {} })
  const store = await import('./store')
  await import('../screens/chat/run')
  // A page's cards seed the thread's card store, which the read loads beside the page (store-history.ts).
  await import('../screens/chat/card-fold')
  await import('../screens/chat/card-code')
  await (agent as unknown as MockAgent).preload()
  const on = live.mock.calls[0]![0] as LiveHandlers
  /** A live notice naming `list`. */
  const stale = (list: LiveRead) => { for (const h of heard) if (h.lists.includes(list)) h.l() }
  return { mock: agent as unknown as MockAgent, ui: () => store.useUi.getState(), on, stale }
}
const settle = () => vi.advanceTimersByTimeAsync(0)
const AT = { iso: '2026-11-20T00:00:00.000Z', ms: 1 }
const T = 't_AAAAAAAAAAAAAAAAAAAAAA', R = 'r_AAAAAAAAAAAAAAAAAAAAAA'
const page = (id: string, pos: number[]) => ({
  chat: { id, title: 't', customTitle: null, pinned: false, deleted: false, at: AT, rev: 1, running: false, openedAt: null },
  messages: pos.map(p => ({ id: `${T}.${p}`, role: 'user' as const, text: `m${p}`, turnId: T, runId: R, pos: p, at: AT })),
  files: [], nextCursor: null, runs: [],
})
const texts = (l: Awaited<ReturnType<typeof load>>, id: string) => l.ui().history[id]!.messages.map(m => (m as { text: string }).text)
const frame = (seq: number, event: RunFrame['event']): RunFrame => ({ runId: R, seq, at: AT, event })

describe('a card that reached its turn after the turn ended', () => {
  test('shows in the open chat: the stored thread is read again when a question or an action changes, behind what is shown', async () => {
    const l = await load()
    const [id, other] = l.mock.allChatIds()
    const get = vi.spyOn(l.mock, 'getChat').mockResolvedValueOnce(page(id, [0])).mockResolvedValueOnce(page(other, [0]))
      // The stored thread now holds the turn's card (the message the hook's question row adds).
      .mockResolvedValueOnce(page(id, [1, 0]))
    l.ui().loadHistory(id)
    l.ui().loadHistory(other)
    await settle()
    l.stale('approvals')
    expect(l.ui().history[id]!.stale).toBe(true)
    // The page reads the chat that is open (Chats.tsx, on `stale`); the other waits until it is opened.
    l.ui().loadHistory(id)
    expect(l.ui().history[id]!.state).toBe('ready')
    await settle()
    expect(texts(l, id)).toEqual(['m0', 'm1'])
    expect(get).toHaveBeenCalledTimes(3)
    // A list that says nothing about a thread marks none.
    l.stale('routines')
    expect(l.ui().history[id]!.stale).toBeUndefined()
  })

  test('a chat whose run is still being written here is read only once that run has ended', async () => {
    const l = await load()
    const id = l.mock.allChatIds()[0]
    let feed!: (f: RunFrame) => void
    vi.spyOn(l.mock, 'attach').mockImplementation((_run, onFrame) => { feed = onFrame; return () => {} })
    vi.spyOn(l.mock, 'getChat').mockResolvedValueOnce(page(id, [0]))
    l.ui().loadHistory(id)
    await settle()
    l.on.runStarted({ runId: R, chatId: id })
    await settle()
    feed(frame(1, { type: 'run.started', runId: R, chatId: id }))
    expect(l.ui().runs[id]?.runId).toBe(R)
    // Asked in the middle of the run: its card may still come with the turn, so nothing is read under the live turn.
    l.stale('approvals')
    expect(l.ui().history[id]!.stale).toBeUndefined()
    // The run ends: whatever the stream didn't carry is in the stored thread.
    feed(frame(2, { type: 'run.finished', runId: R, turns: 1, durationMs: 1, cost: { minor: 0, currency: 'USD' } }))
    expect(l.ui().runs[id]).toBeUndefined()
    expect(l.ui().history[id]!.stale).toBe(true)
  })

  test('a run that ends with no question or action in it reads nothing again', async () => {
    const l = await load()
    const id = l.mock.allChatIds()[0]
    let feed!: (f: RunFrame) => void
    vi.spyOn(l.mock, 'attach').mockImplementation((_run, onFrame) => { feed = onFrame; return () => {} })
    vi.spyOn(l.mock, 'getChat').mockResolvedValueOnce(page(id, [0]))
    l.ui().loadHistory(id)
    await settle()
    l.on.runStarted({ runId: R, chatId: id })
    await settle()
    feed(frame(1, { type: 'run.started', runId: R, chatId: id }))
    feed(frame(2, { type: 'run.finished', runId: R, turns: 1, durationMs: 1, cost: { minor: 0, currency: 'USD' } }))
    expect(l.ui().history[id]!.stale).toBeUndefined()
  })
})

describe('the demo (no socket): a follow-up the agent adds once a card settles or a question is answered', () => {
  test("shows in the open chat with no reload: the answer is the approvals notice, and the chat's thread is read again", async () => {
    vi.resetModules()
    const { agent } = await import('../agent')
    const store = await import('./store')
    await import('../screens/chat/run')
    // A page's cards seed the thread's card store, which the read loads beside the page (store-history.ts).
    await import('../screens/chat/card-fold')
    // This chat asks for cards and a question: its page waits for their code, loaded here first.
    await (await import('../screens/chat/card-code')).preloadCard()
    await (await import('../screens/chat/question-code')).preloadQuestion()
    await (agent as unknown as MockAgent).preload()
    const ui = () => store.useUi.getState()
    const chat = 'order-tags'
    ui().loadHistory(chat)
    await settle()
    const said = () => ui().history[chat]!.messages.flatMap(m => (m.role === 'agent' && m.part.type === 'text' ? [m.part.text] : []))
    const reply = 'Got it. I’ll post the heads-up only for wholesale orders over $1,000.'
    expect(said()).not.toContain(reply)
    await agent.answerQuestion('q_demoWholesaleHeadsUp00', 'Only over $1,000')
    expect(ui().history[chat]!.stale).toBe(true)
    // The page reads the chat that is open (Chats.tsx, on `stale`).
    ui().loadHistory(chat)
    await settle()
    expect(said().at(-1)).toBe(reply)
  })
})

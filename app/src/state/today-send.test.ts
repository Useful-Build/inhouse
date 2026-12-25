// A question sent from Today's composer opens the task it starts, as New Task's does. Ways this can fail, written first:
//  1. the agent lists the new chat at once (the product's client does) and the question lands in the chat that was open
//     before, or a second question from Today mixes into the first one's thread;
//  2. a Reply set in another chat rides along from Today, replacing a card's facts or quoting into a plain question.
// The demo's agent lists a chat only once it answers, so here its list is made to carry each new chat first, as the
// product's does.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { MockAgent } from '../agent/mock'
import type { AgentData } from '../agent/types'

// A chat's page waits for the markdown renderer's chunk (store-history.ts), which these tests of state don't draw.
vi.mock('../screens/chat/markdown', async real => ({ ...await real<typeof import('../screens/chat/markdown')>(), preloadMarkdown: async () => {} }))

let storage: Map<string, string>
beforeEach(() => {
  storage = new Map()
  vi.useFakeTimers()
  vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => { storage.set(k, v) }, removeItem: (k: string) => { storage.delete(k) } })
  vi.stubGlobal('window', { addEventListener: () => {} })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

/** The store on the demo's agent, its chat list carrying each chat the app makes at once, newest first. */
async function load() {
  vi.resetModules()
  const store = await import('./store')
  const helpers = await import('./store-helpers')
  const { agent } = await import('../agent')
  await import('../screens/chat/run')
  const mock = agent as unknown as MockAgent
  await mock.preload()
  const made: { id: string; title: string }[] = []
  const create = mock.createChat.bind(mock)
  vi.spyOn(mock, 'createChat').mockImplementation(c => { made.unshift({ id: c.id, title: c.title }); return create(c) })
  const read = mock.read.bind(mock)
  vi.spyOn(mock, 'read').mockImplementation((): AgentData => {
    const d = read()
    const listed = new Set(d.chat.chats.map(c => c.id))
    const fresh = made.filter(c => !listed.has(c.id)).map(c => ({ ...d.chat.chats[0]!, id: c.id, title: c.title }))
    return { ...d, chat: { ...d.chat, chats: [...fresh, ...d.chat.chats] } }
  })
  const ui = () => store.useUi.getState()
  const users = (id: string) => helpers.chatAddsOf(ui(), id).extras.filter(m => m.role === 'user')
  return { store, mock, ui, users }
}
const run = (ms: number) => vi.advanceTimersByTimeAsync(ms)

test('a question from Today opens its own task; a second one opens another, and each holds only its own question', async () => {
  const l = await load()
  l.ui().go('today')
  const openBefore = l.mock.read().chat.chats[0]!.id
  void l.ui().ask('Which orders are stuck over 3 days?', { fromComposer: true })
  await run(50)
  const first = l.ui().started[0]!
  expect(l.ui().page).toBe('chats')
  expect(l.ui().chatId, 'the task it started is the open one').toBe(first.id)
  l.ui().go('today')
  void l.ui().ask('Why did refunds jump?', { fromComposer: true })
  await run(60_000)
  const second = l.ui().started[0]!
  expect(second.id).not.toBe(first.id)
  expect(l.ui().page).toBe('chats')
  expect(l.ui().chatId).toBe(second.id)
  expect(l.users(first.id).map(m => m.text)).toEqual(['Which orders are stuck over 3 days?'])
  expect(l.users(second.id).map(m => m.text)).toEqual(['Why did refunds jump?'])
  // The chat that was open before keeps its own thread.
  expect(l.users(openBefore).map(m => m.text)).not.toContain('Which orders are stuck over 3 days?')
  expect(l.users(openBefore).map(m => m.text)).not.toContain('Why did refunds jump?')
})

test("a Reply set in another chat isn't carried into a task started from Today: only the card's facts go, and a plain question has no quote", async () => {
  const l = await load()
  l.ui().patch({ replyTo: 'A line from another chat' })
  l.ui().go('today')
  void l.ui().ask('Help me answer the chargeback on #1042 before Nov 18.', { fromComposer: true, quote: 'A chargeback is due in 2 days' })
  await run(50)
  const card = l.ui().started[0]!
  expect(l.ui().replyTo, 'the other chat\'s Reply is dropped, not carried').toBeNull()
  l.ui().go('today')
  void l.ui().ask('Why did refunds jump?', { fromComposer: true })
  await run(60_000)
  const plain = l.ui().started[0]!
  expect(l.users(card.id).map(m => m.quote)).toEqual(['A chargeback is due in 2 days'])
  expect(l.users(plain.id).map(m => m.quote)).toEqual([undefined])
})

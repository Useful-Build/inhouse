// A question sent from Today's composer on a computer: Today stays and the question starts a chat of its own in the
// background. Ways this can fail, written first:
//  1. the agent lists the new chat at once (the product's client does), it becomes "the newest chat", the open one, and
//     its messages land in the open chat's thread; a second send then mixes both chats into one;
//  2. a Reply set in a chat rides along from Today, replacing a card's facts or quoting into a plain question, or is lost.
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

test('two questions from Today each start their own chat, and each chat holds only its own messages', async () => {
  const l = await load()
  l.ui().go('today')
  const before = l.ui()
  expect(before.chatId, 'nothing pinned on a cold load').toBeNull()
  const openBefore = l.mock.read().chat.chats[0]!.id
  void l.ui().ask('Which orders are stuck over 3 days?', { fromComposer: true, stay: true })
  await run(50)
  void l.ui().ask('Why did refunds jump?', { fromComposer: true, stay: true })
  await run(60_000)
  const [second, first] = l.ui().started
  expect(l.ui().page).toBe('today')
  expect(l.users(first!.id).map(m => m.text)).toEqual(['Which orders are stuck over 3 days?'])
  expect(l.users(second!.id).map(m => m.text)).toEqual(['Why did refunds jump?'])
  // The chat that was open before stays the open one, its own thread untouched.
  expect(l.ui().chatId).toBe(openBefore)
  expect(l.ui().extras.filter(m => m.role === 'user').map(m => m.text)).not.toContain('Which orders are stuck over 3 days?')
  expect(l.ui().extras.filter(m => m.role === 'user').map(m => m.text)).not.toContain('Why did refunds jump?')
})

test("a chat's Reply stays with that chat: from Today only the card's facts go, and a plain question has no quote", async () => {
  const l = await load()
  l.ui().patch({ replyTo: 'A line from another chat' })
  l.ui().go('today')
  void l.ui().ask('Help me answer the chargeback on #1042 before Dec 16.', { fromComposer: true, stay: true, quote: 'A chargeback is due in 2 days' })
  await run(50)
  void l.ui().ask('Why did refunds jump?', { fromComposer: true, stay: true })
  await run(60_000)
  const [plain, card] = l.ui().started
  expect(l.users(card!.id).map(m => m.quote)).toEqual(['A chargeback is due in 2 days'])
  expect(l.users(plain!.id).map(m => m.quote)).toEqual([undefined])
  expect(l.ui().replyTo, 'the Reply is still there when the person goes back to its chat').toBe('A line from another chat')
})

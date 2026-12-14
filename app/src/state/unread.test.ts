// @vitest-environment jsdom
// The tasks finished and not read yet, as the store follows them. Ways it could break, written first:
//  - a task whose turn ends while another task is open (or no task is) gets no dot, or the open task gets one;
//  - a task that finished while no tab was open (the server's times) gets no dot, or one opened on another device keeps it;
//  - opening a task, or finding it open once the person is known (a reload), doesn't save it as opened, or saves it on
//    every redraw or list read;
//  - a turn that ends on the open task isn't saved as read, so the person's other devices mark it; or it is while the
//    tab is hidden, so they don't mark an answer the person hasn't seen;
//  - one save answering while another for the same task is still on its way lets the dot flash back;
//  - something is written before the person is known, for a chat the server doesn't list yet, or after sign out;
//  - this browser keeps a list of task ids.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { UiState } from './store-types'

type Chat = { id: string; title: string; at: { iso: string; ms: number }; openedAt: { iso: string; ms: number } | null; turns: [] }
const fake = vi.hoisted(() => ({
  member: undefined as string | undefined,
  listeners: new Set<() => void>(),
  chats: [] as Chat[],
  writes: [] as string[],
  fail: false,
  clock: 10_000,
  /** Saves held until the test answers them, in order (`hold`). */
  hold: false,
  held: [] as (() => void)[],
  visible: true,
}))
const instant = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })
const tell = () => { for (const l of fake.listeners) l() }
vi.mock('../agent', () => ({
  agent: {
    read: () => ({ resources: { meta: { status: fake.member === undefined ? 'loading' : 'ready' } }, chat: { chats: fake.chats } }),
    me: () => (fake.member === undefined ? null : { memberId: fake.member }),
    subscribe: (l: () => void) => { fake.listeners.add(l); return () => fake.listeners.delete(l) },
    // As route 177: the server's time as the write gets there, never back; the answer comes a moment later.
    openedChat: async (id: string) => {
      fake.writes.push(id)
      const ms = ++fake.clock
      await (fake.hold ? new Promise<void>(r => fake.held.push(r)) : Promise.resolve())
      if (fake.fail) throw new Error('offline')
      fake.chats = fake.chats.map(c => (c.id === id ? { ...c, openedAt: instant(Math.max(c.openedAt?.ms ?? 0, ms)) } : c))
      tell()
    },
  },
}))

const RETIRED = 'inhouse.ui.unread'
/** A run whose send is still on its way: the task is working. */
const working = { runId: null, turnId: null, token: 0, sent: [], sends: 1, asked: null }
/** The store's state as far as the follower reads it: the tasks working, and the task on screen (none on Today). */
const ui = (tasks: string[], open: string | null): UiState =>
  ({ runs: Object.fromEntries(tasks.map(id => [id, working])), views: {}, page: open === null ? 'today' : 'chats', chatList: false, chatId: open, fresh: false }) as unknown as UiState
/** A task in the server's list: its last answer at `at`, last opened at `opened` (null: never). */
const chat = (id: string, at: number, opened: number | null): Chat => ({ id, title: id, at: instant(at), openedAt: opened === null ? null : instant(opened), turns: [] })
const settle = () => new Promise<void>(resolve => setTimeout(resolve, 0))

/** Each page's own listeners on the document: a fresh page's document has none of the last page's. */
const pageListeners: [string, EventListenerOrEventListenerObject][] = []

async function load(start: UiState = ui([], null)) {
  // A fresh page: the old page's listeners are gone with it.
  vi.resetModules()
  fake.listeners.clear()
  const { watchUnread, unreadNow, forgetUnread } = await import('./unread')
  let state = start
  const listeners: ((s: UiState, prev: UiState) => void)[] = []
  const added = vi.spyOn(document, 'addEventListener')
  watchUnread(l => listeners.push(l), () => state)
  for (const [type, l] of added.mock.calls) pageListeners.push([type, l as EventListenerOrEventListenerObject])
  added.mockRestore()
  const visibility = (shown: boolean) => { fake.visible = shown; document.dispatchEvent(new Event('visibilitychange')) }
  return {
    hide: () => visibility(false),
    show: () => visibility(true),
    unread: () => [...unreadNow()].sort(),
    to: (s: UiState) => { const prev = state; state = s; for (const l of listeners) l(s, prev) },
    signIn: (m: string) => { fake.member = m; tell() },
    /** The list read again, as the server has it now (another device's write, a turn that ended while away). */
    list: (chats: Chat[]) => { fake.chats = chats; tell() },
    signOut: () => { forgetUnread() },
  }
}

beforeEach(() => {
  fake.member = undefined; fake.chats = []; fake.writes = []; fake.fail = false; fake.hold = false; fake.held = []; fake.visible = true
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => (fake.visible ? 'visible' : 'hidden'))
})
afterEach(() => {
  localStorage.clear()
  for (const [type, l] of pageListeners.splice(0)) document.removeEventListener(type, l)
  vi.restoreAllMocks()
})

test('a turn that ends on a task that isn\'t open marks it; the open task\'s doesn\'t; opening a task clears it', async () => {
  fake.chats = [chat('refunds', 100, 100), chat('payout', 100, 100)]
  const l = await load()
  l.signIn('m_sam')
  l.to(ui(['refunds', 'payout'], 'payout'))
  await settle()
  l.to(ui([], 'payout'))
  expect(l.unread()).toEqual(['refunds'])
  // On Today no task is open: a turn ending there marks its task too.
  l.to(ui(['payout'], null))
  l.to(ui([], null))
  expect(l.unread()).toEqual(['payout', 'refunds'])
  l.to(ui([], 'refunds'))
  expect(l.unread()).toEqual(['payout'])
  await settle()
  // Leaving it doesn't bring the dot back, even once the list says its answer ended (the open saved a later time).
  l.to(ui([], null))
  l.list(fake.chats.map(c => (c.id === 'refunds' ? { ...c, at: instant(9_000) } : c)))
  expect(l.unread()).toEqual(['payout'])
})

test('the server\'s times mark a task that finished while no tab was open, and opening it on another device clears it here', async () => {
  fake.chats = [chat('refunds', 500, 400), chat('payout', 300, 300), chat('stock', 200, null)]
  const l = await load()
  // Nothing before the list and the person are known.
  expect(l.unread()).toEqual([])
  l.signIn('m_sam')
  expect(l.unread()).toEqual(['refunds', 'stock'])
  // Another device opened refunds: the next list read clears it here.
  l.list(fake.chats.map(c => (c.id === 'refunds' ? { ...c, openedAt: instant(600) } : c)))
  expect(l.unread()).toEqual(['stock'])
  // A turn that ended here while payout wasn't open, then payout opened on the phone: the list's new time clears it.
  l.to(ui(['payout'], null))
  l.to(ui([], null))
  expect(l.unread()).toEqual(['payout', 'stock'])
  l.list(fake.chats.map(c => (c.id === 'payout' ? { ...c, at: instant(700), openedAt: instant(800) } : c)))
  expect(l.unread()).toEqual(['stock'])
  expect(fake.writes).toEqual([])
})

test('opening a task saves it once: not on a redraw, a list read or a run that goes on, and again on the next open', async () => {
  fake.chats = [chat('refunds', 500, 400), chat('payout', 300, 300)]
  const l = await load()
  l.signIn('m_sam')
  l.to(ui([], 'refunds'))
  expect(fake.writes).toEqual(['refunds'])
  // While the write is on its way the dot doesn't flash back, and its answer clears it on the list.
  expect(l.unread()).toEqual([])
  await settle()
  expect(fake.chats.find(c => c.id === 'refunds')!.openedAt!.ms).toBeGreaterThan(500)
  l.to(ui(['refunds'], 'refunds'))
  l.list([...fake.chats])
  l.to(ui(['refunds'], 'refunds'))
  expect(fake.writes).toEqual(['refunds'])
  // Its turn ends while it is open: read as it ends, saved so the person's other devices don't mark it.
  l.to(ui([], 'refunds'))
  expect(fake.writes).toEqual(['refunds', 'refunds'])
  l.to(ui([], 'payout'))
  l.to(ui([], 'refunds'))
  expect(fake.writes).toEqual(['refunds', 'refunds', 'payout', 'refunds'])
  await settle()
  expect(l.unread()).toEqual([])
})

test('a hidden tab reads nothing: its open task is saved as opened only once the person comes back to it', async () => {
  fake.chats = [chat('refunds', 500, 400)]
  const l = await load()
  l.signIn('m_sam')
  l.to(ui([], 'refunds'))
  await settle()
  l.to(ui(['refunds'], 'refunds'))
  l.hide()
  // Its turn ends while the tab is hidden: not saved, so the person's other devices mark it, and this tab does too.
  l.to(ui([], 'refunds'))
  expect(fake.writes).toEqual(['refunds'])
  expect(l.unread()).toEqual(['refunds'])
  l.show()
  expect(fake.writes).toEqual(['refunds', 'refunds'])
  expect(l.unread()).toEqual([])
  await settle()
  // In view again with nothing new: one write per time it comes into view, none per redraw.
  l.to(ui([], 'refunds'))
  expect(fake.writes).toEqual(['refunds', 'refunds'])
})

test('a page restored in a hidden tab saves nothing until it is in view', async () => {
  fake.visible = false
  const l = await load(ui([], 'refunds'))
  l.signIn('m_sam')
  l.list([chat('refunds', 500, 400)])
  expect(fake.writes).toEqual([])
  l.show()
  expect(fake.writes).toEqual(['refunds'])
})

test('two saves for one task on their way at once: the dot stays off until the last one answers', async () => {
  fake.chats = [chat('refunds', 500, 400)]
  fake.hold = true
  const l = await load()
  l.signIn('m_sam')
  l.to(ui([], 'refunds'))
  l.to(ui(['refunds'], 'refunds'))
  // Its turn ends while it is open, after the first save got to the server: saved again, the first still on its way.
  fake.chats = fake.chats.map(c => ({ ...c, at: instant(++fake.clock) }))
  l.to(ui([], 'refunds'))
  expect(fake.writes).toEqual(['refunds', 'refunds'])
  // The first answers with its time from before the turn ended, and the person leaves before the second answers.
  fake.held.shift()!()
  await settle()
  l.to(ui([], null))
  expect(l.unread()).toEqual([])
  fake.held.shift()!()
  await settle()
  expect(l.unread()).toEqual([])
})

test('a reload on a task saves it once the person and the list are known; a chat the server doesn\'t list yet waits for it', async () => {
  const l = await load(ui([], 'refunds'))
  expect(fake.writes).toEqual([])
  l.signIn('m_sam')
  // Signed in, the list still loading: nothing to write yet.
  expect(fake.writes).toEqual([])
  l.list([chat('refunds', 500, 400)])
  expect(fake.writes).toEqual(['refunds'])
  l.list([...fake.chats])
  expect(fake.writes).toEqual(['refunds'])
})

test('a turn that ends before the person is known is kept once they are', async () => {
  fake.chats = [chat('refunds', 100, 100)]
  const l = await load()
  l.to(ui(['refunds'], null))
  l.to(ui([], null))
  l.signIn('m_sam')
  expect(l.unread()).toEqual(['refunds'])
})

test('a write that fails says so in the console; the task stays read while it is open', async () => {
  fake.chats = [chat('refunds', 500, 400)]
  fake.fail = true
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  const l = await load()
  l.signIn('m_sam')
  l.to(ui([], 'refunds'))
  await settle()
  expect(warn).toHaveBeenCalledTimes(1)
  expect(l.unread()).toEqual([])
  // Not saved: the server's time still says not read once it is left.
  l.to(ui([], null))
  expect(l.unread()).toEqual(['refunds'])
  warn.mockRestore()
})

test('sign out removes the list from this browser, and a later change doesn\'t write it back', async () => {
  localStorage.setItem(RETIRED, JSON.stringify({ member: 'm_sam', ids: ['refunds'] }))
  fake.chats = [chat('refunds', 500, 400), chat('payout', 300, 300)]
  const l = await load()
  l.signIn('m_sam')
  l.to(ui(['payout'], null))
  l.to(ui([], null))
  expect(l.unread()).toEqual(['payout', 'refunds'])
  l.signOut()
  expect(l.unread()).toEqual([])
  // The list this browser kept before the server kept the times goes too.
  expect(localStorage.getItem(RETIRED)).toBeNull()
  // The agent still names the person until the page leaves: nothing is marked or saved for them again.
  l.list([...fake.chats])
  l.to(ui([], 'refunds'))
  expect(l.unread()).toEqual([])
  expect(fake.writes).toEqual([])
  expect(localStorage.length).toBe(0)
})

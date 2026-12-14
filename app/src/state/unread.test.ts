// @vitest-environment jsdom
// The tasks finished and not read yet, as the store follows them. Ways it could break, written first:
//  - a task whose turn ends while another task is open (or no task is) gets no dot, or the open task gets one;
//  - opening a task, or finding it open once the person is known (a reload), doesn't clear its dot;
//  - the list isn't kept for a reload, or one person's list shows for another in the same browser;
//  - a list kept in a shape this version can't read stops the app;
//  - signing out leaves the person's task ids in this browser, or a later change writes them back.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { UiState } from './store-types'

const fake = vi.hoisted(() => ({ member: undefined as string | undefined, listeners: new Set<() => void>() }))
vi.mock('../agent', () => ({
  agent: {
    read: () => ({ resources: { meta: { status: fake.member === undefined ? 'loading' : 'ready' } }, chat: { chats: [] } }),
    me: () => (fake.member === undefined ? null : { memberId: fake.member }),
    subscribe: (l: () => void) => { fake.listeners.add(l); return () => fake.listeners.delete(l) },
  },
}))

const KEY = 'inhouse.ui.unread'
/** A run whose send is still on its way: the task is working. */
const working = { runId: null, turnId: null, token: 0, sent: [], sends: 1, asked: null }
/** The store's state as far as the follower reads it: the tasks working, and the task on screen (none on Today). */
const ui = (tasks: string[], open: string | null): UiState =>
  ({ runs: Object.fromEntries(tasks.map(id => [id, working])), views: {}, page: open === null ? 'today' : 'chats', chatList: false, chatId: open, fresh: false }) as unknown as UiState

async function load() {
  // A fresh page: the old page's listeners are gone with it.
  vi.resetModules()
  fake.listeners.clear()
  const { watchUnread, unreadNow, forgetUnread } = await import('./unread')
  let state = ui([], null)
  const listeners: ((s: UiState, prev: UiState) => void)[] = []
  watchUnread(l => listeners.push(l), () => state)
  return {
    unread: () => [...unreadNow()].sort(),
    to: (s: UiState) => { const prev = state; state = s; for (const l of listeners) l(s, prev) },
    signIn: (m: string) => { fake.member = m; for (const l of fake.listeners) l() },
    signOut: () => { fake.member = undefined; forgetUnread(); for (const l of fake.listeners) l() },
  }
}

beforeEach(() => { fake.member = undefined })
afterEach(() => localStorage.clear())

test('a turn that ends on a task that isn\'t open marks it; the open task\'s doesn\'t; opening a task clears it', async () => {
  const l = await load()
  l.signIn('m_sam')
  l.to(ui(['refunds', 'payout'], 'payout'))
  l.to(ui([], 'payout'))
  expect(l.unread()).toEqual(['refunds'])
  // On Today no task is open: a turn ending there marks its task too.
  l.to(ui(['payout'], null))
  l.to(ui([], null))
  expect(l.unread()).toEqual(['payout', 'refunds'])
  l.to(ui([], 'refunds'))
  expect(l.unread()).toEqual(['payout'])
})

test('kept in this browser for the same person, and only for them', async () => {
  let l = await load()
  l.signIn('m_sam')
  l.to(ui(['refunds'], null))
  l.to(ui([], null))
  // A reload: the same person finds the dot; the task open on arrival is read.
  l = await load()
  l.signIn('m_sam')
  expect(l.unread()).toEqual(['refunds'])
  l = await load()
  l.to(ui([], 'refunds'))
  l.signIn('m_sam')
  expect(l.unread()).toEqual([])
  expect(JSON.parse(localStorage.getItem(KEY) ?? 'null')).toEqual({ member: 'm_sam', ids: [] })
  // Another person in the same browser starts with none of Sam's.
  localStorage.setItem(KEY, JSON.stringify({ member: 'm_sam', ids: ['refunds'] }))
  l = await load()
  l.signIn('m_ana')
  expect(l.unread()).toEqual([])
})

test('a turn that ends before the person is known is kept once they are; a garbled list starts empty', async () => {
  localStorage.setItem(KEY, '{not json')
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  const l = await load()
  l.to(ui(['refunds'], null))
  l.to(ui([], null))
  expect(localStorage.getItem(KEY)).toBe('{not json')
  l.signIn('m_sam')
  expect(l.unread()).toEqual(['refunds'])
  expect(warn).toHaveBeenCalledTimes(1)
  warn.mockRestore()
})

test('sign out removes the list from this browser, and a later change doesn\'t write it back', async () => {
  const l = await load()
  l.signIn('m_sam')
  l.to(ui(['refunds'], null))
  l.to(ui([], null))
  expect(localStorage.getItem(KEY)).not.toBeNull()
  l.signOut()
  expect(l.unread()).toEqual([])
  expect(localStorage.getItem(KEY)).toBeNull()
  // The store clears its runs on the way out: nothing is saved for nobody.
  l.to(ui(['payout'], null))
  l.to(ui([], null))
  expect(localStorage.getItem(KEY)).toBeNull()
})

// The saved chat list (chat-snapshot.ts) that the sidebar paints on a reload. Ways it could go wrong, written first:
//  - it shows to a member it wasn't saved for (or before the app knows who is signed in: there is no way to ask for it then), or outlives Sign out, a 401 or another member signing in;
//  - it saves what only the live list should hold (a message, a title past the first page), or what it saved doesn't come
//    back as it was (an id, a title, a time, a pin);
//  - a shape from another build, or one cut off by storage, is taken as if it were this one's, or breaks the page;
//  - a storage that refuses (private windows) takes the page down, or does so silently.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, test as it, vi } from 'vitest'
import { runs } from '../../shared/testing/prop-runs'
import { instantOf } from '../lib/format'
import { CHAT_SNAPSHOT_KEY, SNAPSHOT_MAX, dropOtherMembersSnapshot, forgetChatSnapshot, paintedChats, saveChatSnapshot } from './chat-snapshot'
import type { ChatEntry } from './store-types'

function memory(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init))
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v) }, removeItem: (k: string) => { m.delete(k) }, m }
}
const refusing = {
  getItem: () => { throw new Error('SecurityError') }, setItem: () => { throw new Error('QuotaExceededError') }, removeItem: () => { throw new Error('SecurityError') },
}
const chat = (id: string, title: string, ms: number, pinned = false): ChatEntry => ({ id, title, at: instantOf(ms), ...(pinned ? { pinned } : {}) })
const AVA = 'm_ava'
const BEN = 'm_ben'

const entryArb = fc.record({
  id: fc.string({ minLength: 1 }), title: fc.string(), ms: fc.integer({ min: 0, max: 4_000_000_000_000 }), pinned: fc.boolean(),
}).map(c => chat(c.id, c.title, c.ms, c.pinned))
const chatsArb = fc.array(entryArb, { maxLength: SNAPSHOT_MAX + 20 })
const view = (list: readonly ChatEntry[]) => list.map(c => ({ id: c.id, title: c.title, ms: c.at.ms, pinned: !!c.pinned }))

describe('a round trip', () => {
  test.prop([chatsArb], { numRuns: runs('default') })('what a member saved comes back for that member, in order, to the first page', chats => {
    const s = memory()
    saveChatSnapshot(AVA, chats, s)
    expect(view(paintedChats(AVA, s))).toEqual(view(chats.slice(0, SNAPSHOT_MAX)))
  })

  test.prop([chatsArb, fc.string({ minLength: 1 })], { numRuns: runs('default') })('another member is shown nothing, however the list was saved', (chats, other) => {
    fc.pre(other !== AVA)
    const s = memory()
    saveChatSnapshot(AVA, chats, s)
    expect(paintedChats(other, s)).toEqual([])
  })

  it('keeps ids, titles, times and pins only: a chat entry\'s other fields are never written', () => {
    const s = memory()
    saveChatSnapshot(AVA, [{ ...chat('c1', 'Reorder check', 1000, true), naming: true, made: true }], s)
    expect(JSON.parse(s.m.get(CHAT_SNAPSHOT_KEY)!)).toEqual({ v: 1, member: AVA, chats: [{ id: 'c1', title: 'Reorder check', at: 1000, pinned: true }] })
  })

  it('a later save replaces the earlier one, another member\'s included', () => {
    const s = memory()
    saveChatSnapshot(AVA, [chat('a', 'Ava task', 1)], s)
    saveChatSnapshot(BEN, [chat('b', 'Ben task', 2)], s)
    expect(paintedChats(AVA, s)).toEqual([])
    expect(view(paintedChats(BEN, s))).toEqual([{ id: 'b', title: 'Ben task', ms: 2, pinned: false }])
  })
})

describe('what removes it', () => {
  it('Sign out and a 401 (forget) leave nothing to paint, for anyone', () => {
    const s = memory()
    saveChatSnapshot(AVA, [chat('a', 'Ava task', 1)], s)
    forgetChatSnapshot(s)
    expect(paintedChats(AVA, s)).toEqual([])
    expect(s.m.size).toBe(0)
  })

  it('a different member signing in removes the last member\'s list, and keeps their own', () => {
    const s = memory()
    saveChatSnapshot(AVA, [chat('a', 'Ava task', 1)], s)
    dropOtherMembersSnapshot(AVA, s)
    expect(paintedChats(AVA, s)).toHaveLength(1)
    dropOtherMembersSnapshot(BEN, s)
    expect(s.m.size).toBe(0)
  })
})

describe('what it refuses to read', () => {
  const stored = (v: unknown) => memory({ [CHAT_SNAPSHOT_KEY]: typeof v === 'string' ? v : JSON.stringify(v) })
  const good = { v: 1, member: AVA, chats: [{ id: 'a', title: 'Ava task', at: 5, pinned: false }] }

  it('reads its own version', () => { expect(paintedChats(AVA, stored(good))).toHaveLength(1) })

  it.each([
    ['an unknown version', { ...good, v: 2 }],
    ['an older version', { ...good, v: 0 }],
    ['no version', { member: AVA, chats: good.chats }],
    ['no member', { v: 1, chats: good.chats }],
    ['an empty member', { ...good, member: '' }],
    ['chats that aren\'t a list', { ...good, chats: 'x' }],
    ['a chat with no title', { ...good, chats: [{ id: 'a', at: 5, pinned: false }] }],
    ['a chat with a time that isn\'t a number', { ...good, chats: [{ id: 'a', title: 't', at: '5', pinned: false }] }],
    ['a chat with an infinite time', '{"v":1,"member":"m_ava","chats":[{"id":"a","title":"t","at":1e999,"pinned":false}]}'],
    ['a chat with a time past what a date can hold', { ...good, chats: [{ id: 'a', title: 't', at: 1e20, pinned: false }] }],
    ['a chat one millisecond past the last date', { ...good, chats: [{ id: 'a', title: 't', at: 8_640_000_000_000_001, pinned: false }] }],
    ['a chat with a pin that isn\'t true or false', { ...good, chats: [{ id: 'a', title: 't', at: 5, pinned: 1 }] }],
    ['a list', [good]],
    ['null', null],
    ['text that isn\'t JSON', '{"v":1,'],
    ['an empty string', ''],
  ])('drops %s whole, so nothing half-read shows', (_name, value) => {
    expect(paintedChats(AVA, stored(value))).toEqual([])
  })

  it('removes a list it can\'t read, and keeps the last date there is', () => {
    const bad = stored({ ...good, chats: [{ id: 'a', title: 't', at: 1e20, pinned: false }] })
    expect(paintedChats(AVA, bad)).toEqual([])
    expect(bad.m.size).toBe(0)
    expect(paintedChats(AVA, stored({ ...good, chats: [{ id: 'a', title: 't', at: 8.64e15, pinned: false }] }))).toHaveLength(1)
  })

  it('paints rows shaped as the live list\'s, so one it lands unchanged keeps its render', () => {
    expect(paintedChats(AVA, stored(good))).toEqual([{ id: 'a', title: 'Ava task', at: instantOf(5), pinned: false, naming: false }])
  })

  it('reads no more than the first page, however long the stored list is', () => {
    const many = { ...good, chats: Array.from({ length: SNAPSHOT_MAX + 30 }, (_, i) => ({ id: `c${i}`, title: `t${i}`, at: i, pinned: false })) }
    expect(paintedChats(AVA, stored(many))).toHaveLength(SNAPSHOT_MAX)
  })
})

describe('a storage that refuses', () => {
  it('paints nothing, saves nothing and says so each time, never throwing', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(paintedChats(AVA, refusing)).toEqual([])
    expect(() => saveChatSnapshot(AVA, [chat('a', 't', 1)], refusing)).not.toThrow()
    expect(() => forgetChatSnapshot(refusing)).not.toThrow()
    expect(() => dropOtherMembersSnapshot(AVA, refusing)).not.toThrow()
    expect(warn).toHaveBeenCalledTimes(4)
    warn.mockRestore()
  })
})

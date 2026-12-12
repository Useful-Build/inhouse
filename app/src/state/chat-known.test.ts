// Whether the open chat id is judged unknown (and the app opens another chat in its place). Ways it could break, written first:
//  - a chat link opened in a fresh tab is judged unknown while the chat list is still on its way (the list is empty until
//    route 22 answers), so the link is replaced by New chat before the chat can show;
//  - a truly unknown id is never judged once the list is in (a stale or deleted link keeps its notice and its redirect);
//  - a failed list read judges every link unknown (the person's chat is bounced because the network blinked);
//  - the demo (no server list; its Loading scenario) changes: it is judged as before, so its checks hold.
import { describe, expect, test } from 'vitest'
import { isChatUnknown, waitsToMoveOn } from './chat-known'

const base = { page: 'chats', chatList: false, openKey: 'c_x', ids: ['c_a'], serverList: 'ready' as 'loading' | 'ready' | 'error' | null, looked: true }

describe('isChatUnknown', () => {
  test('a link to a chat the list lacks is unknown once the list has loaded', () => {
    expect(isChatUnknown(base)).toBe(true)
  })
  test('a chat the list lacks may be past its first page: it is not judged until route 24 has been asked about it', () => {
    expect(isChatUnknown({ ...base, looked: false })).toBe(false)
    expect(isChatUnknown({ ...base, looked: true })).toBe(true)
  })
  test('a chat route 24 found is in the list by then, so it is known', () => {
    expect(isChatUnknown({ ...base, ids: ['c_a', 'c_x'], looked: true })).toBe(false)
  })
  test('a link to a chat the list has is known', () => {
    expect(isChatUnknown({ ...base, openKey: 'c_a' })).toBe(false)
  })
  test('while the server list is loading, nothing is judged unknown (the fresh-tab link)', () => {
    expect(isChatUnknown({ ...base, ids: [], serverList: 'loading' })).toBe(false)
  })
  test('a failed list read judges nothing either', () => {
    expect(isChatUnknown({ ...base, ids: [], serverList: 'error' })).toBe(false)
  })
  test('with no server list (the demo) it is judged by the entries alone, loading or not', () => {
    expect(isChatUnknown({ ...base, serverList: null, looked: false })).toBe(true)
  })
  test('other pages, the list of chats and a new chat are never unknown', () => {
    expect(isChatUnknown({ ...base, page: 'today' })).toBe(false)
    expect(isChatUnknown({ ...base, chatList: true })).toBe(false)
    expect(isChatUnknown({ ...base, openKey: null })).toBe(false)
  })
})

// The thread of a chat whose read found it gone waits in its loading state only while the app is about to move on from it.
// It would break if a chat the list still shows (a listed chat that 404s) waited: the app never moves on from a listed chat,
// so the skeleton would stay for good, with no error line and no Try again.
describe('waitsToMoveOn', () => {
  const lists = ['loading', 'ready', 'error', null] as const
  test('with the list in, the thread waits exactly when the app moves on from the chat', () => {
    for (const gone of [true, false]) for (const listed of [true, false]) {
      const unknown = isChatUnknown({ ...base, ids: listed ? ['c_a', 'c_x'] : ['c_a'], looked: gone })
      expect(waitsToMoveOn({ gone, listed, serverList: 'ready' }) && !unknown, `gone ${gone}, listed ${listed}`).toBe(false)
    }
  })
  test('a chat the list still shows never waits, whatever its read said: it shows the failed state with Try again', () => {
    for (const serverList of lists) expect(waitsToMoveOn({ gone: true, listed: true, serverList })).toBe(false)
  })
  test('a gone chat the list lacks waits while the list loads or is in, and not once the list failed (nothing moves on)', () => {
    expect(waitsToMoveOn({ gone: true, listed: false, serverList: 'loading' })).toBe(true)
    expect(waitsToMoveOn({ gone: true, listed: false, serverList: 'ready' })).toBe(true)
    expect(waitsToMoveOn({ gone: true, listed: false, serverList: 'error' })).toBe(false)
  })
  test('a chat not found gone never waits', () => {
    for (const serverList of lists) for (const listed of [true, false]) expect(waitsToMoveOn({ gone: false, listed, serverList })).toBe(false)
  })
})

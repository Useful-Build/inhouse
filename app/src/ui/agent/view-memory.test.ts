// @vitest-environment jsdom
// The reader's place and open controls per chat, for this tab. Ways it could break, written first:
//  - a place or an open control leaks from one chat into another, or is read where no chat is open;
//  - a chat left at the end (null) keeps an older place, so it comes back somewhere the reader no longer was;
//  - a chat's row keys go when its thread leaves the screen, are shared with another chat, or outlive its place (or the
//    place outlives them), so the place names a row that no longer has that name;
//  - the memory grows past the chats the app keeps, or forgets the chat used last before the one left longest ago;
//  - a control's remembered state changes while it is open (read once, as it mounts), or forgetting leaves something.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { KEEP_OPENED } from '../../state/history-keep'
import { ViewChat, forgetViews, keepPlace, placeOf, rowKeysIn, useKeptOpen } from './view-memory'

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root: ReturnType<typeof createRoot> | null = null
beforeEach(() => forgetViews())
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = '' })

/** Mounts one control `key` in chat `chat` (null: no chat open) and gives what it read and its `keep`. */
function mount(chat: string | null, key: string) {
  const seen: { was?: boolean; keep?: (open: boolean) => void } = {}
  function Probe() { const k = useKeptOpen(key); seen.was = k.was; seen.keep = k.keep; return null }
  act(() => root?.unmount())
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  act(() => root!.render(createElement(ViewChat, { value: chat }, createElement(Probe))))
  return seen as { was: boolean; keep: (open: boolean) => void }
}

test('a place is kept per chat, and the end (null) clears it', () => {
  keepPlace('a', { row: 'a.1', offset: 40 })
  keepPlace('b', { row: 'b.3', offset: -12 })
  expect(placeOf('a')).toEqual({ row: 'a.1', offset: 40 })
  expect(placeOf('b')).toEqual({ row: 'b.3', offset: -12 })
  expect(placeOf('c')).toBeNull()
  keepPlace('a', null)
  expect(placeOf('a')).toBeNull()
  expect(placeOf('b')).toEqual({ row: 'b.3', offset: -12 })
})

test('as many chats as the app keeps are remembered: the one left longest ago goes first', () => {
  for (let i = 0; i < KEEP_OPENED; i++) keepPlace(`c${i}`, { row: 'r', offset: i })
  // c0 is used again, so c1 is now the one left longest ago.
  keepPlace('c0', { row: 'r', offset: 100 })
  keepPlace('new', { row: 'r', offset: 7 })
  expect(placeOf('c1')).toBeNull()
  expect(placeOf('c0')).toEqual({ row: 'r', offset: 100 })
  expect(placeOf('new')).toEqual({ row: 'r', offset: 7 })
  for (let i = 2; i < KEEP_OPENED; i++) expect(placeOf(`c${i}`), `c${i}`).toEqual({ row: 'r', offset: i })
})

test("a chat's row keys are its own, and go with its place: the chat left longest ago first, and all when forgotten", () => {
  rowKeysIn('a').set('m1', 'turn:top:m1')
  keepPlace('a', { row: 'turn:top:m1', offset: -8 })
  expect(rowKeysIn('b').size, 'another chat').toBe(0)
  for (let i = 0; i < KEEP_OPENED - 2; i++) rowKeysIn(`c${i}`)
  expect(rowKeysIn('a').get('m1'), 'as many chats as the app keeps').toBe('turn:top:m1')
  // Chat a was just read, so b is the one left longest ago, then c0 and on: a goes last.
  for (let i = 0; i < KEEP_OPENED - 1; i++) rowKeysIn(`d${i}`)
  expect(placeOf('a')).toEqual({ row: 'turn:top:m1', offset: -8 })
  rowKeysIn('one more')
  expect(placeOf('a'), 'its place').toBeNull()
  expect(rowKeysIn('a').size, 'its row keys').toBe(0)

  rowKeysIn('a').set('m1', 'turn:top:m1')
  forgetViews()
  expect(rowKeysIn('a').size, 'forgotten').toBe(0)
})

test('a control remembers being open in its own chat only, read as it mounts', () => {
  const first = mount('a', 'steps:t1')
  expect(first.was).toBe(false)
  act(() => first.keep(true))
  expect(mount('a', 'steps:t1').was, 'back in chat a').toBe(true)
  expect(mount('a', 'steps:t2').was, 'another control').toBe(false)
  expect(mount('b', 'steps:t1').was, 'the same name in another chat').toBe(false)
  const again = mount('a', 'steps:t1')
  act(() => again.keep(false))
  expect(again.was, 'read once, as it mounted').toBe(true)
  expect(mount('a', 'steps:t1').was, 'closed before the reader left').toBe(false)
})

test('with no chat open nothing is remembered', () => {
  const none = mount(null, 'long:m1')
  act(() => none.keep(true))
  expect(mount(null, 'long:m1').was).toBe(false)
})

test('forgetting drops every place and every open control', () => {
  keepPlace('a', { row: 'a.1', offset: 40 })
  const k = mount('a', 'sources:p1')
  act(() => k.keep(true))
  forgetViews()
  expect(placeOf('a')).toBeNull()
  expect(mount('a', 'sources:p1').was).toBe(false)
})

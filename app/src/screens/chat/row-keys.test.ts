// The thread's row keys (row-keys.ts). Ways it could fail, written first:
//  - a page that starts part way into a turn keys that turn by "no question yet", and when the earlier page brings its
//    question and first parts the key changes: the row is drawn again, Message Scroller loses the row it holds the view
//    on, and the view jumps into the new page;
//  - two pages that each start part way into a turn give both turns the same key;
//  - the turn the person waits for loses the key its row had from Send when its first part arrives;
//  - a question or an event row is keyed by anything but its own key.
import { describe, expect, test } from 'vitest'
import type { KeyedBlock } from './row-keys'
import { threadRowKeys } from './row-keys'

const q = (key: string): KeyedBlock => ({ kind: 'user', key })
const turn = (...ids: string[]): KeyedBlock => ({ kind: 'turn', ids })

describe('threadRowKeys', () => {
  test('a turn cut by a page keeps its key when the earlier page brings its question and first parts', () => {
    const kept = new Map<string, string>()
    // The newest page starts on the last two parts of a turn.
    const first = threadRowKeys([turn('a3', 'a4'), q('u2'), turn('b1')], false, kept)
    // The earlier page lands: the turn's question and first parts, and a whole turn before them.
    const both = threadRowKeys([q('u0'), turn('x1'), q('u1'), turn('a1', 'a2', 'a3', 'a4'), q('u2'), turn('b1')], false, kept)
    expect(both.slice(3)).toEqual(first)
    // Without the kept keys (as before), the row would take its question's key and be drawn again.
    expect(threadRowKeys([q('u1'), turn('a1', 'a2', 'a3', 'a4')], false, new Map())[1]).not.toBe(first[0])
  })

  test('two pages that each start part way into a turn give the two turns different keys', () => {
    const kept = new Map<string, string>()
    const newest = threadRowKeys([turn('a3', 'a4'), q('u2'), turn('b1')], false, kept)
    const two = threadRowKeys([turn('c5', 'c6'), q('u1'), turn('a1', 'a2', 'a3', 'a4'), q('u2'), turn('b1')], false, kept)
    expect(two[2]).toBe(newest[0])
    expect(new Set(two).size).toBe(two.length)
  })

  test('the turn the person waits for keeps the key its row had from Send when its first part arrives', () => {
    const kept = new Map<string, string>()
    const waiting = threadRowKeys([q('u1'), turn('a1'), q('u2')], true, kept)
    const arrived = threadRowKeys([q('u1'), turn('a1'), q('u2'), turn('b1')], true, kept)
    expect(arrived).toEqual(waiting)
    const more = threadRowKeys([q('u1'), turn('a1'), q('u2'), turn('b1', 'b2')], true, kept)
    expect(more).toEqual(waiting)
  })

  test('questions and events are keyed by their own keys; turns after a question count from it', () => {
    expect(threadRowKeys([q('u1'), turn('a1'), { kind: 'event', id: 'e1' }, turn('a2')], false, new Map()))
      .toEqual(['u1', 'turn:u1:0', 'e1', 'turn:u1:1'])
  })
})

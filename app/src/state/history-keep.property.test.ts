// Which chat pages this tab keeps (history-keep.ts). Ways it could fail, written first:
//  - an 11th opened chat leaves 11 kept, or drops one of the 10 most recently opened instead of the oldest;
//  - chats passed over by a pointer (read ahead) push opened chats out, or pile up past 5;
//  - a chat is kept twice (opened and read ahead), or an opened chat is dropped as a read-ahead one;
//  - a chat that is on screen or still being read is dropped, or is forgotten for good once it stops being busy;
//  - a fourth read ahead starts while 3 are out, or a read that ended still counts as out;
//  - clearing leaves a chat or a read that the person before would have had.
// The oracle for the property is worked out here from the operations, never by asking the keep.
import { fc, test } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import { runs } from '../../shared/testing/prop-runs'
import { HistoryKeep, KEEP_AHEAD, KEEP_OPENED, READS_AHEAD_AT_ONCE } from './history-keep'

const params = { numRuns: runs('default') }
const op = fc.record({ kind: fc.constantFrom('open', 'ahead', 'ahead-fails'), id: fc.integer({ min: 0, max: 17 }).map(n => `c${n}`) })

describe('HistoryKeep', () => {
  test.prop([fc.array(op, { maxLength: 60 })], params)('keeps the 10 most recently opened chats and at most 5 others, each once', ops => {
    const keep = new HistoryKeep()
    const opened: string[] = []
    for (const o of ops) {
      if (o.kind === 'open') { keep.open(o.id); opened.unshift(o.id) }
      else if (keep.mayReadAhead(o.id)) { keep.readingAhead(o.id); keep.readAhead(o.id, o.kind === 'ahead') }
      keep.over(() => false)
    }
    const held = keep.held()
    expect(new Set(held).size, 'a chat is kept once').toBe(held.length)
    expect(held.length).toBeLessThanOrEqual(KEEP_OPENED + KEEP_AHEAD)
    const recent = [...new Set(opened)].slice(0, KEEP_OPENED)
    for (const id of recent) expect(held, `${id} was opened recently`).toContain(id)
    expect(held.filter(id => !recent.includes(id)).length, 'chats only read ahead').toBeLessThanOrEqual(KEEP_AHEAD)
  })

  test('the 11th opened chat drops the oldest one, and showing a chat again makes it the newest', () => {
    const keep = new HistoryKeep()
    for (let i = 0; i < 10; i++) keep.open(`c${i}`)
    keep.open('c0')
    keep.open('c10')
    expect(keep.over(() => false)).toEqual(['c1'])
    expect(keep.held()[0]).toBe('c10')
    expect(keep.held()).toContain('c0')
  })

  test('chats read ahead never push opened ones out, and past 5 the oldest read-ahead one goes', () => {
    const keep = new HistoryKeep()
    for (let i = 0; i < 10; i++) keep.open(`o${i}`)
    const dropped: string[] = []
    for (let i = 0; i < 8; i++) { keep.readingAhead(`a${i}`); keep.readAhead(`a${i}`, true); dropped.push(...keep.over(() => false)) }
    expect(dropped).toEqual(['a0', 'a1', 'a2'])
    expect(keep.held().filter(id => id.startsWith('o'))).toHaveLength(10)
  })

  test('a chat read ahead and then opened is one of the opened, and a read that opened meanwhile does not become a read-ahead one', () => {
    const keep = new HistoryKeep()
    keep.readingAhead('a')
    keep.open('a')
    keep.readAhead('a', true)
    expect(keep.held()).toEqual(['a'])
    expect(keep.wasOpened('a')).toBe(true)
    keep.readingAhead('b')
    keep.readAhead('b', true)
    keep.open('b')
    expect(keep.held()).toEqual(['b', 'a'])
  })

  test('a busy chat is never dropped and counts toward the 10: the others make room for it', () => {
    const keep = new HistoryKeep()
    for (let i = 0; i < 11; i++) keep.open(`c${i}`)
    expect(keep.over(id => id === 'c0')).toEqual(['c1'])
    expect(keep.held()).toHaveLength(KEEP_OPENED)
    expect(keep.held()).toContain('c0')
    expect(keep.over(() => false)).toEqual([])
  })

  test('3 reads ahead may be out at once; each that ends, read or not, frees its place, and one chat has one read', () => {
    const keep = new HistoryKeep()
    for (let i = 0; i < READS_AHEAD_AT_ONCE; i++) { expect(keep.mayReadAhead(`c${i}`)).toBe(true); keep.readingAhead(`c${i}`) }
    expect(keep.mayReadAhead('c3')).toBe(false)
    keep.readAhead('c1', false)
    expect(keep.readsOut()).toBe(2)
    expect(keep.mayReadAhead('c3')).toBe(true)
    expect(keep.mayReadAhead('c0'), 'one read per chat').toBe(false)
    expect(keep.held(), 'a read that failed keeps nothing').toEqual([])
  })

  test('clearing forgets every chat and every read', () => {
    const keep = new HistoryKeep()
    keep.open('a')
    keep.readingAhead('b')
    keep.clear()
    expect(keep.held()).toEqual([])
    expect(keep.readsOut()).toBe(0)
    expect(keep.wasOpened('a')).toBe(false)
  })
})

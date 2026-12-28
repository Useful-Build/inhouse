// A change shown as one sentence with its old and new words marked. Ways it could fail: a word is left out or out of order,
// so an admin approves words the card didn't show; a changed space or line break goes unseen.
// Who said a memory and when. Ways it could fail: a source this page doesn't know is cut or lost, someone who left reads as
// "A", the person's own memory names them, or a date takes a weekday.
import { expect } from 'vitest'
import { fc, test } from '@fast-check/vitest'
import type { MemoryLine } from '../../agent/types'
import { memoryBy, previousWords, proposedBy, wordDiff } from './words'

const words = fc.array(fc.constantFrom('a', 'b', 'c', 'd', 'e'), { minLength: 1, maxLength: 8 }).map(w => w.join(' '))
test.prop([words, words])('a marked change always holds the old words and the new ones, in order', (was, now) => {
  const parts = wordDiff(was, now)
  if (parts === null) return
  const without = (kind: string) => parts.filter(p => p.kind !== kind).map(p => p.text).join(' ')
  expect([without('new'), without('old')]).toEqual([was, now])
})

test('a small change is marked in place; one that changes a space or a line break never is', () => {
  expect(wordDiff('under 21 days', 'under 28 days')).toEqual([{ kind: 'same', text: 'under' }, { kind: 'old', text: '21' }, { kind: 'new', text: '28' }, { kind: 'same', text: 'days' }])
  expect(wordDiff('a b c', 'a  b c')).toBeNull()
  expect(wordDiff('a b\nc', 'a b c')).toBeNull()
})

const at = (day: number) => { const ms = Date.UTC(2026, 10, day, 12); return { iso: new Date(ms).toISOString(), ms } }
const now = at(16).ms
const said = (source: string, day?: number): MemoryLine => ({ key: 'k', text: 't', source, rev: 1, ...(day === undefined ? {} : { at: at(day) }) })

test('who said a memory and when: a first name, "You" for your own, and a day with no weekday', () => {
  expect(memoryBy(said('Sam Mercer told your Inhouse agent in a task', 15), now, false)).toBe('Sam, Nov 15')
  expect(memoryBy(said('Sam told your Inhouse agent in a chat', 16), now, false)).toBe('Sam, today')
  expect(memoryBy(said('Sam Mercer told your Inhouse agent in a task', 15), now, true)).toBe('You, Nov 15')
  expect(memoryBy(said('A former member told your Inhouse agent in a task', 2), now, false)).toBe('A former member, Nov 2')
  expect(memoryBy(said('Your Inhouse agent saved this during a routine', 2), now, false)).toBe('From a routine, Nov 2')
  // One this page doesn't know stays whole.
  expect(memoryBy(said('Added during setup'), now, false)).toBe('Added during setup')
})

test('who proposed what waits', () => {
  expect(proposedBy(said('Sam Mercer told your Inhouse agent in a task', 15), now)).toBe('Sam, in a task on Nov 15')
  expect(proposedBy(said('Sam told your Inhouse agent in a task', 16), now)).toBe('Sam, in a task today')
  expect(proposedBy(said('Sam told your Inhouse agent in a task'), now)).toBe('Sam, in a task')
  expect(proposedBy(said('Your Inhouse agent saved this during a routine', 15), now)).toBe('From a routine, Nov 15')
})

test("the words before are a sentence of their own, whether or not they were saved with a full stop", () => {
  const p = (text: string, approvedBy: string) => previousWords({ text, approvedBy, at: at(7) }, now)
  expect(p('We restock on Fridays', 'Sam Mercer')).toEqual({ was: 'Before: We restock on Fridays.', approved: 'Approved by Sam, Nov 7' })
  expect(p('Say "hello."', 'A former member')).toEqual({ was: 'Before: Say "hello."', approved: 'Approved by a former member, Nov 7' })
})

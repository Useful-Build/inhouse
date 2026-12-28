// A change shown as one sentence with its old and new words marked. Ways it could fail: a word is left out or out of order,
// so an admin approves words the card didn't show; a changed space or line break goes unseen.
import { expect } from 'vitest'
import { fc, test } from '@fast-check/vitest'
import { wordDiff } from './words'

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

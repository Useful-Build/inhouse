import { expect, test } from 'vitest'
import { focusAtEnd } from './focus-field'

/** A field that remembers what was done to it, with the caret at 0 as a browser leaves it after a prefill. */
const field = (value: string) => {
  const calls: string[] = []
  return {
    calls, value,
    focus: () => { calls.push('focus') },
    setSelectionRange: (a: number, b: number) => { calls.push(`select ${a}-${b}`) },
  }
}

test('focuses the field and puts the caret after a prefilled text', () => {
  const el = field('Change the weekly report so it goes out on Fridays.')
  focusAtEnd(el)
  expect(el.calls).toEqual(['focus', `select ${el.value.length}-${el.value.length}`])
})

test('an empty field gets its caret at 0', () => {
  const el = field('')
  focusAtEnd(el)
  expect(el.calls).toEqual(['focus', 'select 0-0'])
})

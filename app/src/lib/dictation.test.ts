import { fc, test as fcTest } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { insertAtCursor } from './dictation'

describe('insertAtCursor', () => {
  it('puts the text at the cursor with a space on each side that needs one', () => {
    expect(insertAtCursor('Check this: please', 'the order', 11, 11)).toEqual({ value: 'Check this: the order please', caret: 'Check this: the order'.length })
  })
  it('replaces a selection, and needs no space at the ends or beside one', () => {
    expect(insertAtCursor('', 'hello', 0, 0)).toEqual({ value: 'hello', caret: 5 })
    expect(insertAtCursor('a b', 'x', 1, 2)).toEqual({ value: 'a x b', caret: 3 })
    expect(insertAtCursor('end ', 'x', 4, 4)).toEqual({ value: 'end x', caret: 5 })
  })
  it('puts no space before punctuation that follows', () => {
    expect(insertAtCursor('Where is ?', 'order 48213', 9, 9).value).toBe('Where is order 48213?')
    expect(insertAtCursor('a, b', 'x', 1, 1).value).toBe('a x, b')
    expect(insertAtCursor('(a)', 'x', 2, 2).value).toBe('(a x)')
  })
  it('clamps a cursor past the end of a field that got shorter', () => {
    expect(insertAtCursor('ab', 'x', 50, 60)).toEqual({ value: 'ab x', caret: 4 })
  })
  fcTest.prop([fc.string(), fc.string({ minLength: 1 }).filter(t => t.trim() === t), fc.nat(40), fc.nat(40)])('keeps every character of the field and the text, in order', (value, text, a, b) => {
    const r = insertAtCursor(value, text, a, Math.max(a, b))
    const s = Math.min(a, value.length)
    const e = Math.min(Math.max(a, b), value.length)
    expect(r.value.startsWith(value.slice(0, s))).toBe(true)
    expect(r.value.endsWith(value.slice(e))).toBe(true)
    expect(r.value.slice(0, r.caret).endsWith(text)).toBe(true)
  })
})

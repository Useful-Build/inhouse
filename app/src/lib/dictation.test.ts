import { fc, test as fcTest } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { AgentError } from '../agent/types'
import { clock, dictationErrorText, insertAtCursor } from './dictation'

describe('insertAtCursor', () => {
  it('puts the text at the cursor with a space on each side that needs one', () => {
    expect(insertAtCursor('Check this: please', 'the order', 11, 11)).toEqual({ value: 'Check this: the order please', caret: 'Check this: the order'.length })
  })
  it('replaces a selection, and needs no space at the ends or beside one', () => {
    expect(insertAtCursor('', 'hello', 0, 0)).toEqual({ value: 'hello', caret: 5 })
    expect(insertAtCursor('a b', 'x', 1, 2)).toEqual({ value: 'a x b', caret: 3 })
    expect(insertAtCursor('end ', 'x', 4, 4)).toEqual({ value: 'end x', caret: 5 })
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

describe('clock', () => {
  it('reads m:ss', () => {
    expect(clock(0)).toBe('0:00')
    expect(clock(7)).toBe('0:07')
    expect(clock(60)).toBe('1:00')
  })
})

describe('dictationErrorText', () => {
  it('names a blocked microphone, a missing one and the server refusals', () => {
    expect(dictationErrorText(new DOMException('x', 'NotAllowedError'))).toMatch(/blocked/)
    expect(dictationErrorText(new DOMException('x', 'NotFoundError'))).toMatch(/microphone/)
    expect(dictationErrorText(new AgentError('invalid', 'x', { reason: 'too_long' }))).toMatch(/over a minute/)
    expect(dictationErrorText(new AgentError('rate_limited', 'x'))).toMatch(/Too many/)
    expect(dictationErrorText(new AgentError('unavailable', 'x'))).toMatch(/Couldn't turn that into text/)
    expect(dictationErrorText(new Error('boom'))).toMatch(/Couldn't turn that into text/)
  })
  it('has no em dash', () => {
    for (const e of [new DOMException('x', 'NotAllowedError'), new AgentError('invalid', 'x', { reason: 'empty' }), new Error('x')]) expect(dictationErrorText(e)).not.toContain('—')
  })
})

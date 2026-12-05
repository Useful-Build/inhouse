import { fc, test as fcTest } from '@fast-check/vitest'
import { describe, expect, it, vi } from 'vitest'
import { clock, insertAtCursor, makeStarter } from './dictation'
import type { Recording } from './dictation-recorder'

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

describe('clock', () => {
  it('reads m:ss', () => {
    expect(clock(0)).toBe('0:00')
    expect(clock(7)).toBe('0:07')
    expect(clock(60)).toBe('1:00')
  })
})

describe('makeStarter (the microphone is never left open)', () => {
  const recording = () => { const cancel = vi.fn(); const r: Recording = { stop: async () => new Blob(), cancel }; return Object.assign(r, { spy: cancel }) }
  const gate = () => { let go!: () => void; const p = new Promise<void>(r => { go = r }); return { p, go } }

  it('opens the microphone once for a double press while the permission prompt is open', async () => {
    const g = gate()
    const r = recording()
    const open = vi.fn(async () => { await g.p; return r })
    const s = makeStarter(open, () => true)
    const first = s.start()
    const second = s.start()
    g.go()
    expect(await second).toBeNull()
    expect(await first).toBe(r)
    expect(open).toHaveBeenCalledTimes(1)
    expect(r.spy).not.toHaveBeenCalled()
  })
  it('cancels a recording that opened after the page was left', async () => {
    const g = gate()
    const r = recording()
    let alive = true
    const s = makeStarter(async () => { await g.p; return r }, () => alive)
    const started = s.start()
    alive = false
    g.go()
    expect(await started).toBeNull()
    expect(r.spy).toHaveBeenCalledTimes(1)
  })
  it('rejects when opening fails and lets the next press try again', async () => {
    const r = recording()
    let n = 0
    const s = makeStarter(async () => { if (n++ === 0) throw new DOMException('no', 'NotAllowedError'); return r }, () => true)
    await expect(s.start()).rejects.toThrow('no')
    expect(await s.start()).toBe(r)
  })
})

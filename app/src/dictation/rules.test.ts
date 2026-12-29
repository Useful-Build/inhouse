import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { finishTimeout, fitText, hintFor, startsByItself, timeLeft, timerFor, waterLine } from './rules'

describe('fitText', () => {
  const none = new Set<string>()
  const fit = (draft: string, said: string, at = draft.indexOf('|'), names: ReadonlySet<string> = none) => fitText(draft.replaceAll('|', ''), said, at, at, names)

  it('puts a whole sentence in an empty draft as it was said', () => {
    expect(fit('|', 'Refund order 10442.')).toEqual({ value: 'Refund order 10442.', caret: 19, text: 'Refund order 10442.' })
  })
  it('drops the capital and the full stop inside a sentence', () => {
    expect(fit('Refund order| and tell the customer.', 'For the Merino Wool Beanie.').value).toBe('Refund order for the Merino Wool Beanie and tell the customer.')
  })
  it('keeps the capital after a sentence, a colon or a line break', () => {
    for (const before of ['Done. |', 'Do this: |', 'First\n|']) expect(fit(before, 'Then check stock.').text).toBe('Then check stock.')
  })
  it('keeps "I", names, days, codes and words with other capitals', () => {
    for (const said of ['I think so', "I'll check", 'Friday works', 'SKU 12 is out', 'A-12 is out', 'McKay called']) expect(fit('and |', said).text).toBe(said)
    expect(fit('ask |', "Priya's team", undefined, new Set(['priya'])).text).toBe("Priya's team")
    expect(fit('ask |', 'Every team').text).toBe('every team')
  })
  it('keeps an ellipsis before the rest of the draft', () => {
    expect(fit('a | b', 'Wait...').text).toBe('wait...')
  })
  test.prop([fc.string(), fc.string({ minLength: 1 }).filter(t => t.trim() === t), fc.nat(40), fc.nat(40)])('keeps the draft on both sides, and puts the caret after the text', (draft, said, a, b) => {
    const start = Math.min(a, b, draft.length)
    const end = Math.min(Math.max(a, b), draft.length)
    const { value, caret, text } = fitText(draft, said, start, end, none)
    expect(value.startsWith(draft.slice(0, start))).toBe(true)
    expect(value.endsWith(draft.slice(end))).toBe(true)
    expect(value.slice(0, caret).endsWith(text)).toBe(true)
  })
})

describe('what the bar says', () => {
  const at = (ms: number, o: Partial<Parameters<typeof hintFor>[0]> = {}) => hintFor({ ms, heard: false, byItself: false, cued: false, ...o })
  it('follows the voice', () => {
    expect(at(0)).toBe('Listening. Enter to finish, Esc to cancel')
    expect(at(0, { byItself: true })).toBe('Start talking. Enter to finish, Esc to cancel')
    expect(at(0, { byItself: true, cued: true })).toBe('Enter to finish, Esc to cancel')
    expect(at(4001)).toBe('No sound yet. Is your microphone on?')
    expect(at(9000, { heard: true })).toBe('Enter to finish, Esc to cancel')
  })
  it('counts up, then down for the last 10 seconds', () => {
    expect([0, 999, 9_000, 49_999, 50_000, 59_001, 60_000].map(timerFor)).toEqual(['0:00', '0:00', '0:09', '0:49', '10s left', '1s left', '1s left'])
  })
  it('says how long a download has left in coarse steps', () => {
    expect([5, 6, 11, 54, 60, 100].map(s => timeLeft(s, 1))).toEqual(['a few seconds left', 'about 10 seconds left', 'about 15 seconds left', 'about 55 seconds left', 'about a minute left', 'about 2 minutes left'])
    expect(timeLeft(100, 0)).toBe('a few minutes left')
  })
})

describe('startsByItself', () => {
  const waiting = { panelOpen: true, typed: false, inFront: true, microphone: 'granted' as const }
  it('needs every one of its conditions', () => {
    expect(startsByItself(waiting)).toBe(true)
    for (const change of [{ panelOpen: false }, { typed: true }, { inFront: false }, { microphone: 'prompt' as const }, { microphone: 'unknown' as const }]) {
      expect(startsByItself({ ...waiting, ...change })).toBe(false)
    }
  })
})

describe('finishTimeout', () => {
  it('gives twice the sound still waiting, and never under 15 seconds', () => {
    expect([0, 7, 30, 60].map(finishTimeout)).toEqual([15_000, 15_000, 60_000, 120_000])
  })
})

describe('waterLine', () => {
  const tops = (line: string) => [...line.matchAll(/(\d+)px (-?[\d.]+)px/g)].slice(1, -1).map(m => Number(m[2]))
  it('is flat with no swell, and at the level', () => {
    expect(new Set(tops(waterLine(0.5, 0, 3)))).toEqual(new Set([28]))
    expect(new Set(tops(waterLine(0, 1, 3)))).toEqual(new Set([57]))
  })
  it('covers the whole disc when full, swell and all', () => {
    for (const top of tops(waterLine(1.06, 1, 2))) expect(top).toBeLessThanOrEqual(0)
  })
})

// A connected tool's answer past the cap is cut, never refused whole. Ways it could go wrong:
//  - a cut answer whose JSON is still over the cap (escapes, multi-byte characters, the cutBytes field itself);
//  - a cut that splits a character (half a surrogate pair), reorders parts or keeps a part that isn't the original's start;
//  - an answer that fits changed at all, or one over the cap that loses far more than it must;
//  - cutBytes not the bytes left out, or a cut noted in a text part where a server's text could pass for it;
//  - a dense answer (more ids than the egress's leak check reads) passed on whole, to be refused there.
import fc from 'fast-check'
import { test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { resultTokens } from '../../shared/taint/tokens'
import { capturable, CUT_TOKEN_ROOM, cutConnectionAnswer } from './cut'
import { MAX_RESULT_BYTES, type ConnectionReadAnswer } from './registry'

const enc = new TextEncoder()
const bytes = (v: unknown) => enc.encode(JSON.stringify(v)).byteLength
const utf8 = (s: string) => enc.encode(s).byteLength
/** A string with no lone surrogate (what JSON from a server decodes to). */
const wellFormed = (s: string) => !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s)

/** Text with the hard cases: quotes, backslashes, control characters (escaped as six bytes), multi-byte and astral characters. */
const text = fc.array(fc.constantFrom('a', ' ', '"', '\\', '\n', '\u0001', 'é', '€', '😀', '𝄞', 'xyz'), { maxLength: 400 }).map(a => a.join(''))
const parts = fc.array(text, { maxLength: 8 })
const structured = fc.option(fc.dictionary(fc.string({ maxLength: 4 }), text, { maxKeys: 3 }), { nil: undefined })

/** The kept parts are the originals' starts, in order: whole ones, then at most one cut short. */
function keptAreStarts(kept: readonly string[], original: readonly string[]): void {
  kept.forEach((k, i) => {
    const o = original[i]!
    if (i < kept.length - 1) expect(k).toBe(o)
    else expect(o.startsWith(k)).toBe(true)
  })
}

describe('a connection\'s answer (cutConnectionAnswer)', () => {
  test.prop([parts, structured, fc.nat({ max: 50 }), fc.integer({ min: 0, max: 6000 })], { numRuns: 400 })(
    'fits, as it was when it fit; else the originals\' starts in order and the cut line, within the cap',
    (texts, sc, dropped, max) => {
      const a: ConnectionReadAnswer = { texts, ...(sc !== undefined ? { structuredContent: sc } : {}), dropped }
      const out = cutConnectionAnswer(a, max)
      if (bytes(a) <= max) {
        expect(out).toBe(a)
        return
      }
      const original = [...texts, ...(sc !== undefined ? [JSON.stringify(sc)] : [])]
      const total = original.reduce((n, p) => n + utf8(p), 0)
      if (out === null) {
        // Only when not even the empty texts with cutBytes, alone, fits.
        expect(bytes({ texts: [], dropped, cutBytes: total })).toBeGreaterThan(max)
        return
      }
      expect(bytes(out)).toBeLessThanOrEqual(max)
      expect(out.structuredContent).toBeUndefined()
      expect(out.dropped).toBe(dropped)
      keptAreStarts(out.texts, original)
      for (const k of out.texts) expect(wellFormed(k)).toBe(true)
      const more = total - out.texts.reduce((n, p) => n + utf8(p), 0)
      if (more > 0) expect(out.cutBytes).toBe(more)
      else expect(out.cutBytes).toBeUndefined()
    },
  )

  it('at the hub\'s cap: a 200 KB document is cut to fit and keeps all but a few bytes of the room', () => {
    const doc = 'A long Notion page. '.repeat(10_000)
    const out = cutConnectionAnswer({ texts: [doc], dropped: 0 }, MAX_RESULT_BYTES)!
    expect(bytes(out)).toBeLessThanOrEqual(MAX_RESULT_BYTES)
    expect(bytes(out)).toBeGreaterThan(MAX_RESULT_BYTES - 8)
    expect(out.texts).toHaveLength(1)
    expect(doc.startsWith(out.texts[0]!)).toBe(true)
    expect(out.texts.join('')).not.toMatch(/cut here/)
    expect(out.cutBytes).toBe(utf8(doc) - utf8(out.texts[0]!))
  })

  it('a cut never ends on half a character', () => {
    // Each 😀 is two UTF-16 units and four UTF-8 bytes: every cap here lands the cut at a different point inside or between them.
    for (let max = 400; max < 440; max++) {
      const out = cutConnectionAnswer({ texts: ['😀'.repeat(200)], dropped: 0 }, max)!
      expect(wellFormed(out.texts[0]!)).toBe(true)
      expect(bytes(out)).toBeLessThanOrEqual(max)
    }
  })

  it('an answer that fits is returned as it is, structuredContent included', () => {
    const a: ConnectionReadAnswer = { texts: ['one', 'two'], structuredContent: { rows: [1, 2] }, dropped: 1 }
    expect(cutConnectionAnswer(a, MAX_RESULT_BYTES)).toBe(a)
  })
})

describe('#902 round 1: a dense answer is cut to what the leak check reads', () => {
  const emails = (n: number) => Array.from({ length: n }, (_, i) => `customer${i}@example.com`)

  it('7,000 emails: cut within the cap and the capture\'s tokens, keeping close to all it can; the cut line counts the rest', () => {
    const text = emails(7000).join('\n')
    const out = cutConnectionAnswer({ texts: [text], dropped: 0 }, MAX_RESULT_BYTES)!
    expect(bytes(out)).toBeLessThanOrEqual(MAX_RESULT_BYTES)
    expect(capturable(out)).toBe(true)
    // As many tokens as the room holds, give or take the one the cut lands in (each email past customer999 is two:
    // itself and its 12-character name).
    const tokens = resultTokens(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: JSON.stringify(out) }] } }), { route: 'hub', tool: null })
    expect(tokens.length).toBeLessThanOrEqual(CUT_TOKEN_ROOM)
    expect(tokens.length).toBeGreaterThan(CUT_TOKEN_ROOM - 4)
    expect(out.cutBytes).toBe(utf8(text) - utf8(out.texts[0]!))
  })

  it('fits by bytes but holds too many: cut anyway (it would be refused whole at the egress)', () => {
    const text = Array.from({ length: 6000 }, (_, i) => `c${i}@e.co`).join(',')
    expect(bytes({ texts: [text], dropped: 0 })).toBeLessThanOrEqual(MAX_RESULT_BYTES)
    expect(capturable({ texts: [text], dropped: 0 })).toBe(false)
    const out = cutConnectionAnswer({ texts: [text], dropped: 0 }, MAX_RESULT_BYTES)!
    expect(out.cutBytes).toBeGreaterThan(0)
    expect(out.texts.join('')).not.toMatch(/cut here/)
    expect(capturable(out)).toBe(true)
  })

  it('a sparse answer is untouched by the token bound (the control)', () => {
    const sparse = { texts: ['plain words '.repeat(5000)], dropped: 0 }
    expect(cutConnectionAnswer(sparse, MAX_RESULT_BYTES)).toBe(sparse)
  })
})

// @vitest-environment jsdom
// The figure's text, whatever characters it holds, is written so XML reads it (S-02b round 4: the check is a code-point
// test now, not a pattern of control characters). Ways it could break, written first: a control character, U+FFFE,
// U+FFFF or half a surrogate pair survives (an XML parser refuses the whole saved file over one); a character XML allows
// (a tab, a line end, a whole surrogate pair) is replaced; the replacement changes how many characters there are.
import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { tidySvg, xmlSafe } from './diagram-svg'

/** Strings of any code units, weighted towards the edges of what XML 1.0 allows. */
const anyUnits = fc.array(fc.oneof(
  fc.integer({ min: 0, max: 0x20 }), fc.integer({ min: 0xd7fe, max: 0xe001 }), fc.integer({ min: 0xfffc, max: 0xffff }), fc.integer({ min: 0, max: 0xffff }),
), { maxLength: 40 }).map(units => String.fromCharCode(...units))
/** XML 1.0's Char production. */
const allowed = (c: number) => c === 0x9 || c === 0xa || c === 0xd || (c >= 0x20 && c <= 0xd7ff) || (c >= 0xe000 && c <= 0xfffd) || (c >= 0x10000 && c <= 0x10ffff)

describe('xmlSafe', () => {
  it('writes each character XML 1.0 does not allow as U+FFFD and leaves every other as it is', () => {
    fc.assert(fc.property(anyUnits, text => {
      const before = Array.from(text)
      const after = Array.from(xmlSafe(text))
      expect(after).toHaveLength(before.length)
      before.forEach((ch, i) => expect(after[i]).toBe(allowed(ch.codePointAt(0)!) ? ch : '\ufffd'))
    }), { numRuns: 1000 })
  })

  it('replaces a control character, U+FFFE and each half of a broken surrogate pair; keeps tab, line ends and a whole pair', () => {
    expect(xmlSafe('\u0000a\ud800b\udc00c\ud83d\ude00\ufffe\uffff\t\n\r\u000b\u001f ')).toBe('\ufffda\ufffdb\ufffdc\ud83d\ude00\ufffd\ufffd\t\n\r\ufffd\ufffd ')
  })

  it('so a figure with any text in it still reads as XML', () => {
    fc.assert(fc.property(anyUnits, text => {
      const label = text.replace(/[<&]/g, 'x')
      const out = tidySvg(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><text>${label}</text><g data-note="${label.replace(/"/g, 'x')}"></g></svg>`, 'Diagram 1', 'ih-diagram-1')
      const xml = new DOMParser().parseFromString(out, 'image/svg+xml')
      expect(xml.getElementsByTagName('parsererror')).toHaveLength(0)
    }), { numRuns: 300 })
  })
})

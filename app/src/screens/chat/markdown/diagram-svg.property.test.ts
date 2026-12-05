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
      const out = tidySvg(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><text>${label}</text><g data-id="${label.replace(/"/g, 'x')}"></g></svg>`, 'Diagram 1', 'ih-diagram-1')
      const xml = new DOMParser().parseFromString(out, 'image/svg+xml')
      expect(xml.getElementsByTagName('parsererror')).toHaveLength(0)
    }), { numRuns: 300 })
  })
})

// Round 3 (GPT, Medium): ids are renamed into the figure's own, and a renamed one could land on an id the figure already
// held. Ways it could break, written first: two elements written with one id; a reference drawn from the wrong element
// (the one a later id took, not the first with the id it names); a reference to an id the figure doesn't hold kept
// because its prefix looks like the figure's.
describe("tidySvg's ids", () => {
  const ID = 'ih-diagram-1'
  const raw = fc.constantFrom('a', 'b', `${ID}-a`, `${ID}-a-2`, `${ID}-${ID}-a`, `${ID}_b`, 'root', 'ih-diagram-2', `${ID}-missing`)
  it('writes each id once, and each reference points at the first element that held the id it names, or is dropped', () => {
    fc.assert(fc.property(fc.array(raw, { maxLength: 8 }), fc.array(raw, { maxLength: 6 }), (ids, refs) => {
      const inner = ids.map((id, i) => `<rect id="${id}" width="${i + 1}"/>`).join('') + refs.map(r => `<use href="#${r}"/><path fill="url(#${r})"/>`).join('')
      const out = tidySvg(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">${inner}</svg>`, 'Diagram 1', ID)
      const holder = document.createElement('div')
      holder.innerHTML = out
      const svg = holder.querySelector('svg')!
      const written = [svg, ...svg.querySelectorAll('*')].map(el => el.getAttribute('id')).filter((v): v is string => v !== null)
      expect(new Set(written).size).toBe(written.length)
      const uses = [...svg.querySelectorAll('use')]
      const paths = [...svg.querySelectorAll('path')]
      refs.forEach((r, i) => {
        const first = ids.indexOf(r)
        const href = uses[i]!.getAttribute('href')
        const fill = paths[i]!.getAttribute('fill')
        if (first === -1) {
          expect(href).toBeNull()
          expect(fill).toBeNull()
        } else {
          const target = svg.querySelector(`[id="${href!.slice(1)}"]`)
          expect(target?.getAttribute('width')).toBe(String(first + 1))
          expect(fill).toBe(`url(${href})`)
        }
      })
    }), { numRuns: 500 })
  })
})

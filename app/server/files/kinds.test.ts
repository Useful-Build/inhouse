// The Library's text preview cut (S-17). Ways it could fail, written first:
// - a cut lands inside a multi-byte character and the preview ends in a broken one (U+FFFD);
// - a file at or under the limit is cut, or a longer one is not;
// - the cut keeps a half character, or drops a whole one it could have kept.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { TEXT_PREVIEW_MAX, completeUtf8 } from './kinds.ts'

const enc = new TextEncoder()
const dec = new TextDecoder('utf-8', { fatal: true })

describe('completeUtf8', () => {
  const head = (text: string, n: number) => dec.decode(completeUtf8(enc.encode(text).subarray(0, n)))
  it('leaves a text that ends on a whole character as it is', () => {
    expect(head('abc', 3)).toBe('abc')
    expect(head('aé€😀', 10)).toBe('aé€😀')
    expect(head('', 0)).toBe('')
  })
  it('drops the character the cut falls in, whatever its width (2, 3 or 4 bytes)', () => {
    expect(head('aé', 2)).toBe('a')
    expect(head('a€', 2)).toBe('a')
    expect(head('a€', 3)).toBe('a')
    expect(head('a😀', 2)).toBe('a')
    expect(head('a😀', 3)).toBe('a')
    expect(head('a😀', 4)).toBe('a')
  })
  it('keeps a character the cut ends exactly on', () => {
    expect(head('aé€😀b', 3)).toBe('aé')
    expect(head('aé€😀b', 6)).toBe('aé€')
    expect(head('aé€😀b', 10)).toBe('aé€😀')
  })
  it('the preview limit is 16 KiB', () => {
    expect(TEXT_PREVIEW_MAX).toBe(16384)
  })
  test.prop([fc.array(fc.constantFrom('a', 'é', '€', '😀', '\n', '日'), { maxLength: 100 }).map((cs) => cs.join('')), fc.nat(1000)])(
    'any byte cut of a text comes back as valid UTF-8, a prefix of the text, with at most 3 bytes dropped',
    (text, cutAt) => {
      const bytes = enc.encode(text)
      const n = Math.min(cutAt, bytes.length)
      const kept = completeUtf8(bytes.subarray(0, n))
      const shown = dec.decode(kept) // throws on a broken character
      expect(text.startsWith(shown)).toBe(true)
      expect(n - kept.length).toBeLessThanOrEqual(3)
      if (n === bytes.length) expect(shown).toBe(text)
    },
  )
})

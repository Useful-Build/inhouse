// The linear trailing trim (trimTrailingChars) gives what the end-anchored regexes it replaced gave, on short random
// inputs drawn mostly from the wrapper characters so runs are long enough to matter.
import { fc, it } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import { runs } from '../testing/prop-runs.ts'
import { trimTrailingChars } from './tokens.ts'

const OUTER = { chars: '.,;:!?`*_~|^”’<>', re: /[.,;:!?`*_~|^”’<>]+$/ }
const TRAILING = { chars: '.,;:!?`*_~}])"\'<>|^”’', re: /[.,;:!?`*_~}\])"'<>|^”’]+$/ }
const alphabet = fc.constantFrom(...[...new Set([...OUTER.chars, ...TRAILING.chars, 'a', 'b', '1', '/', '{', '(', ' ', '\n', '\u{1F600}'])])
const text = fc.array(alphabet, { maxLength: 24 }).map(a => a.join(''))

describe('trimTrailingChars matches the regex it replaced', () => {
  for (const [name, { chars, re }] of Object.entries({ OUTER, TRAILING })) {
    it.prop([text], { numRuns: runs('default') })(`${name} set`, s => {
      expect(trimTrailingChars(s, chars)).toBe(s.replace(re, ''))
    })
  }
})

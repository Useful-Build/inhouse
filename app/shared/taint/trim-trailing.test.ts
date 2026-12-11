// The trailing-wrapper trim of a URL candidate runs in one pass from the end. Ways it can fail: a long run of dots costs
// more than its length (an end-anchored `[...]+$` regex retries from every start of the run: ~2.8 s on 40 KB of dots),
// or the scan trims a character the old pattern kept, or keeps one it trimmed.
import { describe, expect, it } from 'vitest'
import { extractTokens, trimTrailingChars } from './tokens.ts'

const WRAPPERS = '.,;:!?`*_~}])"\'<>|^”’'

describe('trimTrailingChars', () => {
  it.each([
    ['https://example.com/a.', 'https://example.com/a'],
    ['https://example.com/a).,', 'https://example.com/a'],
    ['https://example.com/a_', 'https://example.com/a'],
    ['https://example.com/a”’', 'https://example.com/a'],
    ['https://example.com/a', 'https://example.com/a'],
    ['https://example.com/a{', 'https://example.com/a{'],
    ['...', ''],
    ['', ''],
  ])('trims the trailing wrapper run of %j to %j', (input, expected) => {
    expect(trimTrailingChars(input, WRAPPERS)).toBe(expected)
  })

  it('looks at each character of a long run of dots once, plus the first character it keeps', () => {
    const run = 40_000
    const work = { steps: 0 }
    expect(trimTrailingChars(`https://example.com/a${'.'.repeat(run)}`, WRAPPERS, work)).toBe('https://example.com/a')
    expect(work.steps).toBe(run + 1)
  })

  it('looks at a run that is the whole string once per character', () => {
    const work = { steps: 0 }
    expect(trimTrailingChars('.'.repeat(1000), WRAPPERS, work)).toBe('')
    expect(work.steps).toBe(1000)
  })

  it('still finds the tokens of a URL that ends in a long run of dots', () => {
    const id = 'ab12cd34ef56gh78'
    const tokens = extractTokens(`see https://example.com/${id}${'.'.repeat(40_000)}`)
    expect(tokens).toContain(id)
  })
})

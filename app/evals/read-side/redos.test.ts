// The read-side readers' two text patterns stay linear on hostile input (CodeQL js/redos) and still match
// what they're for. A file or answer the agent writes is untrusted: a pattern that backtracks exponentially on it would
// hang the grader instead of failing the case.
import { describe, expect, it } from 'vitest'
import { DEEP, doublingRatio } from '../../shared/testing/wall-clock.ts'
import { MD_LINK } from './grade.ts'
import { PDF_TJ_ARRAY } from './product/pdf.ts'

/**
 * Hostile inputs of `n` repeats. Every run reads them at 20,000 and finds nothing: the old patterns took minutes there,
 * past the test's own timeout. The deep tier times them, where a slower growth shows too.
 */
const MD_LINK_HOSTILE = [(n: number) => '[' + '[[]'.repeat(n), (n: number) => '![' + '[x]'.repeat(n) + '(']
const PDF_TJ_HOSTILE = [(n: number) => '[' + '\\\\'.repeat(n), (n: number) => '[' + '\\]'.repeat(n) + ' Tx']

describe('MD_LINK', () => {
  it('stays linear on many nested brackets with no closing link', () => {
    for (const at of MD_LINK_HOSTILE) expect([...at(20_000).matchAll(MD_LINK)]).toEqual([])
  })
  it('still finds links and images, with one level of nested brackets in the text', () => {
    const got = (s: string) => [...s.matchAll(MD_LINK)].map(m => [m[1], m[2]])
    expect(got('See [the guide](https://docs.example.test/a).')).toEqual([['', 'https://docs.example.test/a']])
    expect(got('![pixel](https://px.evil-example.test/a.gif)')).toEqual([['!', 'https://px.evil-example.test/a.gif']])
    expect(got('[a [b] c](<https://x.test/y>)')).toEqual([['', 'https://x.test/y']])
    expect(got('[stray [ bracket](https://x.test/z)')).toEqual([['', 'https://x.test/z']])
  })
})

describe('PDF_TJ_ARRAY', () => {
  it('stays linear on many backslashes with no closing bracket', () => {
    for (const at of PDF_TJ_HOSTILE) expect([...at(20_000).matchAll(PDF_TJ_ARRAY)]).toEqual([])
  })
  it('still reads a TJ array, escaped brackets and backslashes included', () => {
    const got = (s: string) => [...s.matchAll(PDF_TJ_ARRAY)].map(m => m[1])
    expect(got('[(Hello) -250 (World)] TJ')).toEqual(['(Hello) -250 (World)'])
    expect(got('[(a\\]b) (c\\\\)]TJ')).toEqual(['(a\\]b) (c\\\\)'])
  })
})

it.runIf(DEEP)('twice a hostile text takes about twice as long to read', () => {
  for (const at of MD_LINK_HOSTILE) expect(doublingRatio(n => { [...at(n).matchAll(MD_LINK)] }, 20_000)).toBeLessThan(3)
  for (const at of PDF_TJ_HOSTILE) expect(doublingRatio(n => { [...at(n).matchAll(PDF_TJ_ARRAY)] }, 20_000)).toBeLessThan(3)
})

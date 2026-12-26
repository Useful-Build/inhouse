// Ways it could break, written first: a shorter fence inside a longer one ends the block, so the code under it gets a
// backslash the reader sees; a block never ends, so a bare `>` after it turns into a quote; inline code at a line's start opens a block.
import { describe, expect, it } from 'vitest'
import { keepBareGreaterThan } from './markdown-quote.ts'

describe('keepBareGreaterThan', () => {
  it.each([['`'], ['~']])('leaves code alone until a %s fence as long as the opening one', mark => {
    const [three, four, five] = [3, 4, 5].map(n => mark.repeat(n))
    const block = [`${four}md`, three, '>100 units', three]
    expect(keepBareGreaterThan([...block, four, '>100 units'].join('\n'))).toBe([...block, four, '\\>100 units'].join('\n'))
    expect(keepBareGreaterThan([...block, five, '>100 units'].join('\n'))).toBe([...block, five, '\\>100 units'].join('\n'))
  })

  it.each([3, 4])('a line starting with inline code in %d backticks opens no block', n => {
    const line = `${'`'.repeat(n)}code${'`'.repeat(n)} then words`
    expect(keepBareGreaterThan(`${line}\n>100 units`)).toBe(`${line}\n\\>100 units`)
  })
})

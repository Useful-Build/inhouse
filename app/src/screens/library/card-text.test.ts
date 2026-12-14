// A gallery card's text previews. Ways they could break, written down first: a Markdown heading shows its # marks, or a
// "#1" in a sentence is taken for a heading; list items or paragraphs run together, or a long note draws past what the
// card shows; a CSV preview counts its header as a row, keeps a row a cut file broke off, or claims a row count for a
// file it only read the start of; a JSON preview loses or adds a character.
import { fc, test as prop } from '@fast-check/vitest'
import { describe, expect, test } from 'vitest'
import { cardLines, csvHead, isNumberCell, jsonTokens, mdBlocks } from './card-text'

describe('a file card\'s preview text', () => {
  test('a Markdown note\'s headings read as plain words; its other lines and every other file stay as written', () => {
    expect(mdBlocks('# Friday email\n\nSubject: #1 pick\n## Notes\n###### Six\n#hashtag', 10)).toEqual([
      { kind: 'h1', text: 'Friday email' },
      { kind: 'p', text: 'Subject: #1 pick' },
      { kind: 'h2', text: 'Notes' },
      { kind: 'h2', text: 'Six' },
      { kind: 'p', text: '#hashtag' },
    ])
    expect(cardLines('# a comment\nx = 1', 9)).toBe('# a comment\nx = 1')
  })

  test('a Markdown note keeps its paragraphs, list items and inline words, and stops at the blocks a card shows', () => {
    const note = '# Weekly sales\n\nSales rose **12%** on\nlast week, see [the sheet](https://x.test/a).\n\n- Restock the `bundle`\n* Pause the _low-margin_ ad set\n2. Call Kestrel\n\n---\n\n> A quote line\n\n```\nraw = 1\n```\nmy_var_name stays'
    expect(mdBlocks(note, 20)).toEqual([
      { kind: 'h1', text: 'Weekly sales' },
      { kind: 'p', text: 'Sales rose 12% on last week, see the sheet.' },
      { kind: 'li', text: 'Restock the bundle' },
      { kind: 'li', text: 'Pause the low-margin ad set' },
      { kind: 'li', text: 'Call Kestrel' },
      { kind: 'p', text: 'A quote line' },
      { kind: 'p', text: 'raw = 1' },
      { kind: 'p', text: 'my_var_name stays' },
    ])
    expect(mdBlocks(note, 3).map(b => b.kind)).toEqual(['h1', 'p', 'li'])
    expect(mdBlocks('', 5)).toEqual([])
  })

  prop.prop([fc.string(), fc.integer({ min: 0, max: 12 })])('never more blocks than asked, and never an empty one', (text, max) => {
    const blocks = mdBlocks(text, max)
    expect(blocks.length).toBeLessThanOrEqual(max)
    for (const b of blocks) expect(b.text).not.toBe('')
  })
})

describe('a CSV card\'s table', () => {
  test('the header, the first rows and the file\'s data row count', () => {
    const csv = 'Date,Orders,Sales\nNov 08,4,$364.73\nNov 09,8,"$1,875.51"\nNov 10,4,$258.42\n'
    expect(csvHead(csv, false, 2, 6)).toEqual({ head: ['Date', 'Orders', 'Sales'], rows: [['Nov 08', '4', '$364.73'], ['Nov 09', '8', '$1,875.51']], total: 3 })
  })

  test('a text that is only the file\'s start drops its last row (it may be cut short) and claims no count', () => {
    expect(csvHead('a,b\n1,2\n3,4\n5,', true, 8, 6)).toEqual({ head: ['a', 'b'], rows: [['1', '2'], ['3', '4']], total: null })
    // More rows than the card keeps: the last kept row is whole, so it stays.
    expect(csvHead('a\n1\n2\n3\n4\n5', true, 2, 6).rows).toEqual([['1'], ['2']])
  })

  test('rows are as wide as the widest, up to the columns shown, and a header alone is zero rows', () => {
    expect(csvHead('a,b,c,d\n1,2\n', false, 8, 3)).toEqual({ head: ['a', 'b', 'c'], rows: [['1', '2', '']], total: 1 })
    expect(csvHead('a,b\n', false, 8, 6)).toEqual({ head: ['a', 'b'], rows: [], total: 0 })
  })

  test('numbers line up on the right; words don\'t', () => {
    for (const s of ['4', '$1,240.50', '-2.1%', '0.021', '£12']) expect(isNumberCell(s), s).toBe(true)
    for (const s of ['Nov 08', 'A-12', '', '4 days', 'DHL']) expect(isNumberCell(s), s).toBe(false)
  })
})

describe('a JSON card\'s colours', () => {
  test('keys, strings and literals are told apart', () => {
    expect(jsonTokens('{"a": "x", "n": -1.5e3, "ok": true}').filter(t => t.kind !== 'plain')).toEqual([
      { kind: 'key', text: '"a"' }, { kind: 'string', text: '"x"' },
      { kind: 'key', text: '"n"' }, { kind: 'literal', text: '-1.5e3' },
      { kind: 'key', text: '"ok"' }, { kind: 'literal', text: 'true' },
    ])
  })

  prop.prop([fc.string()])('every character is kept, in order', text => {
    expect(jsonTokens(text).map(t => t.text).join('')).toBe(text)
  })
})

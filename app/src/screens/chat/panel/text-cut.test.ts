// How much of a text file the panel builds. Ways it can fail, written first: a file of a million short lines builds a
// million rows; the lines kept differ from the file's own; a file that ends at the cap, or with a line end, is called cut;
// a large Markdown file goes to the renderer whole.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { LINES_NOTE, bytesNote, firstLines, readCapped } from './text-cut'
import { MARKDOWN_BYTES_READ, TEXT_BYTES_READ, TEXT_LINES_SHOWN } from './limits'

describe('firstLines', () => {
  it('keeps only the first lines of a file of very many short ones', () => {
    const text = 'x\n'.repeat(1_000_000)
    const { lines, cut } = firstLines(text, TEXT_LINES_SHOWN)
    expect(lines).toHaveLength(TEXT_LINES_SHOWN)
    expect(cut).toBe(true)
  })

  it('reads CRLF and CR line ends as one line end each', () => {
    expect(firstLines('a\r\nb\rc', 10)).toEqual({ lines: ['a', 'b', 'c'], cut: false })
  })

  it("doesn't call a file cut that ends at the cap, with or without a final line end", () => {
    expect(firstLines('a\nb', 2)).toEqual({ lines: ['a', 'b'], cut: false })
    expect(firstLines('a\nb\n', 2)).toEqual({ lines: ['a', 'b'], cut: false })
    expect(firstLines('a\nb\nc', 2)).toEqual({ lines: ['a', 'b'], cut: true })
  })

  it('names the cap in its note', () => {
    expect(LINES_NOTE).toBe(`Showing the first ${TEXT_LINES_SHOWN.toString().replace(/\B(?=(\d{3})+$)/, ',')} lines. Download to see all.`)
  })

  const text = fc.string({ unit: fc.constantFrom('a', 'b', '\n', '\r', ' ') , maxLength: 60 })
  test.prop([text, fc.integer({ min: 1, max: 8 })])('keeps the same lines the whole file splits into, up to the cap', (t, max) => {
    const all = t.replace(/\r\n?/g, '\n').split('\n')
    const whole = all.length > 1 && all[all.length - 1] === '' ? all.slice(0, -1) : all
    const { lines, cut } = firstLines(t, max)
    expect(lines).toEqual(whole.slice(0, max))
    expect(cut).toBe(whole.length > max)
  })
})

describe('readCapped', () => {
  it('reads a Markdown file only to its cap, and says so', async () => {
    const big = new Blob(['# Notes\n', 'a'.repeat(MARKDOWN_BYTES_READ)])
    const { text, cut } = await readCapped(big, MARKDOWN_BYTES_READ)
    expect(text).toHaveLength(MARKDOWN_BYTES_READ)
    expect(cut).toBe(true)
    expect(bytesNote(MARKDOWN_BYTES_READ)).toBe('Showing the first 256 KB. Download to see all.')
    expect(bytesNote(TEXT_BYTES_READ)).toBe('Showing the first 2 MB. Download to see all.')
  })

  it('reads a file at its cap whole', async () => {
    await expect(readCapped(new Blob(['a'.repeat(10)]), 10)).resolves.toEqual({ text: 'a'.repeat(10), cut: false })
  })
})

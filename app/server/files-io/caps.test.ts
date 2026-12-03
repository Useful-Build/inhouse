// What a stored text file downloads as (S-15). Ways it could fail, written first:
// - a data file on the safe list (tsv, ics, sql ...) still downloads as `name.tsv.txt`;
// - a name that can run or render when opened from disk (html, svg, xml, js, py, sh, bat ...) is let through under its own
//   name because the list grew too far, or a safe name in capitals is mistaken for an unsafe one;
// - a name with no extension, a dot file or a name ending in a dot downloads with no extension at all.
// The lists below are written here, apart from caps.ts.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { downloadName } from './caps.ts'

const SAFE = ['txt', 'tsv', 'log', 'yaml', 'yml', 'ini', 'toml', 'ics', 'vcf', 'sql']
const KEPT_TXT = ['html', 'htm', 'svg', 'xml', 'xhtml', 'js', 'mjs', 'cjs', 'py', 'sh', 'bash', 'zsh', 'command', 'bat', 'cmd', 'ps1', 'vbs', 'hta', 'jar', 'css', 'php', 'rb', 'pl', 'lnk', 'exe']

describe('downloadName for text', () => {
  for (const ext of SAFE) {
    it(`.${ext} keeps its own name, in lower or upper case`, () => {
      expect(downloadName(`orders.${ext}`, 'text/plain')).toBe(`orders.${ext}`)
      expect(downloadName(`ORDERS.${ext.toUpperCase()}`, 'text/plain')).toBe(`ORDERS.${ext.toUpperCase()}`)
    })
  }
  for (const ext of KEPT_TXT) {
    it(`.${ext} still downloads as .${ext}.txt`, () => {
      expect(downloadName(`page.${ext}`, 'text/plain')).toBe(`page.${ext}.txt`)
      expect(downloadName(`PAGE.${ext.toUpperCase()}`, 'text/plain')).toBe(`PAGE.${ext.toUpperCase()}.txt`)
    })
  }
  it('the last extension decides', () => {
    expect(downloadName('calendar.html.ics', 'text/plain')).toBe('calendar.html.ics')
    expect(downloadName('orders.tsv.html', 'text/plain')).toBe('orders.tsv.html.txt')
  })
  it('a name with no extension, a dot file and a trailing dot get .txt', () => {
    expect(downloadName('notes', 'text/plain')).toBe('notes.txt')
    expect(downloadName('.tsv', 'text/plain')).toBe('.tsv.txt')
    expect(downloadName('notes.', 'text/plain')).toBe('notes..txt')
  })
  test.prop([fc.string({ minLength: 1, maxLength: 20 }), fc.constantFrom(...KEPT_TXT)])('a stored text file is never handed out under a name that can run or render', (stem, ext) => {
    const out = downloadName(`${stem}.${ext}`, 'text/plain')
    expect(SAFE).toContain(out.slice(out.lastIndexOf('.') + 1).toLowerCase())
  })
})

// The shared file-name rule (both the Worker and the runner hold it). Literal good and bad names, written apart from the
// rule. Ways it can fail: a control character (NUL, C0, DEL, C1) or a segment over 255 UTF-8 bytes passes; a dot
// segment, `#`, `\` or an unpaired surrogate passes; an ordinary name (spaces, accents, emoji, dots inside) is refused.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { badFileName, rewriteHash } from './names.ts'

describe('badFileName', () => {
  it('refuses these', () => {
    const bad = [
      'a\u0000b.txt', 'line\nbreak.txt', 'tab\there.csv', 'esc\u001b[31m.txt', 'del\u007f.txt', 'c1\u0085.txt', 'c1\u009f.txt',
      'x'.repeat(256), `outputs/${'é'.repeat(128)}`, // 256 bytes in one segment
      '', '.', '..', 'outputs/', '/abs', 'a//b', 'outputs/../x', 'a#b', 'a\\b', 'bad\ud800.txt',
    ]
    for (const name of bad) expect(badFileName(name), JSON.stringify(name)).toBe(true)
  })
  it('accepts these', () => {
    const good = [
      'report.pdf', 'outputs/sub dir/t1.csv', 'Résumé final.docx', '数据.xlsx', 'emoji 📊.md', 'a.b.c.txt', '.hidden', 'x'.repeat(255),
      `outputs/${'é'.repeat(127)}a`, // 255 bytes
    ]
    for (const name of good) expect(badFileName(name), JSON.stringify(name)).toBe(false)
  })
})

describe('rewriteHash (S-14)', () => {
  it('puts a # as No., with the spacing a name wants', () => {
    const cases: [string, string][] = [
      ['Invoice #1042.pdf', 'Invoice No. 1042.pdf'],
      ['Order #3901 packing slip.pdf', 'Order No. 3901 packing slip.pdf'],
      ['Invoice#1042.pdf', 'Invoice No. 1042.pdf'],
      ['Invoice # 1042.pdf', 'Invoice No. 1042.pdf'],
      ['#1042.pdf', 'No. 1042.pdf'],
      ['Sale ##', 'Sale No.'],
      ['a #1 and #2.csv', 'a No. 1 and No. 2.csv'],
      ['outputs/Q #1/Invoice #7.pdf', 'outputs/Q No. 1/Invoice No. 7.pdf'],
      ['outputs/#/x.pdf', 'outputs/No./x.pdf'],
      ['Invoice #.pdf', 'Invoice No.pdf'],
      ['a #.tar.gz', 'a No.tar.gz'],
    ]
    for (const [name, want] of cases) expect(rewriteHash(name), name).toBe(want)
  })
  it('leaves a name with no # as it is', () => {
    for (const name of ['report.pdf', 'Résumé final.docx', 'a  b.txt', ' spaced .txt', 'a\nb', 'a\\b']) expect(rewriteHash(name)).toBe(name)
  })
  it('never eats a control character or a backslash next to a #, so the name is still refused', () => {
    expect(rewriteHash('a\nb #1')).toBe('a\nb No. 1')
    expect(rewriteHash('a\\b #1')).toBe('a\\b No. 1')
    expect(badFileName(rewriteHash('a\nb #1'))).toBe(true)
    expect(badFileName(rewriteHash('a\\b #1'))).toBe(true)
  })
  it('keeps refusing the rest: dot segments, backslash and control characters still fail after the rewrite', () => {
    for (const bad of ['..', 'a/../b #1', 'a\\b #1', 'a\u0000#', '#/', '/#']) expect(badFileName(rewriteHash(bad)), JSON.stringify(bad)).toBe(true)
  })
  it('a name that was fine but for its # is fine after', () => {
    for (const name of ['Invoice #1042.pdf', 'Order #3901.csv', '#1.pdf', 'outputs/Q #1/report.pdf']) {
      expect(badFileName(name), name).toBe(true)
      expect(badFileName(rewriteHash(name)), name).toBe(false)
    }
  })
  test.prop([fc.string({ maxLength: 60 })])('never leaves a #, is idempotent, and changes nothing without one', (name) => {
    const out = rewriteHash(name)
    expect(out.includes('#')).toBe(false)
    expect(rewriteHash(out)).toBe(out)
    if (!name.includes('#')) expect(out).toBe(name)
  })
  test.prop([fc.string({ maxLength: 60 })])('the rewrite makes a name pass exactly when it passes with its #s swapped for letters', (name) => {
    // Same verdict as a name whose # is a plain letter, apart from the length the rewrite adds (60 characters stays well under 255 bytes).
    const asLetter = name.replaceAll('#', 'x')
    fc.pre(!name.includes('/') && !name.includes('\\'))
    expect(badFileName(rewriteHash(name))).toBe(badFileName(asLetter))
  })
})

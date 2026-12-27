// The shared highlighter. Ways it can fail, written first: a fence or file name finds no grammar (or a wrong one, or an
// inherited object key like `constructor` finds one); the highlighted text differs from the code (copy and find change);
// a kind isn't read from Shiki's colour; a huge text holds the tab.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it, vi } from 'vitest'
import { HIGHLIGHT_MAX_CHARS, HIGHLIGHT_MAX_LINE, highlight, tokenKind } from './highlight'
import { LANGS, langOf } from './highlight-lang'

describe('langOf', () => {
  it.each([
    ['ts', 'typescript'], ['TSX', 'tsx'], [' py ', 'python'], ['bash', 'shellscript'], ['yml', 'yaml'],
    ['report.json', 'json'], ['notes.MD', 'markdown'], ['app.config.mjs', 'javascript'], ['query.sql', 'sql'],
  ] as const)('%s reads as %s', (name, lang) => expect(langOf(name)).toBe(lang))

  it.each(['', 'text', 'plaintext', 'notes.txt', 'mermaid', 'constructor', '__proto__', 'a.toString', 'README'])('%s has no grammar', name => {
    expect(langOf(name)).toBeNull()
  })

  test.prop([fc.string({ maxLength: 20 })])('gives a known language or null, never anything else', s => {
    const l = langOf(s)
    expect(l === null || (LANGS as readonly string[]).includes(l)).toBe(true)
  })
})

describe('tokenKind', () => {
  it('reads the kind from the theme variable', () => {
    expect(tokenKind('var(--shiki-token-keyword)')).toBe('keyword')
    expect(tokenKind('var(--shiki-token-string-expression)')).toBe('string-expression')
  })
  it('the text colour and anything else are no kind', () => {
    expect(tokenKind('var(--shiki-foreground)')).toBeNull()
    expect(tokenKind(undefined)).toBeNull()
    expect(tokenKind('red')).toBeNull()
  })
})

describe('highlight', () => {
  it('colours a keyword, a string and a comment, and keeps the text exactly', async () => {
    const code = 'const total = "42" // sum\nreturn total'
    const lines = (await highlight(code, 'typescript'))!
    expect(lines.map(l => l.map(t => t.text).join('')).join('\n')).toBe(code)
    const kinds = new Map(lines.flat().map(t => [t.text.trim(), t.kind]))
    expect(kinds.get('const')).toBe('keyword')
    expect(lines.flat().find(t => t.text.includes('42'))?.kind).toMatch(/^string/)
    expect(lines.flat().find(t => t.text.includes('sum'))?.kind).toBe('comment')
  })

  it('colours the whole line on a computer so slow that every look at the clock is a second later', async () => {
    let now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => (now += 1000))
    try {
      const [line] = (await highlight('const total = "42" // sum', 'typescript'))!
      expect(line.find(t => t.text.includes('sum'))?.kind).toBe('comment')
    } finally {
      clock.mockRestore()
    }
  })

  it('joins neighbouring runs of one kind', async () => {
    const lines = (await highlight('{"a": 1, "b": 2}', 'json'))!
    for (const line of lines) for (let i = 1; i < line.length; i++) expect(line[i].kind).not.toBe(line[i - 1].kind)
  })

  // One long line held the tab for minutes (a quadratic regex on an unterminated string: 50,000 characters took 4.4 s,
  // 199,000 took 128 s). A line past `HIGHLIGHT_MAX_LINE` stays plain and the lines around it are still coloured.
  it('leaves a line past the line limit plain, at once, and colours the lines around it', async () => {
    const long = 'var s = "' + 'a'.repeat(HIGHLIGHT_MAX_CHARS - 100)
    const code = `const a = 1\n${long}\nconst b = 2`
    const lines = (await highlight(code, 'javascript'))!
    expect(lines.map(l => l.map(t => t.text).join('')).join('\n')).toBe(code)
    expect(lines[1]).toEqual([{ text: long, kind: null }])
    expect(lines[0].find(t => t.text.trim() === 'const')?.kind).toBe('keyword')
    expect(lines[2].find(t => t.text.trim() === 'const')?.kind).toBe('keyword')
    expect(HIGHLIGHT_MAX_LINE).toBeLessThanOrEqual(2000)
    expect(HIGHLIGHT_MAX_CHARS).toBeLessThanOrEqual(50_000)
  })

  it('leaves a text over the limit alone', async () => {
    expect(await highlight('x'.repeat(HIGHLIGHT_MAX_CHARS + 1), 'json')).toBeNull()
  })

  test.prop([fc.string({ unit: fc.constantFrom('a', '1', ' ', '"', '{', '}', ':', ',', '\n', '\t', '/', '#', 'é', '<'), maxLength: 80 }), fc.constantFrom(...LANGS)])(
    'the highlighted text is the code, whatever the code and language', async (code, lang) => {
      const lines = (await highlight(code, lang))!
      expect(lines.map(l => l.map(t => t.text).join('')).join('\n')).toBe(code.replace(/\r\n?/g, '\n'))
    })
})

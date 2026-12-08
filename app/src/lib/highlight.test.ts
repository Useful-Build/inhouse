// The shared highlighter. Ways it can fail, written first: a fence or file name finds no grammar (or a wrong one, or an
// inherited object key like `constructor` finds one); the highlighted text differs from the code (copy and find change);
// a kind isn't read from Shiki's colour; a huge text holds the tab.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { HIGHLIGHT_MAX_CHARS, highlight, tokenKind } from './highlight'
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

  it('joins neighbouring runs of one kind', async () => {
    const lines = (await highlight('{"a": 1, "b": 2}', 'json'))!
    for (const line of lines) for (let i = 1; i < line.length; i++) expect(line[i].kind).not.toBe(line[i - 1].kind)
  })

  it('leaves a text over the limit alone', async () => {
    expect(await highlight('x'.repeat(HIGHLIGHT_MAX_CHARS + 1), 'json')).toBeNull()
  })

  test.prop([fc.string({ unit: fc.constantFrom('a', '1', ' ', '"', '{', '}', ':', ',', '\n', '\t', '/', '#', 'é', '<'), maxLength: 80 }), fc.constantFrom(...LANGS)], { numRuns: 60 })(
    'the highlighted text is the code, whatever the code and language', async (code, lang) => {
      const lines = (await highlight(code, lang))!
      expect(lines.map(l => l.map(t => t.text).join('')).join('\n')).toBe(code.replace(/\r\n?/g, '\n'))
    })
})

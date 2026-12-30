import { describe, expect, it } from 'vitest'
import { stretchesBefore } from './scrub-read.ts'

/** The text each stretch before `VALUE` covers. */
const covered = (text: string): string[] =>
  stretchesBefore(text, null, [...text.matchAll(/VALUE/g)].map((m) => ({ start: m.index, end: m.index + m[0].length }))).map((s) => text.slice(s.from, s.until))

const BEGIN = ['-----BEGIN', 'PRIVATE KEY-----'].join(' ')
const END = ['-----END', 'PRIVATE KEY-----'].join(' ')

describe('stretchesBefore: where a hit that runs into a known value can start', () => {
  const rows: [what: string, text: string, stretches: string[]][] = [
    ['the value\'s own line, however long the text before it', `${'a line of a log\n'.repeat(5_000)}token VALUE and on`, ['token ']],
    ['each value\'s line, those on one line read once', 'a VALUE b VALUE\nno\nno\nc VALUE', ['a VALUE b ', 'c ']],
    ['back to a scheme that ends the line before', 'no\nAuthorization: Bearer \r\nxyVALUE', ['Authorization: Bearer \r\nxy']],
    ['back through every line that leaves a quoted parameter open', 'no\nDigest nonce="a\nDigest nonce="b\nVALUE', ['Digest nonce="a\nDigest nonce="b\n']],
    ['back over the blank lines an escaped open quote reads past, and no further', 'no\na=\\\\"b\n\n\nVALUE\nc\nVALUE', ['a=\\\\"b\n\n\n', '']],
    ['back to a quote after an equals sign, whatever is between', 'no\na=b"c\nVALUE', ['a=b"c\n']],
    ['back to a key block still open', `no\nx ${BEGIN}\nMII\n\nVALUE`, [`x ${BEGIN}\nMII\n\n`]],
    ['back to an open block up to the line of the next, then to that one', `${BEGIN}\nMII\na VALUE ${BEGIN}\nMII\nVALUE`, [`${BEGIN}\nMII\na VALUE ${BEGIN}\nMII\n`]],
    ['back to the last of two open blocks only', `${BEGIN}\nMII\n${BEGIN}\nVALUE`, [`${BEGIN}\n`]],
    ['the closing line of a key block, and not past it', `${BEGIN}\nMII\n${END} VALUE\nVALUE`, [`${BEGIN}\nMII\n${END} `, '']],
    ['only its own line after a closed key block', `${BEGIN}\nMII\n${END}\nVALUE`, ['']],
  ]
  it.each(rows)('%s', (_what, text, stretches) => {
    expect(covered(text)).toEqual(stretches)
  })

  it('does not end a line at a break encoded inside a value', () => {
    const text = 'no\npassword=a\nVALUE'
    const levels = new Uint8Array(text.length)
    levels[text.lastIndexOf('\n')] = 1
    const start = text.indexOf('VALUE')
    expect(stretchesBefore(text, levels, [{ start, end: text.length }])).toEqual([{ from: 3, until: start }])
  })

  it('follows a value over every line it covers', () => {
    expect(stretchesBefore('no\nab\ncd\nef g', null, [{ start: 4, end: 11 }, { start: 12, end: 13 }])).toEqual([{ from: 3, until: 12 }])
  })
})

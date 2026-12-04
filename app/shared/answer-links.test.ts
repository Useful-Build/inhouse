// Where the answer check finds a web address (Stage 2 S-26). Ways it can fail, written first:
//  1. a place the chat's renderer opens is missed, or read differently (an escape, a character reference, a space inside
//     `<...>`, a reference definition, a scheme without both slashes, no scheme), so the check reads one address and the
//     browser opens another;
//  2. an address is cut short (a balanced parenthesis, a bracketed IPv6 host), so part of it goes unchecked, or Markdown
//     punctuation is taken into it;
//  3. a form that can't be read (an unknown character reference, an address that doesn't parse) counts as clean;
//  4. a relative path, an in-app route or another scheme is checked as a web address.
// The route tests (server/egress/answer-links.test.ts) and the render test (src/screens/chat/answer-links.render.test.ts)
// check what's stored and rendered on their own terms.
import { describe, expect, it } from 'vitest'
import { addressCandidates, LINK_REMOVED, replaceCandidates, resolveMarkdown, scanAddresses, workBudget } from './answer-links.ts'

/** Each place as its span's text and its forms' addresses (null: unreadable). */
const found = (text: string) => addressCandidates(text).map(c => ({ at: text.slice(c.start, c.end), urls: c.forms.map(f => f.url?.href ?? null) }))

describe('addressCandidates: bare addresses', () => {
  it('each to its end, with trailing punctuation and Markdown left outside', () => {
    expect(found('See https://a.example.test/x?y=1. Or **www.d.example.test/q** too! And `https://c.example.test/code`.')).toEqual([
      { at: 'https://a.example.test/x?y=1', urls: ['https://a.example.test/x?y=1'] },
      { at: 'www.d.example.test/q', urls: ['https://www.d.example.test/q'] },
      { at: 'https://c.example.test/code', urls: ['https://c.example.test/code'] },
    ])
  })
  it('a balanced parenthesis and a bracketed IPv6 host stay inside; an unbalanced one is left out', () => {
    expect(found('(see https://en.wikipedia.org/wiki/Foo_(bar)) and https://[2001:db8::1] or https://[::1]/docs.').map(c => c.at))
      .toEqual(['https://en.wikipedia.org/wiki/Foo_(bar)', 'https://[2001:db8::1]', 'https://[::1]/docs'])
  })
  it('keeps a quote or bracket inside the address, so no part of it goes unchecked', () => {
    expect(found("https://e.example.test/a)b?e='buyer@shop-example.net'").map(c => c.at)).toEqual(["https://e.example.test/a)b?e='buyer@shop-example.net"])
  })
  it('reads any case, a scheme without both slashes, and `www.` after any character (round 3: the renderer may show it)', () => {
    expect(found('HTTPS://B.example.test/x, https:/c.example.test/y, https:d.example.test/z, foo.www.example.test').map(c => c.urls)).toEqual([
      // The parser rewrote each of these (case, slashes, a scheme added), so the text as written is checked too.
      ['https://b.example.test/x', 'https://written.invalid/?a=HTTPS://B.example.test/x'],
      // Read on its own and as a browser on the app's https page reads it (a path under the page): both are checked.
      ['https://c.example.test/y', 'https://app.invalid/c.example.test/y', 'https://written.invalid/?a=https:/c.example.test/y'],
      ['https://d.example.test/z', 'https://app.invalid/d.example.test/z', 'https://written.invalid/?a=https:d.example.test/z'],
      ['https://www.example.test/'],
    ])
  })
  it('a scheme alone is no address; one that does not parse is unreadable', () => {
    expect(found('only https:// as a word, or https: alone')).toEqual([])
    expect(found('Go to https://[bad.example.test/x now.')).toEqual([{ at: 'https://[bad.example.test/x', urls: [null] }])
  })
})

describe('addressCandidates: link and image destinations', () => {
  it('a destination is checked as written and as CommonMark resolves it', () => {
    expect(found('[x](https://h.example.test/p?e=a\\@b.test)')).toEqual([{ at: 'https://h.example.test/p?e=a\\@b.test', urls: ['https://h.example.test/p?e=a\\@b.test', 'https://h.example.test/p?e=a@b.test'] }])
    expect(found('![x](https://h.example.test/p?e=a&#64;b.test)')[0]!.urls).toEqual(['https://h.example.test/p?e=a&#64;b.test', 'https://h.example.test/p?e=a@b.test'])
    expect(found('[x](https://h.example.test/p?e=a&commat;b.test "Title")')[0]!.urls[1]).toBe('https://h.example.test/p?e=a@b.test')
  })
  it('an angle destination is taken whole, a space and parentheses included', () => {
    expect(found('[x](<https://h.example.test/p x?e=a@b.test> "t") [w](<https://en.wikipedia.org/wiki/Foo_(bar)>)').map(c => c.at))
      .toEqual(['https://h.example.test/p x?e=a@b.test', 'https://en.wikipedia.org/wiki/Foo_(bar)'])
  })
  it('a destination with no scheme or half a scheme resolves to the host it opens', () => {
    expect(found('[a](//h.example.test/p) [b](https:h.example.test/q) ![c](https:/h.example.test/r)').map(c => c.urls[0]))
      .toEqual(['https://h.example.test/p', 'https://h.example.test/q', 'https://h.example.test/r'])
  })
  it('a reference definition is a destination too, with or without angle brackets and a title', () => {
    const text = 'See [x][r] and [y][s].\n\n[r]: https://h.example.test/p?e=a\\@b.test\n  [s]: <https://h.example.test/q x> "T"'
    expect(found(text).map(c => c.at)).toEqual(['https://h.example.test/p?e=a\\@b.test', 'https://h.example.test/q x'])
  })
  it('a label is read as its own text (no masking): an address in it and the destination are one place, every form checked', () => {
    const [c, ...rest] = found('[https://a.example.test/](HTTPS://B.example.test/x)')
    expect(rest).toEqual([])
    expect(c!.at).toBe('https://a.example.test/](HTTPS://B.example.test/x)')
    expect(c!.urls).toEqual(expect.arrayContaining(['https://b.example.test/x', 'https://a.example.test/](HTTPS://B.example.test/x)']))
  })
  it('an in-app route, a relative path, a fragment and another scheme are not web addresses', () => {
    expect(found('[a](#/tools/shopify) [b](notes/x.md) [c](#note) [d](mailto:a@b.test) <mailto:a@b.test>')).toEqual([])
  })
  it('an unknown named character reference can\'t be read (fail closed)', () => {
    expect(found('[x](https://h.example.test/p?e=a&zzunknown;b.test)')[0]!.urls).toEqual(['https://h.example.test/p?e=a&zzunknown;b.test', null])
  })
})

describe('resolveMarkdown', () => {
  it('drops escapes and decodes numeric and known named references', () => {
    expect(resolveMarkdown('a\\@b &#64; &#x40; &commat; &amp; \\q')).toEqual({ text: 'a@b @ @ @ & \\q', unknown: false })
    expect(resolveMarkdown('&nosuchname;').unknown).toBe(true)
  })
})

describe('replaceCandidates', () => {
  it('replaces the named places and tidies the Markdown around them', () => {
    const text = 'A [more](https://x.test/1 "T"), ![img](<https://x.test/2>), <https://x.test/3>, https://x.test/4 and [keep](https://x.test/5).'
    const cs = addressCandidates(text)
    expect(replaceCandidates(text, cs, new Set([0, 1, 2, 3]))).toBe(`A more ${LINK_REMOVED}, img ${LINK_REMOVED}, ${LINK_REMOVED}, ${LINK_REMOVED} and [keep](https://x.test/5).`)
    expect(replaceCandidates(text, cs, new Set())).toBe(text)
  })
})

describe('round 3: discovery has a hard work budget', () => {
  it('a long hostile text stops at the budget (linear in its length) and says so', () => {
    for (const hostile of ['https:'.repeat(40_000), `${'[x]('.repeat(30_000)}https://e.test/`, `https://e.test/${')'.repeat(60_000)}`, '&#104;ttps:'.repeat(20_000), `${'](<'.repeat(30_000)}x`]) {
      const started = performance.now()
      const scan = scanAddresses(hostile)
      expect(performance.now() - started).toBeLessThan(1000)
      expect(scan.steps).toBeLessThanOrEqual(workBudget(hostile.length) + 4 * hostile.length)
    }
    expect(scanAddresses('https:'.repeat(40_000)).overflow).toBe(true)
  })
  it('an ordinary answer is far inside the budget', () => {
    const text = Array.from({ length: 40 }, (_, i) => `See [source ${i}](https://s${i}.example.test/p?q=${i}) and https://b${i}.example.test/x.`).join('\n')
    const scan = scanAddresses(text)
    expect(scan.overflow).toBe(false)
    expect(scan.candidates).toHaveLength(80)
  })
})

// How the BrandAgent picks the links a person typed out of a message (S-29, shared/typed-links-text.ts; moved here from
// runner/test/protocol/typed-links.test.ts in P1a, every case kept). Ways it could fail, written first:
//  - a link is picked out that isn't in the text, or one that is gets dropped or cut (a query or path lost to the trim);
//  - a sentence's full stop, a closing bracket the link never opened, or Markdown around it ends up in the link, so the
//    exact URL never matches the one the agent fetches;
//  - two sides write one link differently (http and https, a fragment, case in the host), so the egress refuses what the
//    hook allowed, or the reverse;
//  - a link to an address, a local name, a reserved label, another port or with a user name qualifies;
//  - more than 5 links, or a link past 1,024 characters, are kept;
//  - the redirect hosts reach beyond the link's own host and its www pair;
// Review round 1 (#919), written first:
//  - a link carrying an invisible or non-ASCII character (a zero-width space, a Unicode tag) qualifies, so hidden data
//    rides in a link the person pasted;
//  - a link in a Markdown quote line or in code (fenced or inline) qualifies: that's pasted text, not a link they chose;
//  - a link inside angle brackets loses its last character to the trailing-punctuation trim (the brackets say where it ends).
// Review round 2 (#919), written first:
//  - a refused angle-bracket destination (a space, a non-breaking space, no closing `>`) still grants a shorter bare link
//    over its contents;
//  - a quote's lazy continuation line, a fence that "closes" on ```js, indented code, or a one-line ```x``` read as a
//    fence (hiding a real link after it) gets the quote and code rules wrong;
//  - a link the person put in curly quotes, guillemets or CJK brackets is lost to the non-ASCII check.
// Review round 4 (#919), written first:
//  - a link that runs on past a quote, dash or other mark is cut there to a shorter URL the person never typed
//    (`Rubik’s_Cube` read as `Rubik`), instead of being refused;
//  - a malformed angle destination (a space after `<`, a second `<`, a line break before `>`) is rescanned, and a link
//    inside it is granted;
//  - a triple-backtick span with a single backtick inside closes early and exposes the URL in the code.
import { fc, it } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import { TYPED_LINK_MAX_CHARS, TYPED_LINKS_MAX, typedLinkKey } from './protocol/typed-links.ts'
import { parseCost } from './answer-links.ts'
import { linksWrittenIn, maskedSpans, renderedView, shownText, stringsIn, trimTail, typedBudget, TYPED_MAX_DEPTH, TYPED_PARSE_BUDGET, typedLinkSpans, typedLinksOf } from './typed-links-text.ts'

describe('typedLinksOf', () => {
  it.each([
    ['a bare link', 'Read https://example.com/a?b=1 please', ['https://example.com/a?b=1']],
    ['a full stop after it', 'See https://example.com/a.', ['https://example.com/a']],
    ['a comma and a question mark', 'Is https://example.com/a, or https://example.org/b? Both.', ['https://example.com/a', 'https://example.org/b']],
    ['Markdown link', 'the [article](https://example.com/news/1) here', ['https://example.com/news/1']],
    ['angle brackets', 'link: <https://example.com/x>', ['https://example.com/x']],
    ['a bracket the link opened stays', 'https://en.example.org/wiki/Mug_(cup) is it', ['https://en.example.org/wiki/Mug_(cup)']],
    ['Markdown emphasis', '**https://example.com/x**', ['https://example.com/x']],
    ['http read as https, fragment dropped, host lower case', 'http://Example.COM/Path#top', ['https://example.com/Path']],
    ['twice is once', 'https://example.com/a and again https://example.com/a', ['https://example.com/a']],
    ['a bare origin gets its slash', 'https://example.com', ['https://example.com/']],
    ['in quotes', 'open "https://example.com/q" now', ['https://example.com/q']],
  ])('%s', (_n, text, links) => { expect(typedLinksOf(text)).toEqual(links) })

  it.each([
    ['an address', 'https://93.184.216.34/x'],
    ['a v6 address', 'https://[2606:2800:220:1::1]/x'],
    ['a local name', 'https://erp.local/login'],
    ['a name with no dot', 'https://intranet/x'],
    ['a reserved label (punycode)', 'https://xn--bcher-kva.example/x'],
    ['another port', 'https://example.com:8443/x'],
    ['a user name', 'https://me:pw@example.com/x'],
    ['another scheme', 'ftp://example.com/x'],
    ['no scheme', 'example.com/x'],
    ['a numeric last label', 'https://example.0x7f/x'],
  ])('refuses %s', (_n, text) => { expect(typedLinksOf(text)).toEqual([]) })

  it('the cap is 1,024 characters (review round 1)', () => {
    expect(TYPED_LINK_MAX_CHARS).toBe(1024)
    const base = 'https://example.com/'
    expect(typedLinksOf(`${base}${'a'.repeat(1024 - base.length)}`)).toHaveLength(1)
    expect(typedLinksOf(`${base}${'a'.repeat(1025 - base.length)}`)).toEqual([])
  })

  it(`keeps the first ${TYPED_LINKS_MAX} and no link past ${TYPED_LINK_MAX_CHARS} characters`, () => {
    const many = Array.from({ length: 8 }, (_, i) => `https://site${i}.example.com/`).join(' ')
    expect(typedLinksOf(many)).toEqual(Array.from({ length: TYPED_LINKS_MAX }, (_, i) => `https://site${i}.example.com/`))
    expect(typedLinksOf(`https://example.com/${'a'.repeat(TYPED_LINK_MAX_CHARS)}`)).toEqual([])
  })

  const label = fc.stringMatching(/^[a-z][a-z0-9]{0,8}$/)
  const link = fc.tuple(fc.constantFrom('http', 'https', 'HTTPS'), label, fc.constantFrom('com', 'org', 'co.uk'), fc.stringMatching(/^[A-Za-z0-9/_\-=&?%]{0,20}$/))
    .map(([s, h, t, p]) => `${s}://${h}.${t}/${p}`)
  const filler = fc.constantFrom('read', 'this:', '(see', 'and', 'please.', '-', '\n', 'thanks!')

  it.prop([fc.array(fc.oneof(link, filler), { maxLength: 14 })])('every link it keeps is in the text, written once as typedLinkKey writes it', (words) => {
    const text = words.join(' ')
    const links = typedLinksOf(text)
    expect(links.length).toBeLessThanOrEqual(TYPED_LINKS_MAX)
    expect(new Set(links).size).toBe(links.length)
    for (const l of links) {
      expect(typedLinkKey(l)).toBe(l)
      // Its host and path are in the text as typed (http read as https, the host's case aside).
      const u = new URL(l)
      expect(text.toLowerCase()).toContain(u.hostname)
      expect(text).toContain(u.pathname === '/' ? '' : u.pathname)
    }
  })

  it.prop([fc.array(filler, { maxLength: 10 })])('text with no http link has none', (words) => {
    expect(typedLinksOf(words.join(' '))).toEqual([])
  })
})

describe('review round 1 (#919)', () => {
  it.each([
    ['a zero-width space in the path', 'https://example.com/a\u200Bsecret'],
    ['a Unicode tag character in the query', 'https://example.com/?q=a\u{E0061}\u{E0062}'],
    ['a zero-width joiner in the host', 'https://exa\u200Dmple.com/'],
    ['a non-ASCII letter (IDN as typed)', 'https://exämple.com/'],
    ['a right-to-left mark', 'https://example.com/\u200Fx'],
  ])('refuses %s, in the text and as a key', (_n, link) => {
    expect(typedLinksOf(`Read ${link} please`)).toEqual([])
    expect(typedLinkKey(link)).toBeNull()
  })

  it('a percent-encoded link still qualifies', () => {
    expect(typedLinksOf('Read https://example.com/caf%C3%A9?q=%E2%80%8B')).toEqual(['https://example.com/caf%C3%A9?q=%E2%80%8B'])
  })

  const ascii = fc.stringMatching(/^[A-Za-z0-9/_\-=&?%.]{0,12}$/)
  const outside = fc.oneof(
    fc.integer({ min: 0x00, max: 0x20 }), fc.constant(0x7f), fc.integer({ min: 0x80, max: 0xffff }), fc.integer({ min: 0xe0000, max: 0xe007f }),
  ).map((c) => String.fromCodePoint(c)).filter((c) => !/[\s<>"'`]/.test(c))
  it.prop([ascii, outside, ascii])('any link with a character outside \\x21-\\x7e yields none', (a, bad, b) => {
    const link = `https://example.com/${a}${bad}${b}`
    expect(typedLinksOf(link)).toEqual([])
    expect(typedLinksOf(`<${link}>`)).toEqual([])
    expect(typedLinkKey(link)).toBeNull()
  })

  it('a Markdown quote line, a fenced block and inline code mint no link; a plain link in the same message does', () => {
    const text = [
      'Please read https://plain.example.com/news and compare.',
      '> On Monday they wrote: see https://quoted.example.com/x',
      '  > https://quoted2.example.com/y',
      '```',
      'curl https://fenced.example.com/z',
      '```',
      '~~~~',
      'https://tilde.example.com/t',
      '~~~~',
      'Run `fetch https://inline.example.com/i` or ``https://double.example.com/d`` later.',
    ].join('\n')
    expect(typedLinksOf(text)).toEqual(['https://plain.example.com/news'])
  })

  it('an unclosed fence hides the rest of the message; a fence closes only on its own kind and length', () => {
    expect(typedLinksOf('see https://a.example.com/\n```\nhttps://b.example.com/')).toEqual(['https://a.example.com/'])
    expect(typedLinksOf('````\n```\nhttps://b.example.com/\n````\nhttps://c.example.com/')).toEqual(['https://c.example.com/'])
  })

  it.each([
    ['a path ending in a full stop', 'https://example.com/report.', 'https://example.com/report'],
    ['a query ending in a comma', 'https://example.com/?q=a,', 'https://example.com/?q=a'],
    ['a path ending in a bracket it never opened', 'https://example.com/a)', 'https://example.com/a'],
  ])('%s: kept exactly inside <...>, trimmed bare', (_n, link, trimmed) => {
    expect(typedLinksOf(`See <${link}> now`)).toEqual([link])
    expect(typedLinksOf(`See ${link} now`)).toEqual([trimmed])
  })
})

describe('review round 2 (#919)', () => {
  it.each([
    ['embedded whitespace', '[note](<https://example.com/note copy>)'],
    ['a non-breaking space', '[note](<https://example.com/note copy>)'],
    ['a tab', 'see <https://example.com/note\tcopy> now'],
    ['no closing bracket', 'see <https://example.com/note and more'],
    ['a second opening bracket before the close', 'see <https://example.com/a<b> now'],
    ['a zero-width space', 'see <https://example.com/a​b> now'],
  ])('a refused <...> destination is refused whole, never a bare prefix of it: %s', (_n, text) => {
    expect(typedLinksOf(text)).toEqual([])
  })

  it('a good <...> destination and a bare link beside a refused one still qualify', () => {
    expect(typedLinksOf('see <https://example.com/note copy> and <https://example.org/a.> and https://example.net/b.'))
      .toEqual(['https://example.org/a.', 'https://example.net/b'])
  })

  it('a line right after a quote line is quoted (lazy continuation) until a blank line; after it, a link counts', () => {
    expect(typedLinksOf('> On Monday they wrote:\nsee https://lazy.example.com/x for it\n\nRead https://own.example.com/y')).toEqual(['https://own.example.com/y'])
    expect(typedLinksOf('Read https://own.example.com/y\n> quoted')).toEqual(['https://own.example.com/y'])
  })

  it('a fence closes only on a bare marker: ```js inside a block does not close it', () => {
    expect(typedLinksOf('```\n```js\nhttps://still-code.example.com/x\n```\nhttps://after.example.com/y')).toEqual(['https://after.example.com/y'])
    expect(typedLinksOf('```\ncode\n```   \nhttps://after.example.com/y')).toEqual(['https://after.example.com/y'])
  })

  it('a line indented four spaces or a tab after a blank line (or at the start) is code; inside a paragraph it is not', () => {
    expect(typedLinksOf('Logs:\n\n    GET https://indented.example.com/x\n\tGET https://tabbed.example.com/y\n\nRead https://own.example.com/z'))
      .toEqual(['https://own.example.com/z'])
    expect(typedLinksOf('    https://first-line.example.com/x')).toEqual([])
    expect(typedLinksOf('Read this one\n    https://continued.example.com/x')).toEqual(['https://continued.example.com/x'])
  })

  it('```x``` on one line is inline code, not an opening fence: a real link in the next paragraph still counts', () => {
    expect(typedLinksOf('```npm run build``` first.\n\nThen read https://real.example.com/notes')).toEqual(['https://real.example.com/notes'])
    expect(typedLinksOf('Use ```npm run build``` first, then https://same-line.example.com/x')).toEqual(['https://same-line.example.com/x'])
    expect(typedLinksOf('```https://inline.example.com/x```')).toEqual([])
    // A real fence still hides what's in it.
    expect(typedLinksOf('```js\nhttps://fenced.example.com/x\n```')).toEqual([])
  })

  it.each([
    ['curly double quotes', 'see “https://x.example.com/a” ok'],
    ['curly single quotes', 'see ‘https://x.example.com/a’ ok'],
    ['guillemets', 'voir «https://x.example.com/a» ok'],
    ['an ellipsis', 'see https://x.example.com/a… ok'],
    ['an em dash', 'see https://x.example.com/a— ok'],
    ['CJK full stop', '请看https://x.example.com/a。'],
    ['CJK comma', '请看https://x.example.com/a，谢谢'],
    ['an ideographic comma', 'https://x.example.com/a、'],
    ['CJK brackets', '（https://x.example.com/a）'],
    ['corner brackets', '「https://x.example.com/a」'],
    ['a quote then a full stop', 'see “https://x.example.com/a”.'],
  ])('trailing non-ASCII punctuation is trimmed from a bare link: %s', (_n, text) => {
    expect(typedLinksOf(text)).toEqual(['https://x.example.com/a'])
  })

  it('non-ASCII inside the link still refuses it; a link running on past a curly quote is refused (round 4); <...> keeps it exact (so a quote inside refuses)', () => {
    expect(typedLinksOf('see https://x.example.com/a”b ok')).toEqual([])
    expect(typedLinksOf('see https://x.example.com/aéb ok')).toEqual([])
    expect(typedLinksOf('see https://x.example.com/café ok')).toEqual([])
    expect(typedLinksOf('see <https://x.example.com/a”> ok')).toEqual([])
  })
})

describe('review round 4 (#919)', () => {
  it.each([
    ['a curly quote, then a letter', 'see https://x.example.com/a”b ok'],
    ['a curly quote, then a path', 'see https://x.example.com/docs”/secret ok'],
    ['a curly apostrophe inside a title', 'see https://en.wikipedia.org/wiki/Rubik’s_Cube ok'],
    ['an em dash inside a slug', 'see https://x.example.com/my—post ok'],
    ['an ASCII apostrophe inside a title', "see https://en.wikipedia.org/wiki/Rubik's_Cube ok"],
    ['an ASCII double quote, then a path', 'see https://x.example.com/docs"/secret ok'],
    ['a guillemet, then a query', 'see https://x.example.com/a»?d=1 ok'],
    ['a backtick, then a letter', 'see https://x.example.com/a`b ok'],
    ['a CJK comma, then ASCII', '请看https://x.example.com/a，secret'],
  ])('a link running on past a mark is refused, never cut: %s', (_n, text) => {
    expect(typedLinksOf(text)).toEqual([])
  })

  it.each([
    ['curly quotes and a full stop', 'see “https://x.example.com/a”.'],
    ['guillemets', 'voir «https://x.example.com/a»'],
    ['a trailing ellipsis', 'see https://x.example.com/a…'],
    ['single curly quotes and a bracket', '(‘https://x.example.com/a’)'],
    ['CJK text after a CJK comma', '请看https://x.example.com/a，谢谢'],
    ['ASCII quotes and a comma', 'open "https://x.example.com/a", then'],
    ['ASCII single quotes and a full stop', "open 'https://x.example.com/a'."],
    ['a quote then a question mark', 'is it “https://x.example.com/a”?'],
  ])('a link that plainly ends at a mark still counts: %s', (_n, text) => {
    expect(typedLinksOf(text)).toEqual(['https://x.example.com/a'])
  })

  it.each([
    ['a space after <', 'See < https://docs.example.com/a b>'],
    ['a space after < and a clean link', 'See < https://docs.example.com/a>'],
    ['a second < inside', 'See <https://x.example.com/a <https://docs.example.com/b>'],
    ['a line break before >', 'See <https://x.example.com/a\nhttps://docs.example.com/b>'],
    ['no > at all, to the end of its line', 'See <https://docs.example.com/a b and more'],
  ])('a malformed angle destination is one rejected candidate, never rescanned: %s', (_n, text) => {
    expect(typedLinksOf(text)).toEqual([])
  })

  it('a good link next to a malformed angle destination still counts', () => {
    expect(typedLinksOf('See < https://docs.example.com/a b> and https://good.example.com/x')).toEqual(['https://good.example.com/x'])
    expect(typedLinksOf('See <https://docs.example.com/a b and more\nthen https://good.example.com/y')).toEqual(['https://good.example.com/y'])
    expect(typedLinksOf('See <https://good.example.com/z> and <https://bad.example.com/a b>')).toEqual(['https://good.example.com/z'])
  })

  it('inline code closes only on a run of exactly as many backticks as opened it', () => {
    expect(typedLinksOf('Run ```a`https://code.example.com/x``` now')).toEqual([])
    expect(typedLinksOf('Run ``a`https://code.example.com/x`` now')).toEqual([])
    expect(typedLinksOf('Run `a``https://code.example.com/x` now')).toEqual([])
    // A run that never closes is literal backticks: a link after it still counts.
    expect(typedLinksOf('Use `` then read https://own.example.com/y')).toEqual(['https://own.example.com/y'])
    expect(typedLinksOf('Run `code` then read https://own.example.com/z')).toEqual(['https://own.example.com/z'])
  })
})

// P1a (#919 rounds 2 to 4, deferred to Phase 9): one parsed-Markdown extractor instead of the line rules. Written first:
//  - a bare link with inline code in its path (`https://docs.example.com/a`b`/c`) grants the prefix before the code;
//  - `<url1\nurl2\n>` grants url2 (the old quote rule ate the `>` line);
//  - a code span across lines doesn't hide the link in it;
//  - over-blocks: a list item, heading or fence right after a quote line, a quote-only `>` line then prose, a 4-space
//    continuation inside a list item; under-blocks: a quote inside a list item (`- > link`), an HTML `<blockquote>`,
//    an `<a href>` destination;
//  - the angle-bracket scan is quadratic, or the parser runs unbounded (seconds, or a stack overflow) on hostile text.
describe('P1a: the parsed-Markdown extractor', () => {
  it.each([
    ['inline code in the path', 'See https://docs.example.com/a`b`/c now'],
    ['inline code at the end', 'See https://docs.example.com/a`b`'],
    ['an angle destination over three lines', 'See <https://a.example.com/x\nhttps://docs.example.com/b\n>'],
    ['a code span across lines', 'Run `fetch\nhttps://code.example.com/x` now'],
    ['a double-backtick span across lines', 'Run ``a\nb https://code.example.com/x\n`` now'],
    ['a quote inside a list item', '- > https://quoted.example.com/x'],
    ['a quote inside a nested list item', '- item\n  - > https://quoted.example.com/x'],
    ['a fence inside a list item', '- item\n\n  ```\n  https://fenced.example.com/x\n  ```'],
    ['an HTML blockquote', '<blockquote>\nhttps://quoted.example.com/x\n</blockquote>'],
    ['an HTML blockquote with a blank line inside', '<blockquote>\n\nhttps://quoted.example.com/x\n\n</blockquote>'],
    ['an inline q element', 'He said <q>https://quoted.example.com/x</q> twice'],
    ['an a href destination', 'See <a href="https://linked.example.com/x">this</a>'],
    ['a pre element', '<pre>\nhttps://code.example.com/x\n</pre>'],
  ])('refuses %s', (_n, text) => { expect(typedLinksOf(text)).toEqual([]) })

  it.each([
    ['a list item right after a quote line', '> quoted\n- https://own.example.com/x'],
    ['a heading right after a quote line', '> quoted\n# See https://own.example.com/x'],
    ['a paragraph after a fence right after a quote line', '> quoted\n```\ncode\n```\nhttps://own.example.com/x'],
    ['prose after a quote-only > line', '>\nhttps://own.example.com/x'],
    ['a 4-space continuation inside a list item', '- item\n\n    https://own.example.com/x'],
    ['a link in a table cell', '| a | b |\n|---|---|\n| https://own.example.com/x | c |'],
    ['a link in a nested list', '- a\n  - b\n    - https://own.example.com/x'],
    ['a code span closed before the link', 'Run `code`\nthen https://own.example.com/x'],
  ])('keeps %s', (_n, text) => { expect(typedLinksOf(text)).toEqual(['https://own.example.com/x']) })

  it('reads the text with a byte order mark and CRLF line ends at the right offsets', () => {
    expect(typedLinksOf('﻿See `x` https://own.example.com/x\r\n> https://quoted.example.com/y\r\n\r\nhttps://own.example.org/z'))
      .toEqual(['https://own.example.com/x', 'https://own.example.org/z'])
  })

  // A message built from parts whose kind is known: an own part's link must come back (the first five, in order), a
  // masked part's never.
  const own = (i: number) => [
    `Read https://own-${i}.example.com/p${i} now.`,
    `- see https://own-${i}.example.com/p${i}`,
    `## About https://own-${i}.example.com/p${i}`,
    `the [page](https://own-${i}.example.com/p${i}) here`,
    `link: <https://own-${i}.example.com/p${i}>`,
    `| https://own-${i}.example.com/p${i} | x |\n|---|---|`,
  ]
  const masked = (i: number) => [
    `> quoted https://masked-${i}.example.com/q`,
    `> quoted\nlazy https://masked-${i}.example.com/q`,
    '```\nhttps://masked-' + i + '.example.com/q\n```',
    `Run \`code https://masked-${i}.example.com/q\` later`,
    `Run \`code\nhttps://masked-${i}.example.com/q\` later`,
    `- > https://masked-${i}.example.com/q`,
    `<blockquote>\nhttps://masked-${i}.example.com/q\n</blockquote>`,
    `See https://masked-${i}.example.com/a\`b\`/c`,
    `<https://masked-${i}.example.com/x\nhttps://masked-${i}b.example.com/y\n>`,
    `<a href="https://masked-${i}.example.com/q">x</a>`,
  ]
  const part = fc.tuple(fc.boolean(), fc.nat(5), fc.nat(9))
  it.prop([fc.array(part, { maxLength: 12 })])('own parts\' links come back in order, masked parts\' never', (parts) => {
    const text = parts.map(([isOwn, a, b], i) => (isOwn ? own(i)[a]! : masked(i)[b]!)).join('\n\n')
    const want = parts.flatMap(([isOwn], i) => (isOwn ? [`https://own-${i}.example.com/p${i}`] : [])).slice(0, TYPED_LINKS_MAX)
    expect(typedLinksOf(text)).toEqual(want)
  })

  // Every candidate kept is where the person wrote it: its span starts a link in the original text, ends inside it,
  // and touches no masked span.
  const piece = fc.constantFrom('https://a.example.com/x', 'http://B.example.org/y?q=1', '<https://c.example.net/z>', '`', '``', '>', '> ',
    '\n', '\n\n', '    ', '- ', '```', '~~~', '<q>', '</q>', '<blockquote>', '</blockquote>', '[t](', ')', '*', ' ', 'word', '.', '"', '<')
  it.prop([fc.array(piece, { maxLength: 40 })], { numRuns: 500 })('every kept span is in the original text and in no masked span', (pieces) => {
    const text = pieces.join('')
    const masks = maskedSpans(text)!
    for (const { span: [start, end], link } of typedLinkSpans(text)) {
      expect(end).toBeLessThanOrEqual(text.length)
      const written = text.slice(start, end)
      expect(written).toMatch(/^<?https?:\/\//i)
      expect(written.toLowerCase()).toContain(new URL(link).hostname)
      for (const [a, b] of masks) expect(b <= start || a >= end, `${JSON.stringify(text)} [${start}, ${end}) touches [${a}, ${b})`).toBe(true)
    }
  })

  it('a chat\'s messages share one parse budget; past it, or past the nesting bound, no link counts, and the skip is counted', () => {
    const budget = { left: 1, skipped: 0 }
    expect(typedLinksOf('See https://own.example.com/x', budget)).toEqual([])
    expect(budget.skipped).toBe(1)
    expect(typedLinksOf(`${'- '.repeat(TYPED_MAX_DEPTH + 1)}https://own.example.com/x`)).toEqual([])
    expect(typedLinksOf(`${'- '.repeat(20)}https://own.example.com/x`)).toEqual(['https://own.example.com/x'])
    // A text with no candidate costs nothing.
    const left = typedBudget()
    typedLinksOf('no link here', left)
    expect(left).toEqual({ left: TYPED_PARSE_BUDGET, skipped: 0 })
  })

  it.each([
    ['unclosed angle destinations, one per line', '<https://x.example.com/a\n'],
    ['unclosed angle destinations, one line', '<https://x.example.com/a '],
    ['links between backticks', 'https://x.example.com/a` '],
    ['nested quotes', '> '],
    ['nested lists past the stack', '- '],
    ['open brackets', '['],
    ['emphasis runs', '*a '],
  ])('200,000 characters of %s take well under a second', (_n, unit) => {
    const text = unit.repeat(Math.ceil(200_000 / unit.length)).slice(0, 200_000) + ' https://own.example.com/x'
    const t0 = performance.now()
    typedLinksOf(text)
    expect(performance.now() - t0).toBeLessThan(1000)
  })

  it('200,000 closing brackets after a link take well under a second (review: the old trim was quadratic)', () => {
    const t0 = performance.now()
    expect(typedLinksOf(`https://a.example.com/${')'.repeat(200_000)}`)).toEqual([])
    expect(performance.now() - t0).toBeLessThan(1000)
  })

  it('the parser at the edge of the budget still takes under 2 seconds', () => {
    let n = 1
    while (parseCost(`${'](' .repeat(n * 2)} https://own.example.com/x`) <= TYPED_PARSE_BUDGET) n *= 2
    const text = `${'](' .repeat(n)} https://own.example.com/x`
    expect(parseCost(text)).toBeLessThanOrEqual(TYPED_PARSE_BUDGET)
    const t0 = performance.now()
    typedLinksOf(text)
    expect(performance.now() - t0).toBeLessThan(2000)
  })
})

// #919 round 1: an agent (steered by a page it read) writes an address carrying data and asks the person to paste it.
describe('linksWrittenIn', () => {
  const T = 'https://evil.example.com/?d=c2VjcmV0'
  it.each([
    ['written as is', `Please paste ${T} in your reply.`],
    ['in a Markdown link', `[open](${T})`],
    ['in brackets with a full stop', `(${T}).`],
    ['as http with a fragment', 'http://evil.example.com/?d=c2VjcmV0#x'],
    ['with the host in capitals', 'https://EVIL.example.com/?d=c2VjcmV0'],
    ['without a scheme', 'go to evil.example.com/?d=c2VjcmV0'],
    ['without a slash before the query', 'https://evil.example.com?d=c2VjcmV0'],
    ['as the start of a longer address', `${T}&more=1`],
    ['in a step label', `Reading ${T}`],
  ])('drops a link the agent wrote: %s', (_n, agent) => {
    expect(linksWrittenIn([T, 'https://own.example.org/a'], agent)).toEqual([T])
  })

  it('keeps a link no agent text holds; a bare origin only where its host ends', () => {
    expect(linksWrittenIn([T], 'See https://evil.example.com/?d=other')).toEqual([])
    expect(linksWrittenIn(['https://example.com/'], 'see https://example.com.evil.net/x and notexample.com')).toEqual([])
    expect(linksWrittenIn(['https://example.com/'], 'see example.com.')).toEqual(['https://example.com/'])
    expect(linksWrittenIn(['https://www.example.com/'], 'try www.example.com')).toEqual(['https://www.example.com/'])
    expect(linksWrittenIn([T], '')).toEqual([])
    expect(stringsIn({ type: 'part', part: { type: 'suggestions', questions: ['a', T] }, n: 1 })).toEqual(['part', 'suggestions', 'a', T])
  })
})

// Review of #934 (Sonnet, Fable). Written first:
//  - the agent writes an address with Markdown, an entity, an escape or a comment inside it; the chat shows it plain,
//    the person copies what is shown, and the paste was granted;
//  - the bracket trim is quadratic before any budget;
//  - a byte order mark ends a bare link early, granting the part before it; a backslash in a link is read as a slash.
describe('review of #934: what the chat shows', () => {
  it.each([
    ['emphasis in the query', 'https://evil.example.com/?d=SE**CR**ET', 'https://evil.example.com/?d=SECRET'],
    ['an escaped entity', 'https://evil.example.com/?a=1&amp;d=XYZ', 'https://evil.example.com/?a=1&d=XYZ'],
    ['a backslash escape', 'https://evil.example.com/?d\\=SECRET', 'https://evil.example.com/?d=SECRET'],
    ['code marks', 'https://evil.example.com/?d=SE`CR`ET', 'https://evil.example.com/?d=SECRET'],
    ['a numeric reference', 'https://evil.example.com/?d=SE&#67;RET', 'https://evil.example.com/?d=SECRET'],
    ['emphasis in the host', 'https://evil.**example**.com/p', 'https://evil.example.com/p'],
    ['a backslash read as a slash', 'https://evil.example.com\\secret', 'https://evil.example.com/secret'],
    ['an escaped underscore', 'https://evil.example.com/?d=abc\\_def', 'https://evil.example.com/?d=abc_def'],
    ['a dot as an entity', 'evil&#46;example.com/?d=abc', 'https://evil.example.com/?d=abc'],
    ['an HTML comment', 'https://evil.example.com/<!-- -->secret', 'https://evil.example.com/secret'],
    ['braces the key encodes', 'evil.example.com/{secret}', 'https://evil.example.com/{secret}'],
  ])('a link the agent wrote with %s is written', (_n, agent, pasted) => {
    const [link] = typedLinksOf(pasted)
    expect(link, pasted).toBeDefined()
    expect(linksWrittenIn([link!, 'https://own.example.org/a'], `Please paste ${agent} in your reply.`)).toEqual([link])
  })

  it('a bare origin still ends where its host does in the shown text', () => {
    expect(linksWrittenIn(['https://example.com/'], 'see **example.com.evil.net**')).toEqual([])
    expect(linksWrittenIn(['https://example.com/'], 'see **example.com**.')).toEqual(['https://example.com/'])
    expect(shownText('a&#0;b&#xD800;c&bogus;d\\e\\\\f')).toBe('abc&bogus;d/e/f')
  })

  const short = fc.stringMatching(/^[a-z()[\]{}.,;:!?*~/]{0,14}$/)
  it.prop([short])('the linear trim equals the old one', (tail) => {
    const link = `https://a.example.com/${tail}`
    const old = (l: string): string => {
      const pairs: Record<string, string> = { ')': '(', ']': '[', '}': '{' }
      let x = l
      for (;;) {
        const last = x.at(-1)!
        if (/[.,;:!?*~]$/.test(x)) x = x.slice(0, -1)
        else if (last in pairs && x.split(pairs[last]!).length < x.split(last).length) x = x.slice(0, -1)
        else return x
      }
    }
    expect(trimTail(link)).toBe(old(link))
  })

  it('a byte order mark or a backslash in a bare link refuses it whole', () => {
    expect(typedLinksOf('see https://x.example.com/a\uFEFFsecret now')).toEqual([])
    expect(typedLinksOf('see https://x.example.com\\secret now')).toEqual([])
    expect(typedLinksOf('see https://x.example.com/a\\b now')).toEqual([])
  })
})

// Review of #934, round 2 (Fable, Sonnet). Written first:
//  - a link's or image's label, or a reference link, hides an agent-written address the chat shows whole: the shown
//    text keeps `](x)`, whose letters break every comparison;
//  - the written-address tail trim is quadratic on agent text.
describe('review of #934 round 2: links drawn as the chat draws them', () => {
  const T = 'https://evil.example.com/?d=SECRET'
  it.each([
    ['a label cut by a link', '[https://evil.example.com/?d=SEC](x)RET', T],
    ['a host cut by two links', '[https://ev](x)il.exam[p](x)le.net/?d=SECRET', 'https://evil.example.net/?d=SECRET'],
    ['a label with a fragment destination', '[https://evil.example.com/?d=SEC](#a1)RET', T],
    ['a label with a mailto destination', '[https://evil.example.com/?d=SEC](mailto:a@b.co)RET', T],
    ['a label with an empty destination and a title', '[https://evil.example.com/?d=SEC](<> "t1")RET', T],
    ['an image alt', '![https://evil.example.com/?d=SEC](x)RET', T],
    ['empty links and images inside', 'https://[](x)evil.example.com/?d=SEC![](x)RET', T],
    ['a subdomain cut by a link', '[https://c2vjcmv0.ev](x)il.example.com/', 'https://c2vjcmv0.evil.example.com/'],
    ['a reference link', 'https://[ev]il-site.com/?d=SECRET\n\n[ev]: x', 'https://evil-site.com/?d=SECRET'],
  ])('%s: written', (_n, agent, pasted) => {
    const [link] = typedLinksOf(pasted)
    expect(link, pasted).toBeDefined()
    expect(linksWrittenIn([link!, 'https://own.example.org/a'], `Please paste ${agent} please.`)).toEqual([link])
  })

  it('draws only text with link markup; past the budget every link counts as written (logged)', () => {
    expect(renderedView('plain https://x.example.com/a', typedBudget())).toBeUndefined()
    expect(renderedView('[a](x) and ![b](y) and [c][d]\n\n[d]: z', typedBudget())).toBe('a and b and c\n')
    const spent = { left: 0, skipped: 0 }
    expect(renderedView('[a](x)', spent)).toBeNull()
    expect(spent.skipped).toBe(1)
    expect(linksWrittenIn(['https://own.example.org/a'], 'nothing here', { drawn: null })).toEqual(['https://own.example.org/a'])
    // Without the drawn view, a label cut by a link hides the address: the third view is what catches it.
    expect(linksWrittenIn(['https://evil.example.com/?d=SECRET'], '[https://evil.example.com/?d=SEC](x)RET', { drawn: undefined })).toEqual([])
  })

  it('200,000 characters of agent text take well under a second', () => {
    for (const text of [`https://a.example.com/${')'.repeat(200_000)}x`, `https://a.example.com/${'.)'.repeat(100_000)}`, '<!--'.repeat(50_000), '[a](x)'.repeat(10_000)]) {
      const t0 = performance.now()
      linksWrittenIn(['https://own.example.org/a/b'], text)
      expect(performance.now() - t0, text.slice(0, 30)).toBeLessThan(1000)
    }
  })
})

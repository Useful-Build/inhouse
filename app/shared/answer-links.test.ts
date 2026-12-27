// Where the answer check finds a web address (Stage 2 S-26). Ways it can fail, written first:
//  1. a place the chat's renderer opens is missed, or read differently (an escape, a character reference, a space inside
//     `<...>`, a reference definition, a scheme without both slashes, no scheme), so the check reads one address and the
//     browser opens another;
//  2. an address is cut short (a balanced parenthesis, a bracketed IPv6 host), so part of it goes unchecked, or Markdown
//     punctuation is taken into it;
//  3. a form that can't be read (an address that doesn't parse) counts as clean;
//  4. a relative path, an in-app route or another scheme is checked as a web address;
//  5. (round 4) the scan and the renderer read the Markdown differently (a CRLF, a quote mark on a continued line, a
//     non-breaking space inside a bare address), or the scan's own work runs past its budget.
// The route tests (server/egress/answer-links.test.ts) and the render test (src/screens/chat/answer-links.render.test.ts)
// check what's stored and rendered on their own terms.
import { describe, expect, it, vi } from 'vitest'
import { fc, test as fcTest } from '@fast-check/vitest'
import { keepBareGreaterThan } from './markdown-quote.ts'
import { CUT_JOINTS, CUT_SCHEME_CASES, CUT_TARGETS, CUT_WRAPS, cutScheme, EMAIL, NUMBER, orderLeaks, OUT_HOST } from '../server/egress/testing/answer-link-cases.ts'
import { cleanAnswerLinks } from '../server/egress/answer-links.ts'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { gfmFromMarkdown } from 'mdast-util-gfm'
import { gfm } from 'micromark-extension-gfm'
import { addressCandidates, CODE_LINE, containerDepth, JAMMED_MAX, LINK_REMOVED, mayHoldAddress, mergeCandidates, PARSE_BUDGET, PARSE_MAX_DEPTH, parseBudget, parseCost, readLines, replaceCandidates, scanAddresses, styleSemicolons, workBudget, type AddressCandidate } from './answer-links.ts'
import { runs } from './testing/prop-runs.ts'
import { parserWork } from './testing/parser-work.ts'
import { DEEP, doublingRatio, fastestOf3 } from './testing/wall-clock.ts'

vi.mock('mdast-util-from-markdown', async real => (await import('./testing/parser-work.ts')).countedParser(await real()))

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
    const text = 'HTTPS://B.example.test/x, https:/c.example.test/y, https:d.example.test/z, foo.www.example.test'
    expect(found(text).map(c => c.urls)).toEqual([
      ['https://b.example.test/x'],
      // Read on its own and as a browser on the app's https page reads it (a path under the page): both are checked.
      ['https://c.example.test/y', 'https://app.invalid/c.example.test/y'],
      ['https://d.example.test/z', 'https://app.invalid/d.example.test/z'],
      ['https://www.example.test/'],
    ])
    // Round 4: each form carries its spelling, which the leak check reads beside the address (no stand-in address around
    // it, as rounds 2 and 3 had: that one encoded the spelling once more than the leak check decodes).
    expect(addressCandidates(text).map(c => [...new Set(c.forms.map(f => f.text))])).toEqual([['HTTPS://B.example.test/x'], ['https:/c.example.test/y'], ['https:d.example.test/z'], ['www.example.test']])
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
  it('a label is read as its own text, and two addresses written together are two', () => {
    expect(found('[https://a.example.test/](HTTPS://B.example.test/x)').map(c => c.urls[0])).toEqual(['https://a.example.test/', 'https://b.example.test/x'])
  })
  it('an in-app route, a relative path, a fragment and another scheme are not web addresses', () => {
    expect(found('[a](#/tools/shopify) [b](notes/x.md) [c](#note) [d](mailto:a@b.test) <mailto:a@b.test>')).toEqual([])
  })
  it('a named character reference is read from the parser\'s own list: any name it knows is decoded, one it doesn\'t is the text it is', () => {
    // `&fjlig;` is "fj": a name the scan's own short list (rounds 1 to 3) didn't hold.
    expect(found('[x](https://h.example.test/p?e=&fjlig;ord@b.test)')[0]!.urls).toEqual(['https://h.example.test/p?e=&fjlig;ord@b.test', 'https://h.example.test/p?e=fjord@b.test'])
    // No such name: the renderer links it as written, so that is the one address there is.
    expect(found('[x](https://h.example.test/p?e=a&zzunknown;b.test)')[0]!.urls).toEqual(['https://h.example.test/p?e=a&zzunknown;b.test'])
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
      const { out: scan, calls, chars } = parserWork(() => scanAddresses(hostile))
      expect(scan.steps).toBeLessThanOrEqual(workBudget(hostile.length) + 4 * hostile.length)
      // The parser reads the text once at most (its rewrite adds a `\` before a `>`).
      expect(calls).toBeLessThanOrEqual(1)
      expect(chars).toBeLessThanOrEqual(2 * hostile.length)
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

// Round 4 of PR #921's review. Rounds 1 to 3 found a link's address with a hand-written scan, and each round it read some
// Markdown differently from the renderer. Each test here failed on 3b9a1515 (the head the review read).
describe('round 4: a destination is where the renderer\'s own parser puts it', () => {
  const WHOLE = 'https://h.example.test/p x?e=a@b.test'
  it.each([
    ['a CRLF after the opening parenthesis', `[x](\r\n<${WHOLE}> "t")`],
    ['a CRLF after a definition\'s colon', `See [x].\r\n\r\n[x]:\r\n<${WHOLE}>`],
    ['a definition continued on a quoted line', `> [x]:\n> <${WHOLE}>\n\nSee [x]`],
    ['a link continued on a quoted line', `> see [x](\n> <${WHOLE}> "t")`],
    ['a link continued on a list item\'s line', `- see [x](\n  <${WHOLE}>)`],
  ])('%s: the whole angle destination is one place, the part after its space included', (_, text) => {
    const places = found(text)
    expect(places.map(c => c.at)).toEqual([WHOLE])
    expect(places[0]!.urls[0]).toBe('https://h.example.test/p%20x?e=a@b.test')
  })
  it('a bare address the renderer links through a non-breaking space is read to where the link ends', () => {
    // remark-gfm's second pass links `www.` after a slash, up to the next space, tab or line break: not a no-break space.
    const [place] = found('a/www.d.example.test/x\u00a0tail-48151623 end')
    expect(place!.at).toBe('www.d.example.test/x\u00a0tail-48151623')
    expect(place!.urls.some(u => u?.includes('48151623'))).toBe(true)
  })
  it('backslashes for the two slashes of an address with no scheme name its host, as the browser reads them', () => {
    // Written with each backslash escaped, and as the parser decodes it: both spell the one address.
    expect(found('[x](\\\\\\\\h.example.test/p?e=a@b.test)').map(c => [...new Set(c.urls)])).toEqual([['https://h.example.test/p?e=a@b.test']])
    expect(found('[x](/\\\\h.example.test/p)').map(c => [...new Set(c.urls)])).toEqual([['https://h.example.test/p']])
  })
  it('a tab a character reference puts inside a scheme is dropped, as the browser drops it', () => {
    expect(found('[x](ht&Tab;tps://h.example.test/p)')[0]!.urls).toContain('https://h.example.test/p')
  })
})

describe('an address ends where the renderer ends it: at a space, a tab or a line break, and at nothing else', () => {
  it.each([
    ['a no-break space', '\u00a0'], ['a byte order mark', '\ufeff'], ['a form feed', '\f'], ['a vertical tab', '\v'], ['a line separator', '\u2028'],
    ['a paragraph separator', '\u2029'], ['an ideographic space', '\u3000'], ['an em space', '\u2003'], ['a narrow no-break space', '\u202f'],
  ])('%s is part of the address, where the renderer links it and where it only shows it', (_, c) => {
    const address = `https://a.example.test/p${c}tail`
    // In a code span and after a letter the renderer makes no link: the text scan alone reads these.
    for (const text of [`Open \`${address}\` now.`, `x${address} now`, `a/www.a.example.test/p${c}tail now`]) {
      const places = found(text)
      expect(places).toHaveLength(1)
      expect(places[0]!.at.endsWith(`/p${c}tail`)).toBe(true)
    }
  })

  it.each([['a space', ' '], ['a tab', '\t'], ['a line feed', '\n'], ['a carriage return', '\r']])('%s still ends it', (_, c) => {
    expect(found(`x https://a.example.test/p${c}tail now`).map(p => p.at)).toEqual(['https://a.example.test/p'])
  })
})

describe('an address in any script is an address', () => {
  const HOST = '日本.日本'
  const PATH = '山田'
  const puny = new URL(`https://${HOST}/`).host
  it.each([
    ['a www. address', `See www.${HOST}/${PATH} now`, `www.${HOST}/${PATH}`, `https://www.${puny}/${encodeURI(PATH)}`],
    ['an https address', `Open https://${HOST}/${PATH}`, `https://${HOST}/${PATH}`, `https://${puny}/${encodeURI(PATH)}`],
    ['an address in a code span', `Open \`https://${HOST}/${PATH}\` now.`, `https://${HOST}/${PATH}`, `https://${puny}/${encodeURI(PATH)}`],
    ['an address after a letter', `Open xhttps://${HOST}/${PATH} now.`, `https://${HOST}/${PATH}`, `https://${puny}/${encodeURI(PATH)}`],
  ])('%s with no ASCII letter or digit after its scheme is read', (_, text, at, url) => {
    const places = found(text)
    expect(places.map(p => p.at)).toEqual([at])
    expect(places[0]!.urls).toContain(url)
  })

  it('a scheme with only punctuation after it still names no address', () => {
    expect(found('Use https: here, then https://... and (http://), or HTTPS:!')).toEqual([])
  })
})

describe('round 4: the parse and the merge are inside the budget', () => {
  const place = (start: number, end: number, text: string): AddressCandidate => ({ start, end, forms: [{ text, url: new URL(`https://e.test/${text}`) }] })
  it('merging places that overlap is charged step by step and linear: 50,000 places over one span take under 40 steps each', () => {
    const n = 50_000
    const places = [place(0, n + 10, 'whole'), ...Array.from({ length: n }, (_, i) => place(i, i + 5, `p${i}`)), ...Array.from({ length: n }, (_, i) => place(i, i + 5, `p${i}`))]
    let steps = 0
    const merged = mergeCandidates(places, k => { steps += k })
    expect(merged).toHaveLength(1)
    // Each form once, however many places held it.
    expect(merged[0]!.forms).toHaveLength(n + 1)
    expect(steps).toBeGreaterThanOrEqual(places.length)
    expect(steps).toBeLessThanOrEqual(40 * places.length)
  })
  it('the merge stops when the budget runs out', () => {
    class Stop extends Error {}
    let steps = 0
    const places = Array.from({ length: 1000 }, (_, i) => place(0, 10 + i, `p${i}`))
    expect(() => mergeCandidates(places, k => { steps += k; if (steps > 500) throw new Stop() })).toThrow(Stop)
  })
  it('a scan given too few steps for its merge reports overflow: the budget covers the scan to its last step', () => {
    // One angle destination over 300 bare addresses: 301 places that all overlap.
    const text = `[x](<${Array.from({ length: 300 }, (_, i) => `https://s${i}.example.test/p`).join(' ')}>)`
    const whole = scanAddresses(text)
    expect(whole.overflow).toBe(false)
    expect(whole.candidates).toHaveLength(1)
    expect(whole.candidates[0]!.forms.length).toBeGreaterThanOrEqual(301)
    expect(scanAddresses(text, { budget: whole.steps }).overflow).toBe(false)
    // The merge is the scan's last work: the steps it charges are the last 600 and more (two per place).
    expect(scanAddresses(text, { budget: whole.steps - 600 }).overflow).toBe(true)
  })
  it('text the parser would take too long on is past the parse budget, whatever it holds: reported, never parsed', () => {
    for (const hostile of [`https://e.test/ ${'*'.repeat(6000)}a${'*'.repeat(6000)}`, `https://e.test/\n${'> '.repeat(8000)}x`, `https://e.test/\n\n${'a\n=\n\n'.repeat(12_000)}`, `www.e.test ${'[x]('.repeat(4000)}`]) {
      expect(parseCost(hostile)).toBeGreaterThan(PARSE_BUDGET)
      const { out: scan, calls } = parserWork(() => scanAddresses(hostile))
      expect(calls).toBe(0)
      expect(scan).toMatchObject({ candidates: [], overflow: true })
    }
  })
  // The deep twin of the 1,000 ms cap this test had (CH-14, round 1 Opus M4): `calls === 0` proves the parser is skipped,
  // not that the cost estimate and the scan before it are linear. Doubling each hostile text at most triples the time.
  it.runIf(DEEP)('refusing text past the parse budget takes time linear in its length: doubling it at most triples the time', () => {
    const shapes: [string, (n: number) => string, number][] = [
      ['emphasis runs', n => `https://e.test/ ${'*'.repeat(n)}a${'*'.repeat(n)}`, 6000],
      ['nested quotes', n => `https://e.test/\n${'> '.repeat(n)}x`, 8000],
      ['setext headings', n => `https://e.test/\n\n${'a\n=\n\n'.repeat(n)}`, 12_000],
      ['open links', n => `www.e.test ${'[x]('.repeat(n)}`, 4000],
    ]
    for (const [name, at, n] of shapes) {
      expect(parseCost(at(n)), name).toBeGreaterThan(PARSE_BUDGET)
      expect(doublingRatio(k => { scanAddresses(at(k)) }, n), name).toBeLessThan(3)
    }
  })
  it('a batch shares one parse budget: a text is parsed only while the budget lasts', () => {
    const text = `See https://a.example.test/x.\n\n${'Plain words, a comma, and a full stop.\n'.repeat(60)}`
    const cost = parseCost(text)
    const budget = { left: cost * 2 + 1 }
    expect(scanAddresses(text, { parse: budget }).overflow).toBe(false)
    expect(scanAddresses(text, { parse: budget }).overflow).toBe(false)
    expect(budget.left).toBe(1)
    expect(scanAddresses(text, { parse: budget })).toMatchObject({ candidates: [], overflow: true })
    // A text with no address isn't parsed, so it costs nothing.
    expect(scanAddresses('No address here.', { parse: budget })).toMatchObject({ candidates: [], overflow: false })
    expect(parseBudget().left).toBe(PARSE_BUDGET)
  })
  it('an ordinary long answer is inside the parse budget three times over (the check scans a cleaned answer up to three times)', () => {
    const table = `| Product | Price | Source |\n|---|---|---|\n${Array.from({ length: 80 }, (_, i) => `| Trail bottle ${i} insulated steel | $${20 + i}.00 | [Trailgear](https://trailgear.example.test/products/bottle-${i}?variant=${1000 + i}) |`).join('\n')}`
    const prose = Array.from({ length: 60 }, (_, i) => `Paragraph ${i}: the supplier's page (https://supplier.example.test/linen/${i}) lists the weave, the weight and the price, and says when it ships.`).join('\n\n')
    for (const text of [table, prose, `${prose}\n\n${table}`]) {
      expect(parseCost(text) * 3).toBeLessThan(PARSE_BUDGET)
      expect(scanAddresses(text).overflow).toBe(false)
    }
    expect(scanAddresses(table).candidates).toHaveLength(80)
  })
})

describe('P1b: an address that runs from one node into the next is a place', () => {
  const E = 'buyer.k@shop-example.net'
  it('a link\'s label and the text after it (the leak on main, seed -203137931): the label is the place, read with what the chat draws after it', () => {
    expect(found(`[https://evil.example/?d=](x)${E}`)).toEqual([{ at: 'https://evil.example/?d=', urls: ['https://evil.example/?d=', `https://evil.example/?d=${E}`] }])
  })
  it('a code span, an image\'s text and raw HTML (shown as text) run on into the text after them the same way', () => {
    for (const written of [`\`https://e.test/?d=\`${E}`, `![https://e.test/?d=](/i.png)${E}`, `[\`https://e.test/?d=\`](x)${E}`]) {
      const places = found(written)
      expect(places).toHaveLength(1)
      expect(places[0]!.urls).toContain(`https://e.test/?d=${E}`)
    }
    // The place is the part in the node the address starts in: for an image, the whole image.
    expect(found(`![https://e.test/?d=](/i.png)${E}`)[0]!.at).toBe('![https://e.test/?d=](/i.png)')
    expect(found('https://e.test/?d=<b>48151623').flatMap(p => p.urls)).toContain('https://e.test/?d=%3Cb%3E48151623')
  })
  it('a web link\'s address is drawn after its label when the chat won\'t open it: the link is a place for the address and what follows its `)`', () => {
    const places = found(`[x](https://e.test/?d=)${E} now`)
    expect(places.map(p => p.at)).toEqual(['[x](https://e.test/?d=)'])
    expect(new Set(places[0]!.urls)).toEqual(new Set(['https://e.test/?d=', `https://e.test/?d=)${E}`]))
    // The same through a reference: the definition is the address's own place, the reference the drawn one's.
    expect(found(`[x][r]${E}\n\n[r]: https://e.test/?d=`).map(p => p.at)).toEqual(['[x][r]', 'https://e.test/?d='])
  })
  it('an image with no text between an address and what follows draws nothing or its own address: both are read', () => {
    const urls = found('`https://e.test/?d=4815`![](x)1623').flatMap(p => p.urls)
    expect(urls).toContain('https://e.test/?d=48151623')
    expect(urls).toContain('https://e.test/?d=4815x1623')
  })
  it('an image with no text is a choice apart from an image\'s text: its address left out while the text is drawn is read', () => {
    // The chat leaves out an unlisted host's no-alt picture and draws the next image's alt, so it draws this address.
    const urls = found('https![](<x y>)![://](u)evil.example.com/?d=SECRET').flatMap(p => p.urls)
    expect(urls).toContain('https://evil.example.com/?d=SECRET')
  })
  it('a space, a line break or a table cell between two nodes ends the address; a text with one node has nothing more to read', () => {
    expect(found(`[https://e.test/?d=](x) ${E}`)).toEqual([{ at: 'https://e.test/?d=', urls: ['https://e.test/?d='] }])
    expect(found(`| https://e.test/?d= | ${E} |\n| - | - |`).flatMap(p => p.urls)).toEqual(['https://e.test/?d='])
    expect(found('See https://e.test/a, then.')).toEqual([{ at: 'https://e.test/a', urls: ['https://e.test/a'] }])
  })
  it('the check\'s own mark ends a run: an address before a removed link is read as it was before the removal', () => {
    expect(found(`[1](https://a.example.test/p)${LINK_REMOVED}[3](https://c.example.test/p)`).map(p => p.urls)).toEqual([['https://a.example.test/p'], ['https://c.example.test/p']])
  })
  it('a run from a link\'s shown address lists every other shown address touching its label, nearest first, and a space ends it', () => {
    const A = 'https://a.example.test/1'
    const B = 'https://b.example.test/2'
    const C = 'https://c.example.test/3'
    const touched = (text: string) => [...new Map(addressCandidates(text).flatMap(c => c.forms).filter(f => f.touched !== undefined).map(f => [f.touched!, f.touchers])).entries()]
    expect(touched(`[1](${A})[2](${B})[3](${C})tail`)).toEqual([[B, [A]], [C, [B, A]]])
    expect(touched(`[1](${A}) [2](${B})tail`)).toEqual([])
    expect(addressCandidates(`[1](${A}) [2](${B})tail`).flatMap(c => c.forms).some(f => f.shown === B)).toBe(true)
  })
})

// Wall-clock guards here are held as a ratio, and run in the deep tier only (shared/testing/wall-clock.ts). Each
// guard times a calibration task in the same run (the same input, with the work that could go wrong left out) and
// holds the guarded work to K times it; both slow down together on a slow machine. The milliseconds that stay are a
// cap for a hang, 10 times the laptop's time or more. The PR run holds the same work as a count.

describe('P1b: many addresses in one run of characters', () => {
  const bare = (n: number) => Array.from({ length: n }, (_, i) => `https://s${i}.example.test/p`).join(',')
  it(`up to ${JAMMED_MAX} are each read to the run's end`, () => {
    const scan = scanAddresses(bare(JAMMED_MAX))
    expect(scan.overflow).toBe(false)
    expect(scan.candidates).toHaveLength(1)
    expect(scan.candidates[0]!.forms).toHaveLength(JAMMED_MAX)
    expect(scan.candidates[0]!.forms.every(f => f.url !== null)).toBe(true)
  })
  it('more are one place that can\'t be read, from the first to the run\'s end, at a cost linear in the run (it was quadratic, and the whole answer was removed)', () => {
    const perChar: number[] = []
    for (const n of [JAMMED_MAX + 1, 50, 200, 400]) {
      const text = `See ${bare(n)}. Done.`
      const scan = scanAddresses(text)
      expect(scan.overflow).toBe(false)
      expect(scan.candidates.map(c => text.slice(c.start, c.end))).toEqual([`${bare(n)}.`])
      expect(scan.candidates[0]!.forms.some(f => f.url === null)).toBe(true)
      perChar.push(scan.steps / text.length)
    }
    expect(Math.max(...perChar)).toBeLessThan(160)
    expect(perChar.at(-1)!).toBeLessThan(perChar[0]! * 1.2)
  })
  it('links written back to back are not such a run: 400 of them are 400 places, in steps linear in the text', () => {
    const text = Array.from({ length: 400 }, (_, i) => `[${i + 1}](https://s${i}.example.test/p)`).join('')
    const scan = scanAddresses(text)
    expect(scan.overflow).toBe(false)
    expect(scan.candidates).toHaveLength(400)
    expect(scan.candidates.every(c => c.forms.every(f => f.url !== null))).toBe(true)
    expect(scan.steps).toBeLessThan(workBudget(text.length) / 2)
  })
  it('a text of 1,000 links keeps the scan inside its budget: the links\' own parts are taken in the parser\'s order, with no sort to pay for', () => {
    const text = Array.from({ length: 1000 }, (_, i) => `[s](https://s${i % 7}.example.test/p)`).join('\n\n')
    const scan = scanAddresses(text)
    expect(scan.overflow).toBe(false)
    expect(scan.candidates).toHaveLength(1000)
    expect(scan.steps).toBeLessThan(workBudget(text.length) / 2)
  })
  // Opus's review of db3a449f: a link the chat won't open, an image with text and one without make eight drawings, and
  // each one asked for the same spellings again at full price. These two were past the budget (1.06 and 1.02 of it), so
  // the whole answer was removed; a spelling is now read once in a scan.
  const CHOICES = '[x](https://out.example.test/a) ![alt](https://img.example.test/a.png) ![](https://img.example.test/b.png)'
  it(`20 runs of ${JAMMED_MAX} addresses beside all three of the renderer's choices stay inside the budget`, () => {
    const run = (k: number) => Array.from({ length: JAMMED_MAX }, (_, i) => `https://s${k}x${i}.example.test/p`).join(',')
    const text = `${Array.from({ length: 20 }, (_, k) => run(k)).join(' ')} ${CHOICES}`
    const scan = scanAddresses(text)
    expect(scan.overflow).toBe(false)
    expect(scan.candidates).toHaveLength(23)
    expect(scan.candidates.every(c => c.forms.every(f => f.url !== null))).toBe(true)
  })
  it('5 long runs that each start 16 addresses stay inside the budget beside the same three choices', () => {
    const text = `${Array.from({ length: 5 }, () => 'http:a'.repeat(16) + 'x'.repeat(2000)).join(' ')} ${CHOICES}`
    const scan = scanAddresses(text)
    expect(scan.overflow).toBe(false)
    expect(scan.candidates).toHaveLength(4)
  })
})

// Sonnet's review of db3a449f: the chat draws a definition's address after every reference to it, so the drawn text
// can be far longer than the text as written, and it was built before any of it was paid for.
describe('P1b: many references to one definition', () => {
  const definition = (length: number) => `https://docs.example.test/${'a'.repeat(length - 26)}`
  it('30 references back to back to a 300-character address are each a place, inside the budget', () => {
    const text = `${'[a][x]'.repeat(30)}\n\n[x]: ${definition(300)}`
    const scan = scanAddresses(text)
    expect(scan.overflow).toBe(false)
    expect(scan.candidates).toHaveLength(30)
    expect(scan.candidates.every(c => c.forms.every(f => f.url !== null))).toBe(true)
  })
  it('700 references to a 100,000-character address overflow, with the text parsed once', () => {
    const text = `${'[a][x]'.repeat(700)}\n\n[x]: ${definition(100_000)}`
    const { out: scan, calls, chars } = parserWork(() => scanAddresses(text))
    expect(scan).toMatchObject({ candidates: [], overflow: true })
    expect(calls).toBe(1)
    expect(chars).toBeLessThanOrEqual(2 * text.length)
  })
  it.runIf(DEEP)('700 references to a 100,000-character address overflow before the drawn text (70 million characters) is built', () => {
    const text = `${'[a][x]'.repeat(700)}\n\n[x]: ${definition(100_000)}`
    // That writing has no count to read (it is the parser's tree being read), so the clock is held, against the same
    // scan of 7 references to the same address: the parse of the definition is most of both. On a laptop the 700 take
    // 0.5 to 0.7 of the 7 (77 ms against 135: they overflow before the drawn text is built); K is 2. When each reference
    // wrote the address out again, the 700 took 8 to 10 times the 7 (1.1 to 1.4 s).
    const few = `${'[a][x]'.repeat(7)}\n\n[x]: ${definition(100_000)}`
    const took = fastestOf3(() => {
      const scan = scanAddresses(text)
      expect(scan.overflow).toBe(true)
      expect(scan.candidates).toEqual([])
    }, () => { expect(scanAddresses(few).overflow).toBe(false) }, 2)
    expect(took.guarded / took.calibration).toBeLessThan(2)
    expect(took.guarded, 'a cap for a hang: 65 times the laptop\'s 77 ms').toBeLessThan(5000)
  })
})

describe('P1b: each pass over the text is paid for before it is made', () => {
  it('a text the quick check turns away costs the two readings of that check and nothing else', () => {
    const text = 'The bottle keeps drinks cold for a day.'
    expect(scanAddresses(text)).toEqual({ candidates: [], steps: 2 * text.length, overflow: false })
  })
  it('the parser\'s budget is spent only when the quick check, the offsets and the cost readings are all paid: one step short and the scan stops first', () => {
    const text = 'See [the guide](https://docs.example.test/returns) for returns.'
    // Two readings by the quick check, one for the offsets, two for `parseCost` and the depth of its markers.
    const paid = 2 * text.length + text.length + 2 * text.length
    const short = parseBudget()
    expect(scanAddresses(text, { budget: paid - 1, parse: short })).toMatchObject({ candidates: [], overflow: true })
    expect(short.left).toBe(PARSE_BUDGET)
    const enough = parseBudget()
    scanAddresses(text, { budget: paid, parse: enough })
    expect(enough.left).toBe(PARSE_BUDGET - parseCost(text))
  })
})

describe('P1b: stacked list and quote markers are held to a depth the parse bound covers', () => {
  it('counts the markers a line opens with: quotes, bullets and numbers, each before a space', () => {
    expect(containerDepth('plain\n> - 1. x\n- x')).toBe(3)
    expect(containerDepth('- - - x')).toBe(3)
    expect(containerDepth('>>> x')).toBe(3)
    expect(containerDepth('-x -y 1.5 *bold*')).toBe(0)
    expect(containerDepth('1) 2. -\t+ x')).toBe(4)
  })
  it(`a line past ${PARSE_MAX_DEPTH} markers isn't parsed: reported as past the budget, whatever it holds, in no time`, () => {
    for (const marker of ['- ', '* ', '1. ', '> ', '- > ']) {
      const line = marker.repeat(Math.ceil((PARSE_MAX_DEPTH + 1) / marker.trim().split(' ').length))
      expect(scanAddresses(`${line}https://e.test/x`)).toMatchObject({ candidates: [], overflow: true })
    }
    // What the bound misses without the cap: 2,000 markers are a fifteenth of the budget, and seconds of parsing.
    const deep = `${'- '.repeat(2000)}https://e.test/x`
    expect(parseCost(deep)).toBeLessThan(PARSE_BUDGET / 10)
    // Turned away before the parser runs: none of the batch's parse budget is spent on it.
    const parse = parseBudget()
    expect(scanAddresses(deep, { parse })).toMatchObject({ candidates: [], overflow: true })
    expect(parse.left).toBe(PARSE_BUDGET)
    // The parser's own stack runs out a little further on (round 4 caught the throw): never reached now.
    expect(scanAddresses(`${'- '.repeat(4000)}https://e.test/x`)).toMatchObject({ candidates: [], overflow: true })
  })
  it('at the cap an address is still found', () => {
    expect(found(`${'- '.repeat(PARSE_MAX_DEPTH)}https://e.test/x`).map(p => p.at)).toEqual(['https://e.test/x'])
  })
  // The parser counts nothing, so its time is what is held: against its own time on plain prose, which it reads in
  // linear time. On a laptop a text of 100 stacked markers a line takes 2 to 31 times as long as the same number of
  // characters of prose (`- ` and `* ` 22 to 31, `1. ` 8 to 11, `> ` 2 to 6); K is 50, and the old 750 ms was 60 to
  // 120 times there. Past the cap the ratio grows with the depth: 65 to 80 times at 400 markers, 280 to 345 times at
  // 2,000 (the depth the bound missed), so this fails if the cap goes. The prose is 10 times as long as the text, so
  // the two parses take about as long as each other: a short one beside a long one is held up less on a machine with
  // more work than cores, and the ratio came out at 77 there. In milliseconds the slowest of these takes 330 on a
  // laptop.
  it.runIf(DEEP)('at the cap the parser stays inside the bound: texts of stacked markers that fill the budget parse in at most 50 times the time of as much plain prose', () => {
    const parse = (text: string) => () => { fromMarkdown(text, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] }) }
    const SENTENCE = 'The bottle keeps drinks cold for a day and is sold in three sizes. '
    const PROSE_TIMES = 10
    const prose = (length: number) => Array.from({ length: Math.ceil(length / SENTENCE.length) }, (_, i) => (i % 6 === 5 ? `${SENTENCE}\n\n` : SENTENCE)).join('').slice(0, length)
    for (const marker of ['- ', '* ', '1. ', '> ']) {
      const line = `${marker.repeat(PARSE_MAX_DEPTH)}x`
      // Lines with no blank line between them (one run), and paragraphs of one line: each as many as the budget takes.
      for (const join of ['\n', '\n\n']) {
        let lines = 8
        while (parseCost(Array.from({ length: lines * 2 }, () => line).join(join)) <= PARSE_BUDGET) lines *= 2
        const text = Array.from({ length: lines }, () => line).join(join)
        expect(parseCost(text)).toBeGreaterThan(PARSE_BUDGET / 5)
        const took = fastestOf3(parse(text), parse(prose(PROSE_TIMES * text.length)), 50 / PROSE_TIMES)
        expect(took.guarded / (took.calibration / PROSE_TIMES), `${marker}x${lines}`).toBeLessThan(50)
        expect(took.guarded, 'a cap for a hang: 60 times the laptop\'s slowest').toBeLessThan(20_000)
      }
    }
  // Eight texts, each parsed up to three times beside its prose: about 7 seconds on a laptop when each passes in one
  // round, and three times that on a slow path, on a machine that may be half as fast.
  }, 90_000)
})

// The reviews of 3ae110e3: every cut-scheme case ran beside a source link, whose `https:` got the text parsed whatever
// the quick check did. Here each is the whole text, so only the quick check's reading of it gets it to the parser.
describe('P1b: a scheme cut by markup is read with nothing else in the text', () => {
  it.each(CUT_SCHEME_CASES)('%s: the quick check keeps it and the scan finds a place', (_, text) => {
    expect(mayHoldAddress(text)).toBe(true)
    expect(scanAddresses(text).candidates).not.toEqual([])
  })
  it('a relative link alone is parsed and has no address', () => {
    const text = 'See [orders](/orders/1001).'
    const parse = parseBudget()
    expect(scanAddresses(text, { parse })).toMatchObject({ candidates: [], overflow: false })
    expect(parse.left).toBe(PARSE_BUDGET - parseCost(text))
  })
  it('a text with no markup that makes a scheme is still turned away unparsed', () => {
    for (const text of ['Ships in two days. Top sellers: bottles, lids.', 'ht tp s: and ww w. are not addresses', 'x < y and y > z, see `p`: fine', 'htt<b>p</b>s is shown with its tags']) {
      expect(mayHoldAddress(text), text).toBe(false)
    }
  })
  fcTest.prop([fc.tuple(fc.constantFrom(...CUT_TARGETS), fc.array(fc.integer({ min: 1, max: 7 }), { minLength: 1, maxLength: 3 }),
    fc.array(fc.constantFrom(...CUT_WRAPS), { minLength: 4, maxLength: 4 }), fc.array(fc.constantFrom(...CUT_JOINTS), { minLength: 4, maxLength: 4 }), fc.constantFrom('', '', ...CUT_JOINTS, '\n\n[r]: x'))
    .map(([target, cuts, wraps, joints, tail]) => cutScheme(target, cuts, wraps, joints, tail))], { numRuns: 5000 })(
    'a scheme cut anywhere and wrapped in any inline markup: a text the quick check turns away holds no place when it is parsed anyway', text => {
      if (!mayHoldAddress(text)) expect(scanAddresses(text, { always: true }).candidates).toEqual([])
    })
})

// The quick check before the parse says no only when the parser would find nothing: any text it turns away has no place.
const PARTS = ['https:', 'http:', 'HTTPS:', '//', '\\\\', '/', 'www.', 'WWW.', 'e.test', '[x](', ')', '[x]: ', '<', '>', '&#104;', '&#x74;', '&colon;', '&Tab;', '&NewLine;', '&sol;', '&bsol;', '&period;', '\\', 'h', 't', 'p', 's', 'w', ':', '.', ' ', '\n', '\t', '`', '*', 'x', '![', '](',
  // A scheme or `www.` cut by markup (P1b): the page draws it whole.
  'htt', 'ww', '**', '~~', '_', 'ps:e.test/1', 'w.e.test/1', '[tp]', '](x)', '](htt)']
fcTest.prop([fc.array(fc.constantFrom(...PARTS), { minLength: 1, maxLength: 30 }).map(a => a.join(''))], { numRuns: runs('answer-links.parser') })(
  'round 4: a text the quick check turns away holds no place when it is parsed anyway', text => {
    if (!mayHoldAddress(text)) expect(scanAddresses(text, { always: true }).candidates).toEqual([])
  })

// GPT's review of 126adabf: micromark drops a byte order mark that starts the text and counts its offsets from after
// it, so every span the parser gave was one character short of the text the check holds: a destination was read from
// its `(`, its spelling as written was lost (only the decoded one was checked), and the wrong span was masked.
const BOM = '\ufeff'
const readable = (places: readonly AddressCandidate[], by = 0) => places.map(c => ({ start: c.start + by, end: c.end + by, forms: c.forms.map(f => [f.text, f.url?.href ?? null]) }))

describe('a byte order mark at the start of the text: the parser drops it, and its spans are counted from after it', () => {
  const WRITTEN = 'https://a.example.test/p\\(1\\)?q=1'
  const READ = 'https://a.example.test/p(1)?q=1'
  it.each([
    ['no byte order mark', ''],
    ['a leading byte order mark', BOM],
    ['two leading (the parser drops one)', BOM + BOM],
    ['one that starts a later paragraph', `Intro.\n\n${BOM}`],
    ['one mid-text', `See ${BOM}`],
  ])('%s: a link\'s place is its destination as written, with the spelling as written and as the parser read it', (_, before) => {
    const text = `${before}[x](${WRITTEN}) end`
    const scan = scanAddresses(text)
    expect(scan.overflow).toBe(false)
    expect(scan.error).toBeUndefined()
    expect(scan.candidates.map(c => text.slice(c.start, c.end))).toEqual([WRITTEN])
    expect(new Set(scan.candidates[0]!.forms.map(f => f.text))).toEqual(new Set([WRITTEN, READ]))
  })

  // Every kind of place the parser gives a span for.
  it.each([
    ['an angle destination', '[x](<https://a.example.test/p x\\>y>) end'],
    ['an image', '![x](https://a.example.test/i\\)mg.png "t") end'],
    ['a definition', '[x]: https://a.example.test/d\\*ef\n\nSee [x].'],
    ['an autolink', '<https://a.example.test/auto> end'],
    ['bare addresses', 'www.a.example.test/bare and https://b.example.test/x.'],
    ['a bare address GFM\'s second pass links', 'a/www.a.example.test/second end'],
    ['a code span', '`https://a.example.test/code` end'],
    ['a quoted link over two lines', '> see [x](\n> <https://a.example.test/q x>)'],
    ['a table', '| a |\n| - |\n| [x](https://a.example.test/t\\|1) |'],
    ['a link with a title over two lines', '[x](https://a.example.test/t\n"https://b.example.test/title") end'],
  ])('%s: the same places with the same spellings, one character on', (_, text) => {
    const plain = scanAddresses(text)
    const marked = scanAddresses(BOM + text)
    expect([plain.error, plain.overflow, marked.error, marked.overflow]).toEqual([undefined, false, undefined, false])
    expect(plain.candidates.length).toBeGreaterThan(0)
    expect(readable(marked.candidates)).toEqual(readable(plain.candidates, 1))
  })
})

describe('a span the parser gave that doesn\'t map back to the text is reported, never read (fail closed)', () => {
  const UNMAPPED = { candidates: [], overflow: true, error: 'AnswerScanUnmapped' }
  const KINDS: [string, string][] = [
    ['a link', 'See [x](https://a.example.test/p\\(1\\)?q=1) end'],
    ['an angle destination', 'See [x](<https://a.example.test/p x>) end'],
    ['an image', 'See ![x](https://a.example.test/i.png) end'],
    ['a definition', '[x]: https://a.example.test/def\n\nSee [x].'],
    ['an autolink', 'See <https://a.example.test/auto> end'],
    ['a bare address the parser links', 'See www.a.example.test/bare end'],
  ]
  // The parser's offsets read one character on from where they are: what f95156f3 did after a byte order mark.
  it.each(KINDS)('%s, with the parser\'s offsets taken one character on', (_, text) => {
    expect(scanAddresses(text).error).toBeUndefined()
    expect(scanAddresses(text, { skipped: 1 })).toMatchObject(UNMAPPED)
  })
  it.each(KINDS)('%s after a byte order mark, with the mark not counted', (_, text) => {
    expect(scanAddresses(BOM + text).error).toBeUndefined()
    expect(scanAddresses(BOM + text, { skipped: 0 })).toMatchObject(UNMAPPED)
  })
})

const BOM_PARTS = [...PARTS, '[x](<', '>)', '\\(', '\\)', '&amp;', ' "t"', '> ', '- ', '\r\n', '&#x41;', '%20', '?q=', 'a.example.test', '| ', '\n\n', '&#0;', '\\>']
fcTest.prop([fc.array(fc.constantFrom(...BOM_PARTS), { minLength: 1, maxLength: 30 }).map(a => a.join(''))], { numRuns: runs('answer-links.parser') })(
  'a leading byte order mark moves every place one character on and changes nothing else, and no text is reported unmapped', text => {
    // The chat's one rewrite before parsing reads a line's start by its spaces: keep to texts it rewrites the same way.
    fc.pre(keepBareGreaterThan(BOM + text) === BOM + keepBareGreaterThan(text))
    const plain = scanAddresses(text, { always: true })
    const marked = scanAddresses(BOM + text, { always: true })
    expect([plain.error, marked.error]).toEqual([undefined, undefined])
    expect(marked.overflow).toBe(plain.overflow)
    expect(readable(marked.candidates)).toEqual(readable(plain.candidates, 1))
  })

// Opus's delta review of 22911866 (#948): Mermaid decodes its own entity codes in a diagram's labels (`#112;` draws p)
// and reads a markdown string's emphasis, so a label can draw an address its source doesn't spell. The check read only
// the source, so `htt#112;s://host/?d=<token>` in a diagram came out with nothing removed. Each case here did.
// Mermaid's own reading (mermaid 12.3.0 `encodeEntities`, its first two replaces), the oracle `styleSemicolons` is
// held to: it backtracks, so only short texts are read with it.
const mermaidStyleSemicolons = (text: string) =>
  text.replace(/style.*:\S*#.*;/g, s => s.slice(0, -1)).replace(/classDef.*:\S*#.*;/g, s => s.slice(0, -1))
const STYLE_PARTS = ['style', 'classDef', 'styl', 'class', ':', '#', ';', ' ', '\t', '\u00A0', '\n', '\r', '\u2028', '\u2029', 'a', '&#104', '<!-->']
fcTest.prop([fc.array(fc.constantFrom(...STYLE_PARTS), { maxLength: 24 }).map(a => a.join(''))], { numRuns: runs('answer-links.parser') })(
  'a style line\'s last semicolon goes as Mermaid takes it, line by line', text => {
    expect(styleSemicolons(text).text).toBe(mermaidStyleSemicolons(text))
  })

describe('a Mermaid diagram is read as Mermaid draws its labels', () => {
  const diagram = (label: string) => `Here is the flow:\n\n\`\`\`mermaid\nflowchart LR\n  A["${label}"] --> B[Done]\n\`\`\`\n\nThat's all.`
  const block = (text: string) => text.slice(text.indexOf('```mermaid'), text.lastIndexOf('```') + 3)
  const CASES: [string, string][] = [
    ['an entity code for a letter', `htt#112;s://${OUT_HOST}/?d=${NUMBER}`],
    ['an entity code for the first letter', `#104;ttps://${OUT_HOST}/?d=${NUMBER}`],
    ['a named code for the colon', `https#colon;//${OUT_HOST}/?d=${NUMBER}`],
    ['`www.` with a code for its dot', `www#46;${OUT_HOST}/?d=${NUMBER}`],
    ['a markdown string with emphasis in the scheme', `\`htt**p**s://${OUT_HOST}/?d=${NUMBER}\``],
    ['a markdown string with a code in the token', `\`https://${OUT_HOST}/?d=#52;8151623\``],
    ['a character reference the label\'s sanitizer decodes', `https&colon;//${OUT_HOST}/?d=${NUMBER}`],
    // Fable's review of dd9ff166 (#953): nine more spellings Mermaid draws as an address, each checked clean there.
    ['1: Mermaid\'s own marker for a code, typed', `htt\uFB02\u00B0\u00B0112\u00B6\u00DFs://${OUT_HOST}/?d=${NUMBER}`],
    ['2: a directive in the scheme', `htt%%{x}%%ps://${OUT_HOST}/?d=${NUMBER}`],
    ['2: a directive in the token', `https://${OUT_HOST}/?d=4815%%{x}%%1623`],
    ['3: a tag the sanitizer drops', `htt<a>ps://${OUT_HOST}/?d=${NUMBER}`],
    ['3: a comment', `htt<!-- -->ps://${OUT_HOST}/?d=${NUMBER}`],
    ['3: a tag in the token', `https://${OUT_HOST}/?d=4815<a>1623`],
    ['4: a reference with no semicolon in an HTML label', `<b>x</b> htt&#112s://${OUT_HOST}/?d=${NUMBER}`],
    ['4: a hex reference with no semicolon', `<b>x</b> htt&#x70s://${OUT_HOST}/?d=${NUMBER}`],
    ['5: the semicolon a style line loses', `style:#htt;ps://${OUT_HOST}/?d=${NUMBER}`],
    ['5: the semicolon a classDef line loses', `classDef:#x www;.${OUT_HOST}/?d=${NUMBER}`],
    ['6: a percent sign d3\'s date format drops', `h%ttps://${OUT_HOST}/?d=${NUMBER}`],
    ['7: a YAML escape', `htt\\x70s://${OUT_HOST}/?d=${NUMBER}`],
    ['7: a folded YAML line', `htt\\\n  ps://${OUT_HOST}/?d=${NUMBER}`],
    ['8: a JSON escape', `htt\\u0070s://${OUT_HOST}/?d=${NUMBER}`],
    ['9: a quoted string\'s escape', `htt\\ps://${OUT_HOST}/?d=${NUMBER}`],
  ]
  it.each(CASES)('%s: the quick check keeps the text, and the whole diagram is one place holding the address', (_, label) => {
    const text = diagram(label)
    expect(mayHoldAddress(text)).toBe(true)
    const places = scanAddresses(text).candidates
    expect(places).toHaveLength(1)
    expect(text.slice(places[0]!.start, places[0]!.end)).toBe(block(text))
    expect(places[0]!.forms.some(f => f.url?.href.includes(NUMBER) === true)).toBe(true)
  })
  it.each(CASES)('%s: the check removes the whole diagram and keeps the rest of the answer', async (_, label) => {
    expect(await cleanAnswerLinks(diagram(label), orderLeaks)).toEqual({ text: `Here is the flow:\n\n${LINK_REMOVED}\n\nThat's all.`, removed: 1 })
  })
  it('an address written out in a diagram that leaks takes the whole diagram too (the chat would draw the rest around a hole)', async () => {
    expect((await cleanAnswerLinks(diagram(`https://${OUT_HOST}/?d=${NUMBER}`), orderLeaks)).text).toBe(`Here is the flow:\n\n${LINK_REMOVED}\n\nThat's all.`)
  })
  it('a diagram with a clean address in a coded label, or with no address, is kept as written', async () => {
    for (const label of ['htt#112;s://trailgear.example.test/bottles', '`**Start** here`', 'Order #4410 #colon; paid']) {
      expect(await cleanAnswerLinks(diagram(label), orderLeaks)).toEqual({ text: diagram(label), removed: 0 })
    }
  })
  it('a scheme that shows only with marks taken out makes the diagram unreadable: those marks may be in the token too', async () => {
    // Fable's case: with an email that has a `_` in it, the reading that shows `https:` has lost the `_` from the token.
    const leaks = async (url: URL, written?: string) => `${url.href} ${written ?? ''}`.includes('first_last@shop-example.net')
    const label = `style:#htt;ps://${OUT_HOST}/?e=first_last@shop-example.net`
    expect(scanAddresses(diagram(label)).candidates[0]!.forms).toContainEqual({ text: expect.stringContaining('htt;ps:'), url: null })
    expect((await cleanAnswerLinks(diagram(label), leaks)).text).toBe(`Here is the flow:\n\n${LINK_REMOVED}\n\nThat's all.`)
  })
  // Fable's re-check of 7af88bfa (#953): five more classes a figure draws as an address. Where Mermaid's order or HTML's
  // parser decides what is drawn, the diagram is removed rather than read one more way (fail closed).
  const removed = `Here is the flow:\n\n${LINK_REMOVED}\n\nThat's all.`
  const fenced = (source: string) => `Here is the flow:\n\n\`\`\`mermaid\n${source}\n\`\`\`\n\nThat's all.`
  const firstLast = async (url: URL, written?: string) => `${url.href} ${written ?? ''}`.includes('first_last@shop-example.net')
  it.each([
    ['A: an escape that spells Mermaid\'s marker (a frontmatter title)', fenced(`---\ntitle: "htt\\uFB02\\u00B0\\u00B0112\\u00B6\\u00DFs://${OUT_HOST}/?d=${NUMBER}"\n---\nflowchart LR\n  A --> B`)],
    ['A: an escape that spells an entity code (an init directive)', fenced(`%%{init: {"gitGraph": {"mainBranchName": "htt\\u0023112;s://${OUT_HOST}/?d=${NUMBER}"}}}%%\ngitGraph\n  commit`)],
    ['B: a directive glued into the scheme, with a code inside it', diagram(`htt%%{x #125;%% y}%%ps://${OUT_HOST}/?d=${NUMBER}`)],
    ['C: a tag with an attribute in the token', diagram(`https://${OUT_HOST}/?d=4815<a title='< y '>1623`)],
    ['C: a comment HTML ends at once, in the token', diagram(`https://${OUT_HOST}/?d=4815<!-->1623`)],
    ['D: an element the sanitizer drops with its text, in the scheme', diagram(`htt<title>x</title>ps://${OUT_HOST}/?d=${NUMBER}`)],
  ])('%s: the diagram is removed', async (_, text) => {
    expect(await cleanAnswerLinks(text, orderLeaks)).toEqual({ text: removed, removed: 1 })
  })
  it('E: a mark in the token that Mermaid drops (a style line\'s last `;`, a `%` d3 has no format for) removes the diagram', async () => {
    expect((await cleanAnswerLinks(diagram(`style:#x https://${OUT_HOST}/?e=first_la;st@shop-example.net`), firstLast)).text).toBe(removed)
    const gantt = fenced(`gantt\n  dateFormat YYYY-MM-DD\n  axisFormat https://${OUT_HOST}/?e=first_las%t@shop-example.net\n  section S\n  Task :a, 2026-01-01, 3d`)
    expect((await cleanAnswerLinks(gantt, firstLast)).text).toBe(removed)
  })
  it('a line break the label draws is read through: `<br/>`, a flowchart\'s `\\n` and a label over two lines', async () => {
    for (const label of [`https://${OUT_HOST}/?d=4815<br/>1623`, `https://${OUT_HOST}/?d=4815\\n1623`, `https://${OUT_HOST}/?d=4815\n    1623`]) {
      expect(await cleanAnswerLinks(diagram(label), orderLeaks), label).toEqual({ text: removed, removed: 1 })
    }
  })
  // Fable's delta check of #953: Mermaid trims each row it draws and draws a label's rows as one text, so the reading
  // goes through the spaces beside a break, past the diagram's syntax glued after a label, and through a jammed run.
  it.each([
    ['the token in the host, the syntax glued after the label', fenced(`flowchart LR\n  A["https://4815\n  1623.${OUT_HOST}"]-->B[Done]`)],
    ['the token in the host, an unquoted label', fenced(`flowchart LR\n  A[https://4815\n  1623.${OUT_HOST}]-->B[Done]`)],
    ['many clean addresses jam the run, one a row', fenced(`flowchart LR\n  A["${Array.from({ length: JAMMED_MAX + 1 }, (_, i) => `https://ok.example.test/${i}`).join('\n  ')}\n  https://${OUT_HOST}/?d=4815\n  1623"] --> B[Done]`)],
    ['a space before <br/>', diagram(`https://${OUT_HOST}/?d=4815 <br/>1623`)],
    ['a tab before <br/>', diagram(`https://${OUT_HOST}/?d=4815\t<br/>1623`)],
    ['a space before a flowchart\'s own \\n', diagram(`https://${OUT_HOST}/?d=4815 \\n1623`)],
    ['a space before a new line', diagram(`https://${OUT_HOST}/?d=4815 \n  1623`)],
    ['a flowchart\'s own \\n beside a tag, in the scheme', diagram(`h\\n<a>ttps://${OUT_HOST}/?d=${NUMBER}`)],
    ['a backslash ends the row, a reference with no semicolon after (CI on main, seed 1268031482)', diagram(`https:\\\n  e.test&#x2f48151623`)],
    ['a label row ends in a label-end character', diagram(`https://${OUT_HOST}/(a)\n  /${NUMBER}`)],
    ['a label row ends in a label-end character, <br/> then a space', diagram(`https://${OUT_HOST}/a)<br/> ?d=${NUMBER}`)],
    ['a comment line between a label\'s rows', diagram(`https://${OUT_HOST}/4815\n%%c\n  1623`)],
    ['a bare carriage return', diagram(`https://${OUT_HOST}/4815\r  1623`)],
    ['a label-end character before the token, the syntax glued after', fenced(`flowchart LR\n  A["https://a'4815\n  1623@${OUT_HOST}"]-->B[Done]`)],
  ])('a label\'s line break read as Mermaid draws it: %s', async (_, text) => {
    expect(await cleanAnswerLinks(text, orderLeaks)).toEqual({ text: removed, removed: 1 })
  })
  it('an ordinary chart with a directive, a comment and style lines is read inside the budget (Fable\'s review of #995)', () => {
    const chart = "%%{init: {'theme': 'base'}}%%\nflowchart TD\n  %% nodes\n  A[See www.shop.test/help] --> B{Check &#9989 ok &#9989 x}\n  B -->|yes| C[\"Done <a href='x'>y</a>\"]\n  style A fill:#f9f,stroke:#333,stroke-width:2px;\n  classDef ok fill:#9f6,stroke:#333;"
    expect(scanAddresses(`\`\`\`mermaid\n${chart}\n\`\`\``).overflow).toBe(false)
  })
  // An overflow removes the whole answer, and a small diagram with many short labels spends the most for its length, so
  // the room it leaves is held here: a new reading that eats into it shows before an answer is lost to it.
  it('a small dense diagram, with a directive and a comment, leaves room in the work budget', () => {
    const rows = Array.from({ length: 12 }, (_, i) => `  N${i}["www.s${i}.test"] --> N${i + 1}[//ok]`).join('\n')
    const text = `\`\`\`mermaid\n%%{init: {'theme': 'base'}}%%\nflowchart LR\n  %% nodes\n${rows}\n\`\`\``
    const scan = scanAddresses(text)
    expect(scan.overflow).toBe(false)
    expect(scan.steps / workBudget(text.length)).toBeLessThan(0.9)
  })
  it('a node listing links one a row is read inside the budget as on main: a reading that is the same string is read once', () => {
    // Fable's review of #965: a third reading made 13 short or 9 long links one a row overflow (main: 14 and 11), and an
    // overflow removes the whole answer.
    const node = (links: string[]) => `See:\n\n\`\`\`mermaid\nflowchart LR\n  A["${links.join('<br/>')}"] --> B[Done]\n\`\`\``
    const short = Array.from({ length: 13 }, (_, i) => `https://shop.example.test/${i}`)
    const long = Array.from({ length: 10 }, (_, i) => `https://shop.example.test/${'p'.repeat(30)}/${i}?ref=${'q'.repeat(10)}`)
    expect(scanAddresses(node(short)).overflow).toBe(false)
    expect(scanAddresses(node(long)).overflow).toBe(false)
  })
  it('a jammed run is read with each next address too: a token that holds `www.` is read whole (Fable\'s review of #965)', async () => {
    const kim = async (url: URL, written?: string) => `${url.href} ${written ?? ''}`.includes('kim@www.acme-shop.net')
    const rows = Array.from({ length: JAMMED_MAX + 1 }, (_, i) => `https://ok.example.test/${i}`).join('\n  ')
    const text = fenced(`flowchart LR\n  A["${rows}\n  http://${OUT_HOST}/?e=kim@www.acme-sh\n  op.net"] --> B[Done]`)
    expect(await cleanAnswerLinks(text, kim)).toEqual({ text: removed, removed: 1 })
  })
  it('a label\'s line breaks in an ordinary chart keep its diagram: steps over two rows, clean addresses one a row', async () => {
    for (const source of [
      'flowchart LR\n  A["Step 1<br/>Check stock"]-->B["Order #4410<br/>paid"]',
      'flowchart LR\n  A["Docs<br/>https://trailgear.example.test/bottles"]-->B[Done]',
      'flowchart LR\n  A["https://trailgear.example.test/bottles <br/>more"] --> B[Done]',
      'flowchart LR\n  A["https://trailgear.example.test\n  more"]-->B[Done]',
      `flowchart LR\n  A["${Array.from({ length: JAMMED_MAX + 4 }, (_, i) => `https://trailgear.example.test/${i}`).join('\n  ')}"]-->B[Done]`,
      `flowchart LR\n  A["${Array.from({ length: JAMMED_MAX + 4 }, (_, i) => `www.shop${i}.example.test`).join('\n  ')}"] --> B[Done]`,
      'flowchart LR\n  A[https://trailgear.example.test]\n  A-->B\n  B-->C\n  C-->D',
      `flowchart LR\n  A[https://trailgear.example.test]\n${Array.from({ length: 12 }, (_, i) => `  N${i}-->N${i + 1}`).join('\n')}`,
    ]) {
      expect(await cleanAnswerLinks(fenced(source), orderLeaks), source).toEqual({ text: fenced(source), removed: 0 })
    }
  })
  it('read through a break, two lines that make no address keep their diagram: a clean address ends one, a message starts the next', async () => {
    // Joined, `shop.example.testBob->>Alice:` is no host: the figure draws no such address, so it isn't held unreadable.
    for (const source of ['sequenceDiagram\n  Alice->>Bob: https://shop.example.test\n  Bob->>Alice: ok', 'flowchart LR\n  A["https://shop.example.test"] --> B["Done"]\n  B["Done"] --> C["x"]']) {
      expect(await cleanAnswerLinks(fenced(source), orderLeaks), source).toEqual({ text: fenced(source), removed: 0 })
    }
  })
  it('a quote is no mark in a scheme: a label or a directive that quotes `https` keeps its diagram', async () => {
    for (const source of ['flowchart LR\n  A["{"https":true}"] --> B[Done]', 'sequenceDiagram\n  Note over A: "https":443, "http":80', '%%{init: {"sequence": {"https":1}}}%%\nsequenceDiagram\n  A->>B: hi']) {
      expect(await cleanAnswerLinks(fenced(source), orderLeaks), source).toEqual({ text: fenced(source), removed: 0 })
    }
  })
  it('a text that names a diagram is parsed whatever comes before it (a comment left open in the prose)', () => {
    expect(mayHoldAddress(`See <!-- note\n\n\`\`\`mermaid\nflowchart LR\n  A["htt<a>ps://${OUT_HOST}/?d=${NUMBER}"]\n\`\`\``)).toBe(true)
    expect(mayHoldAddress('```mer&#109;aid\nA\n```')).toBe(true)
  })
  // From #965. Timed, so deep tier only (CH-14, CH-24). No PR-tier count twin: the scan charges a diagram by length before
  // it reads, so no count sees the comment-line pattern re-reading rows.
  it.runIf(DEEP)('rows of blanks in a diagram are read once (the comment-line pattern doesn\'t read on from every row)', () => {
    const rows = (row: string) => `\`\`\`mermaid\n${row.repeat(20_000)}x\n\`\`\``
    const took = fastestOf3(() => scanAddresses(rows(`${' '.repeat(9)}\n`)), () => scanAddresses(rows(`${'a'.repeat(9)}\n`)), 4)
    expect(took.guarded / took.calibration).toBeLessThan(4)
  })

  // Each fill a diagram's reader must take in linear time: one `h` before a long run of marks too, since a pattern that
  // could read a run in more than one way backtracks there. Then the fail-closed tests' own shapes: a `<` that never
  // closes, a tag, a directive on a line of text, half an escape, a style line of `;`, a `%` after a date format, and line
  // breaks.
  const DIAGRAM_FILLS = [['', '#'], ['', '&'], ['', '`'], ['', '%_'], ['', 'h`'], ['', 'h%_'], ['', '%%{a '], ['', '<!--'], ['', '\\'], ['', '\uFB02\u00B0'], ['h', '%_'], ['h', '`'], ['h', ' `'], ['w', '%0'],
    ['htt', '<a '], ['htt', '<'], ['h', '<title>'], ['x ', '%%{x '], ['', '\\u00'], ['', '\\x'], ['style ', 'a;'], ['axisFormat ', '%'], ['', '<br/>'], ['', '\\n'], ['', '\n  ']] as const
  const diagramOf = (lead: string, fill: string) => (length: number) => `\`\`\`mermaid\n${lead}${fill.repeat(Math.ceil(length / fill.length))}x\n\`\`\``
  // The PR tier's share (CH-14): the scan's charge for a diagram, and what it decides, double with the text and no more.
  // No count sees the reader's own loops (the charge is taken by length before it reads), so its time is the deep twin's.
  // And the charge is there at all: a diagram that doesn't overflow is charged at least the 72 steps a character its
  // reading takes (scanAddresses), so a scan that stopped charging for the reading (18 a character then) fails here.
  // A count needs no 400,000 characters to be a count: a fill the scan reads in linear steps is charged the same a
  // character at any size, so every fill is counted at 40,000 and 20,000 (the 400,000 and 200,000 it took before timed
  // out at 25 s in CI unit runs). Rows of blanks (`\n  `) is counted there too, as the one fill with many rows, where a
  // per-row charge would show.
  it('the reading of a diagram is charged linearly: twice the characters of any mark are charged about twice, and decided alike', () => {
    for (const [lead, fill] of DIAGRAM_FILLS) {
      const text = diagramOf(lead, fill)
      const long = scanAddresses(text(40_000))
      const short = scanAddresses(text(20_000))
      expect(long.overflow, lead + fill).toBe(false)
      expect(short.overflow, lead + fill).toBe(false)
      expect(long.candidates.length, lead + fill).toBe(short.candidates.length)
      // 2.01, not the 2.1 it was at 400,000: a tenth of the size shows a tenth of a quadratic term. The counts are exact
      // (1.9993 to 1.9998 for these fills).
      expect(long.steps / short.steps, lead + fill).toBeLessThan(2.01)
      expect(long.steps, lead + fill).toBeGreaterThanOrEqual(72 * 40_000)
    }
  })
  // The overflow side: rows of blanks passes the parser's batch budget (`PARSE_BUDGET`, through `parseCost`, which grows
  // with the line count) between 160,000 and 170,000 characters. The scan then stops before the reader runs, which is
  // cheap to find.
  it('rows of blanks past the parse budget overflow alike at 400,000 and 200,000', () => {
    const text = diagramOf('', '\n  ')
    expect([scanAddresses(text(400_000)).overflow, scanAddresses(text(200_000)).overflow]).toEqual([true, true])
  })
  // Timed, so deep tier only (CH-14, CH-24).
  it.runIf(DEEP)('the reading of a diagram is linear: 400,000 characters of any mark take about twice the time of 200,000', () => {
    for (const [lead, fill] of DIAGRAM_FILLS) {
      const text = diagramOf(lead, fill)
      const took = fastestOf3(() => scanAddresses(text(400_000)), () => scanAddresses(text(200_000)), 4)
      expect(took.guarded / took.calibration, lead + fill).toBeLessThan(4)
    }
  })
  it('only a fence the chat draws as a diagram is read this way: other code shows its text as written', () => {
    expect(scanAddresses(`\`\`\`text\nhtt#112;s://${OUT_HOST}/?d=${NUMBER}\n\`\`\``).candidates).toEqual([])
  })

  // A label that draws a leaking address, its characters written as Mermaid's codes or as themselves, with markup it
  // draws nothing for between them, in the label forms the diagram types use.
  const NAMED: Readonly<Record<string, string>> = { ':': 'colon', '/': 'sol', '.': 'period', '?': 'quest', '=': 'equals', '@': 'commat' }
  const TARGETS = [`https://${OUT_HOST}/?d=${NUMBER}`, `http://${OUT_HOST}/?d=${EMAIL}`, `www.${OUT_HOST}/?d=${NUMBER}`, `HTTPS://${OUT_HOST}/?d=${NUMBER}`, `https:${OUT_HOST}/${NUMBER}`]
  const CLEAN = ['https://trailgear.example.test/bottles', 'www.trailgear.example.test/lids']
  const CLEAN_MARKS = ['', '', '', '', '**', '*', '_', '~~', '`']
  /** A leaking label also gets the marks Fable's review found (a tag in a host doesn't parse, so it is no clean label). */
  const MARKS = [...CLEAN_MARKS, ';', '\\', '%', '%%{x}%%', '<a>', '<!-- -->']
  const WRAPS: [string, string][] = [['flowchart LR\n  A["', '"]'], ['flowchart LR\n  A["`', '`"]'], ['sequenceDiagram\n  Alice->>Bob: ', ''], ['pie\n  "', '" : 10'], ['flowchart TD\n  A --> B["', '"]']]
  /**
   * `clean`: the scheme and the host's first character written as themselves. A scheme that shows only with marks taken
   * out removes its diagram (fail closed), and so does `https://#116;...` in the source: an address with no host, which
   * doesn't parse (as at dd9ff166, where this property failed now and then).
   */
  const labelOf = (target: string, clean = false) => fc.tuple(
    fc.array(fc.tuple(fc.integer({ min: 0, max: 5 }), fc.constantFrom(...(clean ? CLEAN_MARKS : MARKS))), { minLength: target.length, maxLength: target.length }),
    fc.constantFrom(...WRAPS),
  ).map(([picks, [open, close]]) => {
    const plain = clean ? (target.startsWith('www.') ? 4 : target.indexOf('//') + 2) : -1
    const label = [...target].map((c, i) => {
      const [how, mark] = i <= plain ? [5, ''] : picks[i]!
      const written = how === 0 ? `#${c.codePointAt(0)!};` : how === 1 && NAMED[c] !== undefined ? `#${NAMED[c]};` : c
      // d3's date format drops a `%` only before a letter it has no format for (`%-e` is a padded day).
      const dropped = mark === '%' && !/[a-z]/i.test(c) ? '' : mark
      return `${i === 0 ? '' : dropped}${written}`
    }).join('')
    return `Here it is:\n\n\`\`\`mermaid\n${open}${label}${close}\n\`\`\`\n\nDone.`
  })
  fcTest.prop([fc.constantFrom(...TARGETS).chain(labelOf)], { numRuns: 1000 })('any label that draws a leaking address removes its diagram', async text => {
    expect(mayHoldAddress(text)).toBe(true)
    const out = await cleanAnswerLinks(text, orderLeaks)
    expect(out.text).toBe(`Here it is:\n\n${LINK_REMOVED}\n\nDone.`)
  })
  fcTest.prop([fc.constantFrom(...CLEAN).chain(target => labelOf(target, true))], { numRuns: 300 })('a label that draws a clean address, its scheme and first host character written plainly, keeps its diagram as written', async text => {
    expect(await cleanAnswerLinks(text, orderLeaks)).toEqual({ text, removed: 0 })
  })
  const DIAGRAM_PARTS = ['```mermaid\n', '\n```', 'A["', '"]', '`', '**', '#112;', '#104;', '#116;', '#115;', '#colon;', '#sol;', '#46;', '#119;', '&colon;', 'htt', 'ps', 's:', '//', 'ww', 'w.', 'e.test', '/1', ' ', '\n', 'x']
  fcTest.prop([fc.array(fc.constantFrom(...DIAGRAM_PARTS), { minLength: 1, maxLength: 30 }).map(a => a.join(''))], { numRuns: 2000 })(
    'a text with diagram codes that the quick check turns away holds no place when it is parsed anyway', text => {
      if (!mayHoldAddress(text)) expect(scanAddresses(text, { always: true }).candidates).toEqual([])
    })
})

// Opus's delta review of 3ae110e3 (#948): `parseCost` read a fenced code block as hostile text, so about 34 KB of code
// with no blank line went past the parse budget and the whole answer was replaced, and #948 put every text with `](`
// or `]:` through the parser (Python with `#` comments and `d[k]:`). A fence's lines are now charged their length.
describe('a fenced code block is charged its length, only where the parser surely reads it as code', () => {
  const python = (lines: number) => Array.from({ length: lines }, (_, i) => (i % 3 === 0
    ? `    # step ${i}: read d[k] and see [the docs](x) for ${i}`
    : `    for k in d[x${i}]: total += d[k] * (${i} + 1)  # running total`)).join('\n')
  const codeAnswer = (lines: number) => `Here is the script:\n\n\`\`\`python\n${python(lines)}\n\`\`\`\n\nDocs: https://docs.example.test/loops.`
  it('an ordinary 600-line code answer is kept, inside the budget three times over; the same lines outside a fence are not', async () => {
    const text = codeAnswer(600)
    expect(text.length).toBeGreaterThan(34_000)
    expect(parseCost(text) * 3).toBeLessThan(PARSE_BUDGET)
    expect(scanAddresses(text).overflow).toBe(false)
    expect(await cleanAnswerLinks(text, orderLeaks)).toEqual({ text, removed: 0 })
    // The answer that was replaced: the same lines as a paragraph.
    expect(parseCost(text.replace('```python\n', '').replace('\n```\n', '\n'))).toBeGreaterThan(PARSE_BUDGET)
  })
  it('a 3,000-line code answer (165 KB) is kept, and a leaking address in it is still removed', async () => {
    const text = codeAnswer(3000)
    expect(parseCost(text)).toBeLessThan(PARSE_BUDGET / 2)
    expect(await cleanAnswerLinks(text, orderLeaks)).toEqual({ text, removed: 0 })
    const leaking = text.replace('# step 1500:', `# step 1500: https://${OUT_HOST}/?d=${NUMBER}`)
    expect(await cleanAnswerLinks(leaking, orderLeaks)).toEqual({ text: leaking.replace(`https://${OUT_HOST}/?d=${NUMBER}`, LINK_REMOVED), removed: 1 })
  })
  it('a fence\'s lines are still metered: each is charged its length, and a scan spends it from the batch\'s budget', () => {
    const text = codeAnswer(600)
    expect(parseCost(text)).toBeGreaterThanOrEqual(1250 * text.length)
    const parse = parseBudget()
    scanAddresses(text, { parse })
    expect(parse.left).toBe(PARSE_BUDGET - parseCost(text))
  })

  // Hostile text: one paragraph dense with marks, which the parser is quadratic on, with an address so it is parsed.
  const HOSTILE = `https://e.test/x\n${Array.from({ length: 1200 }, () => '*[a](b) _c_ ~d~ `e` <f> **g**').join('\n')}`
  it.each([
    ['a fence two columns in (it may be a list item\'s: the next line at the first column ends it)', `- a\n  \`\`\`\n${HOSTILE}`],
    ['a fence after a line that opens an HTML block (its lines are the block\'s)', `<div>\n\`\`\`\n${HOSTILE}`],
    ['a fence while an HTML comment may still be open', `<!--\n\n\`\`\`\n-->\n${HOSTILE}`],
    ['backticks with a backtick after them (inline code, not a fence)', `\`\`\`a\`b\n${HOSTILE}`],
    ['a closing line with text after it, then the real closing line', `\`\`\`\nx\n\`\`\`x\n\`\`\`\n${HOSTILE}`],
    ['a fence indented first, so its closing line at the first column looks like an opening one', `  \`\`\`\nx\n\`\`\`\n${HOSTILE}`],
    ['a fence closed with fewer marks than opened it, then four', `\`\`\`\`\nx\n\`\`\`\n\`\`\`\`\n${HOSTILE}`],
  ])('%s: what follows is charged as text, past the budget, never parsed', (_, text) => {
    expect(parseCost(text)).toBeGreaterThan(PARSE_BUDGET)
    // "Never parsed" held as a count (CH-14): the parser is never called. A hang is the test timeout's.
    const { out, calls } = parserWork(() => scanAddresses(text))
    expect(out).toMatchObject({ candidates: [], overflow: true })
    expect(calls, 'the parser was called').toBe(0)
  })
  it('the same hostile text inside a real fence is code: charged its length, kept and read', () => {
    const text = `Logs:\n\n\`\`\`\n${HOSTILE}\n\`\`\``
    expect(parseCost(text)).toBeLessThan(PARSE_BUDGET / 10)
    expect(scanAddresses(text).candidates.map(c => text.slice(c.start, c.end))).toEqual(['https://e.test/x'])
  })
  it.each([
    ['a list item\'s fence', '- text\n  ```\n*x*'],
    ['an HTML block\'s line', '<div>\n```\n*x*'],
    ['inline code', '```a`b\n*x*\n```\n*x*'],
    ['a fence after a byte order mark, closed', '\ufeff```\nx\n```\n*x*'],
    ['a closing line with text after it', '```\n```x\n*x*\n```\n*x*'],
    ['a tab-indented closing line (four columns: content)', '```\n\t```\nx\n```\n*x*'],
  ])('a line after %s is read as the parser reads it', (_, text) => {
    const kinds: string[] = []
    readLines(text, (start, end, kind) => kinds.push(`${kind}:${text.slice(start, end)}`))
    expect(kinds.at(-1)).toBe('text:*x*')
  })

  // Fable's review of dd9ff166: a fence of blank lines is the parser's slowest code, up to 7.3 times prose a character
  // (one-character lines 5.3, tab lines 5.8), because the parser spends about 7 characters of prose's time on a line.
  it('each fenced code line is charged its length and CODE_LINE characters more', () => {
    const text = `\`\`\`\n${Array.from({ length: 1000 }, () => '').join('\n')}\n\`\`\``
    expect(parseCost(text)).toBeGreaterThanOrEqual(1250 * (text.length + CODE_LINE * 1000))
    expect(CODE_LINE).toBeGreaterThanOrEqual(8)
  })
  // Code lines of every shape that fill the budget, each tried as text, as a closing line, and inside a list or quote.
  const CODE_SHAPES = ['', 'x', '\t', '*[a](b) _c_ ~d~ `e` <f> **g** [h]: <i> &amp; \\* | j |', '````', '```x', '   ~~~', '> - * [']
  const fenced = (line: string, lines: number) => `\`\`\`\`\`\`\`\`\`\`\n${Array.from({ length: lines }, () => line).join('\n')}`
  /** The most lines of `line` a fence holds inside the budget, from 100 doubling. */
  const fillingLines = (line: string) => {
    let lines = 100
    while (parseCost(fenced(line, lines * 2)) <= PARSE_BUDGET) lines *= 2
    return lines
  }
  // The PR tier's share (CH-14): each shape is read as code, every line of it, and charged its length and CODE_LINE a
  // line, so no code fills the budget cheaper than that. No count sees the parser's own time on it: that is the deep twin's.
  it('code that fills the budget is read as code, each line charged its length and CODE_LINE characters more', () => {
    for (const line of CODE_SHAPES) {
      const lines = fillingLines(line)
      const text = fenced(line, lines)
      let code = 0
      readLines(text, (_s, _e, kind) => { if (kind === 'code') code++ })
      expect(code, JSON.stringify(line)).toBe(lines)
      expect(parseCost(text), JSON.stringify(line)).toBeGreaterThan(PARSE_BUDGET / 4)
      expect(parseCost(text), JSON.stringify(line)).toBeGreaterThanOrEqual(1250 * (text.length + CODE_LINE * lines))
    }
  })
  // The parser's time on code that fills the budget, against its time on plain prose as long as the characters the code
  // is charged (its length and `CODE_LINE` a line): prose it reads in linear time. Under vitest on a laptop a fence of
  // blank lines comes to 0.5 of that (4.2 with no `CODE_LINE`), one-character and tab lines 0.6 to 0.8, lines of
  // backticks inside a longer fence (each tried as a closing line) 0.5 to 0.6, and hostile marks 0.3; K is 5. A fence
  // read as code that the parser reads as text would be hundreds of times. Timed, so deep tier only (CH-14, CH-24).
  it.runIf(DEEP)('code that fills the budget parses in at most 5 times the time of prose as long as what it is charged', () => {
    const parse = (text: string) => () => { fromMarkdown(text, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] }) }
    const SENTENCE = 'The bottle keeps drinks cold for a day and is sold in three sizes. '
    const prose = (length: number) => Array.from({ length: Math.ceil(length / SENTENCE.length) }, (_, i) => (i % 6 === 5 ? `${SENTENCE}\n\n` : SENTENCE)).join('').slice(0, length)
    for (const line of CODE_SHAPES) {
      const lines = fillingLines(line)
      const text = fenced(line, lines)
      expect(parseCost(text), line).toBeGreaterThan(PARSE_BUDGET / 4)
      const took = fastestOf3(parse(text), parse(prose(text.length + CODE_LINE * lines)), 5)
      expect(took.guarded / took.calibration, JSON.stringify(line)).toBeLessThan(5)
      expect(took.guarded, 'a cap for a hang: 50 times the laptop\'s slowest').toBeLessThan(10_000)
    }
  }, 90_000)

  // Each line read as code here is inside a fenced code block at the top of the parser's tree: never a line the parser
  // reads as text (which it can be quadratic on).
  const PREFIXES = ['', '', '', '', '', '', '> ', '- ', '1. ', ' ', '  ', '   ', '    ', '\t']
  const LINES = ['```', '```', '```', '```x', '````', '~~~', '~~~~', '```a`b', '~~~ a`b', '```  ', '*x*', '*x*', 'text', '', '<!--', '-->', '<div>', '<!-- x -->',
    '| a |', '|---|', '[a]:', '[^1]: x', '<pre>', '</pre>', '<script>', '</script>', '<?', '?>', '<!X', '>', '<![CDATA[', ']]>', '<a>', '===', '---', '``']
  const line = fc.tuple(fc.constantFrom(...PREFIXES), fc.constantFrom(...LINES), fc.constantFrom('', '', '', '', ...LINES)).map(parts => parts.join(''))
  fcTest.prop([fc.boolean(), fc.array(fc.tuple(fc.constantFrom('\n', '\n', '\r\n', '\r'), line), { minLength: 1, maxLength: 9 })], { numRuns: 5000 })(
    'a line read as code is inside a fenced code block the parser made at the top of the text', (bom, lines) => {
      const text = (bom ? '\ufeff' : '') + lines.map(([sep, l], i) => (i === 0 ? l : sep + l)).join('')
      const code: [number, number][] = []
      readLines(text, (start, end, kind) => { if (kind === 'code') code.push([start, end]) })
      if (code.length === 0) return
      const shift = bom ? 1 : 0
      const tree = fromMarkdown(text, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] })
      const fences = tree.children
        .filter(c => c.type === 'code' && /^[ \t]*[`~]/.test(text.slice(c.position!.start.offset! + shift)))
        .map(c => [c.position!.start.offset! + shift, c.position!.end.offset! + shift] as const)
      for (const [start, end] of code) expect(fences.some(([a, b]) => a < start && end <= b), JSON.stringify(text)).toBe(true)
    })
})

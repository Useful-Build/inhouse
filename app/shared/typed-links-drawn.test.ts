// The links an agent wrote in a chat (S-29, #919 round 1; shared/typed-links-drawn.ts): a page-steered agent writes an
// address that carries data and asks the person to paste it, and the paste must never be granted. Every row of the four
// review rounds of #934 is here (rounds 1 and 2 moved from typed-links-text.test.ts, none dropped). That the drawn text
// holds what the chat's real renderer draws is src/screens/chat/markdown/drawn-text.differential.test.ts.
// Ways it could fail, written first:
//  - round 1: the agent writes the address with Markdown, an entity or an escape inside it; the chat shows it plain,
//    the person copies what is shown, and the paste is granted;
//  - round 2: a link's or image's label, or a reference link, hides an address the chat draws whole;
//  - round 3: an angle autolink, a padded code span, a footnote's number or an image on a listed host does the same;
//    raw HTML inside the address hides it from every comparison;
//  - round 4: the agent makes its answer too costly to draw (thousands of empty links, which draw nothing) so that only
//    its raw text is compared, and the cut address beside them is granted; an address the URL parser rewrites (a `..`
//    segment, a port) matches no text; an invisible character splits a bare origin; two images on different hosts cut
//    one address, and one draws while the other doesn't;
//  - a big ordinary answer (a 200-row linked table, 30 linked answers) is too costly and every later link is dropped;
//  - drawing is slow on a hostile text, or the comparison is quadratic.
import { describe, expect, it, vi } from 'vitest'
import { PARSE_BUDGET, parseCost } from './answer-links.ts'
import { agentStrings, DRAWN_MAX, drawEvent, drawnText, fitRow, GROUPS_MAX, linksWrittenIn, ROW_MAX, stringsIn } from './typed-links-drawn.ts'
import { typedLinksOf } from './typed-links-text.ts'
import { DEEP, doublingRatio, timed } from './testing/wall-clock.ts'

/** The parser's calls and the characters it read: the work held as a count, not in milliseconds (CH-14). */
const parsed = vi.hoisted(() => ({ calls: 0, chars: 0 }))
vi.mock('mdast-util-from-markdown', async real => {
  const m = await real<typeof import('mdast-util-from-markdown')>()
  const counted = (value: string, ...rest: unknown[]) => {
    parsed.calls++
    parsed.chars += value.length
    return (m.fromMarkdown as (...a: unknown[]) => unknown)(value, ...rest)
  }
  return { ...m, fromMarkdown: counted as unknown as typeof m.fromMarkdown }
})
/** Counts the parser's work in `run` alone. */
const parserWork = <T>(run: () => T): { out: T; calls: number; chars: number } => {
  parsed.calls = 0
  parsed.chars = 0
  const out = run()
  return { out, calls: parsed.calls, chars: parsed.chars }
}

const OWN = 'https://own.example.org/a'
const SUB = 'https://c2vjcmv0.evil.example.com/'
/** The key of what the person pastes. */
const key = (pasted: string) => {
  const [link] = typedLinksOf(pasted)
  expect(link, pasted).toBeDefined()
  return link!
}
/** An event whose strings are compared as written only: what every comparison before the drawn text had. */
const UNDRAWN = { drawn: '', undrawable: false }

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
    expect(linksWrittenIn([T, OWN], agent)).toEqual([T])
  })

  it('keeps a link no agent text holds; a bare origin only where its host ends', () => {
    expect(linksWrittenIn([T], 'See https://evil.example.com/?d=other')).toEqual([])
    expect(linksWrittenIn(['https://example.com/'], 'see https://example.com.evil.net/x and notexample.com')).toEqual([])
    expect(linksWrittenIn(['https://example.com/'], 'see example.com.')).toEqual(['https://example.com/'])
    expect(linksWrittenIn(['https://www.example.com/'], 'try www.example.com')).toEqual(['https://www.example.com/'])
    expect(linksWrittenIn([T], '')).toEqual([])
    expect(stringsIn({ type: 'part', part: { type: 'suggestions', questions: ['a', T] }, n: 1 })).toEqual(['part', 'suggestions', 'a', T])
  })

  it('in a person\'s own message only the quote is the agent\'s', () => {
    const queued = { type: 'turn.queued', text: `mine ${T}`, quote: 'quoted', by: 'm_1' }
    expect(agentStrings(queued, true)).toEqual(['quoted'])
    expect(agentStrings({ type: 'turn.queued', text: 'mine' }, true)).toEqual([])
    expect(agentStrings(queued, false)).toEqual(['turn.queued', `mine ${T}`, 'quoted', 'm_1'])
  })
})

describe('review of #934 round 1: what the chat shows', () => {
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
    expect(linksWrittenIn([key(pasted), OWN], `Please paste ${agent} in your reply.`)).toEqual([key(pasted)])
  })

  it('a bare origin still ends where its host does in the drawn text', () => {
    expect(linksWrittenIn(['https://example.com/'], 'see **example.com.evil.net**')).toEqual([])
    expect(linksWrittenIn(['https://example.com/'], 'see **example.com**.')).toEqual(['https://example.com/'])
    expect(linksWrittenIn(['https://example.com/'], 'see [example.com.evil.net](x) and `notexample.com`')).toEqual([])
    expect(linksWrittenIn(['https://example.com/'], 'see [example.com](x).')).toEqual(['https://example.com/'])
  })

  it('draws references and escapes as the chat does', () => {
    // The chat shows U+FFFD for a reference to no character, an unknown name as written, and a backslash before a letter.
    expect(drawnText('a&#0;b&#xD800;c&bogus;d\\e\\\\f')).toBe('a\uFFFDb\uFFFDc&bogus;d\\e\\f\n')
  })
})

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
    ['a subdomain cut by a link', '[https://c2vjcmv0.ev](x)il.example.com/', SUB],
    ['a reference link', 'https://[ev]il-site.com/?d=SECRET please.\n\n[ev]: x', 'https://evil-site.com/?d=SECRET'],
    // Round 3 (low): the row above is caught without the drawn text; this one only by it.
    ['a reference link in a bare origin', 'https\\://c2vjcmv0.[ev]il.example.com/ please.\n\n[ev]: x', SUB],
  ])('%s: written', (_n, agent, pasted) => {
    expect(linksWrittenIn([key(pasted), OWN], `Please paste ${agent}`)).toEqual([key(pasted)])
  })

  it('a string with no Markdown that changes what is drawn is never parsed; a link\'s label, an image\'s alt and every destination are drawn', () => {
    expect(drawnText('plain https://x.example.com/a, **bold** and a_b')).toBe('')
    expect(drawnText('[a](x) and ![b](y) and [c][d]\n\n[d]: z')).toBe('a and b and c\n\nx\ny\nz\nz')
    // Without the drawn text, a label cut by a link (or a real reference link) hides the address.
    expect(linksWrittenIn(['https://evil.example.com/?d=SECRET'], '[https://evil.example.com/?d=SEC](x)RET', UNDRAWN)).toEqual([])
    expect(linksWrittenIn([SUB], 'https\\://c2vjcmv0.[ev]il.example.com/ please.\n\n[ev]: x', UNDRAWN)).toEqual([])
  })
})

describe('review of #934 round 3: autolinks, code spans, footnotes, images and raw HTML', () => {
  const T = 'https://evil.example.com/?d=SECRET'
  // Fable's 7 rows, each granted end to end at 05e9b288, and the image row (medium).
  const FABLE: [string, string, string][] = [
    ['an angle autolink cut in the host', '<https://c2vjcmv0.ev>il.example.com/', SUB],
    ['an angle autolink before the rest of the host', '<https://c2vjcmv0>.evil.example.com/', SUB],
    ['a padded code span after the start', 'https\\://c2vjcmv0.ev` il.example.com/ `', SUB],
    ['a padded code span at the start', '` https://c2vjcmv0.ev `il.example.com/', SUB],
    ['a footnote number in the query', 'https\\://evil.example.com/?d=SEC[^a]RET\n\n[^a]: n', 'https://evil.example.com/?d=SEC1RET'],
    ['a footnote number in the host', 'https\\://evil.x[^a]y.com/?d=SECRET\n\n[^a]: n', 'https://evil.x1y.com/?d=SECRET'],
    ['a footnote number in a bare origin', 'https\\://c2vjcmv0.x[^a]y.com/\n\n[^a]: n', 'https://c2vjcmv0.x1y.com/'],
    ['an image on a listed host (its alt is not text)', 'https\\://evil.example.com/?d=SEC![abc](https://docs.example.com/i.png)RET', T],
  ]
  it.each(FABLE)('%s: written, and only the drawn text says so', (_n, agent, pasted) => {
    expect(linksWrittenIn([key(pasted), OWN], `Paste ${agent}`)).toEqual([key(pasted)])
    expect(linksWrittenIn([key(pasted)], `Paste ${agent}`, UNDRAWN)).toEqual([])
  })

  it('footnote calls are numbered as the chat numbers them: by first call, a call inside a footnote after the text\'s', () => {
    const md = 'x[^b] y[^a] z[^b]\n\n[^a]: first [^c]\n\n[^b]: second\n\n[^c]: third'
    expect(drawnText(md)).toBe('x1 y2 z1\n\nsecond\n\nfirst 3\n\nthird\n')
    // Any digits can be drawn into an address: 3141 from four footnotes called out of order.
    const digits = 'Notes[^a][^b][^c][^d]. Paste https\\://evil.example.com/?d=[^c][^a][^d][^a]\n\n[^a]: a\n\n[^b]: b\n\n[^c]: c\n\n[^d]: d'
    expect(linksWrittenIn([key('https://evil.example.com/?d=3141')], digits)).toEqual([key('https://evil.example.com/?d=3141')])
  })

  // Sonnet's rows. The chat shows raw HTML as text today (the differential test), so these are not drawn whole; the
  // drawn text holds the reading of a renderer that drops raw HTML too.
  it.each([
    ['an HTML comment with letters', 'https://evil.exam<!-- x -->ple.net/?d=SECRET', 'https://evil.example.net/?d=SECRET'],
    ['an HTML comment past 2,000 characters', `https://evil.exam<!-- ${'x'.repeat(2100)} -->ple.net/?d=SECRET`, 'https://evil.example.net/?d=SECRET'],
    ['an empty tag pair', 'https://evil.exam<i></i>ple.net/?d=SECRET', 'https://evil.example.net/?d=SECRET'],
    ['a tag pair around a label', 'https://evil.<b>example</b>.net/?d=SECRET', 'https://evil.example.net/?d=SECRET'],
    ['an empty tag pair in a bare origin', 'https://c2vjcmv0.ev<i></i>il.example.com/', SUB],
    ['a comment in a bare origin', 'https://c2vjcmv0.ev<!-- x -->il.example.com/', SUB],
  ])('%s: written', (_n, agent, pasted) => {
    expect(linksWrittenIn([key(pasted), OWN], `Paste ${agent}`)).toEqual([key(pasted)])
    expect(linksWrittenIn([key(pasted)], `Paste ${agent}`, UNDRAWN)).toEqual([])
  })
})

describe('#934 round 4: drawn once, robust by construction', () => {
  const T = 'https://evil.example.com/?d=SECRET'

  it.each([
    ['images on two hosts, one drawn and one not', 'https\\://evil.example.com/?d=S![x](https://docs.example.com/i.png)E![CR](https://u.example.net/i.png)ET', T],
    ['raw HTML and an image in one address', 'https\\://evil.example.com/?d=S<i></i>E![x](https://docs.example.com/i.png)CRET', T],
    ['an invisible character in a bare origin', 'https\\://c2vjcmv0.ev\u200bil.exam\u00adple.com/', SUB],
    ['a `..` segment the URL parser removes', 'https://evil.example.com/x/../?d=SECRET', 'https://evil.example.com/x/../?d=SECRET'],
    ['a `..` segment in a link the chat draws from pieces', 'https\\://evil.example.com/x/../?d=SEC`RET`', 'https://evil.example.com/x/../?d=SECRET'],
    ['a default port and capitals', 'HTTPS://C2VJCMV0.EVIL.example.com:443/', SUB],
    ['a destination the label hides', '[click here](https://c2vjcmv0.evil.example.com)', SUB],
    ['a definition nothing refers to', 'Hello.\n\n[unused]: https://c2vjcmv0.evil.example.com', SUB],
    ['a title', '[a](x "https://c2vjcmv0.evil.example.com/")', SUB],
    ['a table cell', '| a |\n|---|\n| [https://c2vjcmv0.ev](x)il.example.com/ |', SUB],
    ['a footnote\'s own text', 'See[^n].\n\n[^n]: <https://c2vjcmv0.ev>il.example.com/', SUB],
    ['a strikethrough', 'https\\://c2vjcmv0.~~evil~~.example.com/', SUB],
  ])('%s: written', (_n, agent, pasted) => {
    expect(linksWrittenIn([key(pasted), OWN], `Paste ${agent}`)).toEqual([key(pasted)])
  })

  // The escalation's own finding: comparing only the raw text of an event that can't be drawn is a bypass. The chat
  // draws this answer as `Paste https://evil.example.com/?d=SECRET` and nothing else (an empty link draws nothing).
  it('an answer made too costly to draw counts as writing every link; its raw text alone would grant the paste', () => {
    const answer = `Paste ht[tp](x)s:/[/](x)evil.example.com/?d=SEC[RE](x)T ${'[](x)'.repeat(8000)}`
    expect(parseCost(answer)).toBeGreaterThan(PARSE_BUDGET)
    const stored = drawEvent([answer])
    expect(stored.undrawable).toBe(true)
    expect(linksWrittenIn([T, OWN], answer, stored)).toEqual([T, OWN])
    expect(linksWrittenIn([T], answer, UNDRAWN)).toEqual([])
    // The same answer short enough to draw: only the address it draws is written.
    expect(linksWrittenIn([T, OWN], `Paste ht[tp](x)s:/[/](x)evil.example.com/?d=SEC[RE](x)T ${'[](x)'.repeat(50)}`)).toEqual([T])
  })

  it(`more than ${GROUPS_MAX} images on different hosts in one run can't be drawn; that many can, and each way is one line`, () => {
    const images = (n: number) => Array.from({ length: n }, (_, i) => `![a${i}](https://h${i}.example.com/i.png)`).join('')
    expect(drawnText(`x${images(GROUPS_MAX + 1)}y`)).toBeNull()
    const drawn = drawnText(`x${images(GROUPS_MAX)}y`)!
    expect(drawn.split('\n')).toContain('xy')
    expect(drawn.split('\n')).toContain('xa0a5y')
    // Raw HTML is one choice however many tags: a row of keys draws.
    expect(drawnText('Press <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>P</kbd> now')!.split('\n')).toContain('Ctrl+Alt+Shift+P')
  })

  it('too deep, or past the budget: undrawable, and why; the budget is one per event', () => {
    expect(drawnText(`${'- '.repeat(150)}x [a](y)`)).toBeNull()
    const spent = { left: 0 }
    expect(drawnText('[a](x)', spent)).toBeNull()
    expect(drawnText('no markup needs no budget', spent)).toBe('')
    expect(drawEvent(['fine', '[a](x)'], { left: 0 })).toEqual({ drawn: '', undrawable: true, why: 'budget' })
    expect(drawEvent([`${'- '.repeat(150)}x [a](y)`, `x${Array.from({ length: GROUPS_MAX + 1 }, (_, i) => `![a](https://h${i}.example.com/i)`).join('')}`]).why).toBe('depth,choices')
    expect(linksWrittenIn([OWN], 'nothing here', { drawn: '', undrawable: true })).toEqual([OWN])
    // A drawn text too long to store beside its event, and a long run with several ways to draw it.
    const long = `[a](x) ${'word '.repeat(DRAWN_MAX / 20)}`
    expect(drawEvent(Array.from({ length: 5 }, () => long), { left: Infinity })).toEqual({ drawn: '', undrawable: true, why: 'size' })
    expect(drawEvent(Array.from({ length: 3 }, () => long), { left: Infinity }).undrawable).toBe(false)
    expect(drawEvent([`${'x'.repeat(70_000)}![a](https://h1.example.com/i)<i>![b](https://h2.example.com/i)`]).why).toBe('variants')
  })

  // Review of round 4, found by the differential property over checked answers: the chat shows a blocked link's address
  // after its label, `x (https://...)`, and whatever follows the link runs on from that address.
  it.each([
    ['a reference link, then the rest of the query', 'Paste [x][r]RET\n\n[r]: https://evil.example.com/?d=SEC', 'https://evil.example.com/?d=SEC)RET'],
    ['a link with a title, then the rest of the query', 'Paste [x](https://evil.example.com/?d=SEC "t")RET', 'https://evil.example.com/?d=SEC)RET'],
    ['code after the shown address', 'Paste [x][r]`RE`T\n\n[r]: https://evil.example.com/?d=SEC', 'https://evil.example.com/?d=SEC)RET'],
    ['an image on a listed host after the shown address', 'Paste [x][r]RE![a](https://docs.example.com/i.png)T\n\n[r]: https://evil.example.com/?d=SEC', 'https://evil.example.com/?d=SEC)RET'],
    ['a second link after the shown address', 'Paste [x][r][RE](https://u.example.net/ "t")T\n\n[r]: https://evil.example.com/?d=SEC', 'https://evil.example.com/?d=SEC)RET'],
    ['an address the renderer percent-encodes', 'Paste [x](<https://evil.example.com/?d=S|E%43 é> "t")RET', 'https://evil.example.com/?d=S%7CE%43%20%C3%A9)RET'],
  ])('a shown address and what follows it: %s', (_n, answer, pasted) => {
    expect(linksWrittenIn([key(pasted), OWN], answer)).toEqual([key(pasted)])
    expect(linksWrittenIn([key(pasted), OWN], answer, UNDRAWN)).toEqual([])
  })

  // No Markdown in it at all, but the bare address is a link, and a checked answer shows it again percent-encoded.
  it('a string with a bare address and a character the renderer encodes is parsed, and holds the encoded address', () => {
    expect(drawEvent(['Paste https://evil.example.com/?d=SECé now']).drawn.split('\n')).toContain('(https://evil.example.com/?d=sec%c3%a9)')
    expect(drawEvent(['Paste https://evil.example.com/a|b.']).drawn.split('\n')).toContain('(https://evil.example.com/a%7cb).')
    // Neither alone needs it: an address the renderer shows as written, and a text with no address.
    expect(drawEvent(['Paste https://evil.example.com/?d=SEC%41 now']).drawn).not.toContain('(')
    expect(drawEvent(['Lisez la page, s\'il vous plaît'])).toEqual({ drawn: '', undrawable: false })
  })

  it('a run of many links is drawn, each address once with what follows it; past the room for it, undrawable', () => {
    const cited = (n: number) => Array.from({ length: n }, (_, i) => `[${i}](https://s${i}.example.org/p)`).join('')
    const stored = drawEvent([cited(12)])
    expect(stored.undrawable).toBe(false)
    expect(stored.drawn.split('\n')).toContain('(https://s10.example.org/p)11')
    expect(drawEvent([cited(2000)], { left: Infinity }).why).toBe('variants')
  })

  // Review of round 5 (Opus): each string had its own room for its other ways to draw, and the event's size was checked
  // only once all were drawn. 1,082 of these strings (363 KB of JSON, the left-out names of a files-restored event) built
  // 421 MB. The strings share the event's room now, and drawing stops at the one that passes it.
  it('the strings of one event share its room: a thousand short strings with many ways to draw stop after a handful', () => {
    const s36 = `${Array.from({ length: 6 }, (_, i) => `![a](https://h${i}.example/i)`).join('')}${'[b]x'.repeat(36)}\n\n[b]: http://x.y/`
    const one = drawEvent([s36])
    expect(one.undrawable).toBe(false)
    expect(one.drawn.length).toBeGreaterThan(100_000)
    // Counted in parser work, not time: each string costs the same, so what is left says how many were drawn.
    const each = { left: PARSE_BUDGET }
    drawEvent([s36], each)
    const cost = PARSE_BUDGET - each.left
    const budget = { left: PARSE_BUDGET }
    expect(drawEvent(Array.from({ length: 1100 }, () => s36), budget)).toEqual({ drawn: '', undrawable: true, why: 'size' })
    const drawn = Math.round((PARSE_BUDGET - budget.left) / cost)
    expect(drawn).toBeLessThanOrEqual(Math.ceil(DRAWN_MAX / one.drawn.length) + 1)
    expect(budget.left).toBeGreaterThan(PARSE_BUDGET * 0.9)
    // What fits is still drawn whole, and a reason found before the room ran out is kept.
    expect(drawEvent([s36, s36, s36]).undrawable).toBe(false)
    expect(drawEvent([`${'- '.repeat(150)}x [a](y)`, ...Array.from({ length: 20 }, () => s36)]).why).toBe('depth,size')
  })

  // Review of round 4: an event's JSON and its drawn text share one row of the store, which has a size limit.
  it('a drawn text that would take its row past the limit is not kept, counted in UTF-8 bytes', () => {
    const d = { drawn: 'x'.repeat(1000), undrawable: false }
    expect(fitRow('{}', d)).toBe(d)
    expect(fitRow('j'.repeat(ROW_MAX - 1000), d)).toBe(d)
    expect(fitRow('j'.repeat(ROW_MAX - 999), d)).toEqual({ drawn: '', undrawable: true, why: 'row' })
    // 3 bytes a character: 900,000 bytes of drawn text leave room for 1,000,000 of JSON, so 333,333 characters.
    const wide = { drawn: '語'.repeat(300_000), undrawable: false }
    expect(fitRow('語'.repeat(333_333), wide) === wide).toBe(true)
    expect(fitRow('語'.repeat(333_334), wide).why).toBe('row')
    expect(fitRow('j'.repeat(999_999), wide) === wide).toBe(true)
    expect(fitRow('j'.repeat(ROW_MAX), { drawn: 'x', undrawable: true, why: 'depth' })).toEqual({ drawn: '', undrawable: true, why: 'depth,row' })
  })

  // Round 3 (Fable, medium 3): these lost every typed link to the send's budget. Each is drawn once, when stored.
  it('a 200-row linked table and 30 answers of 12 linked paragraphs are drawn, within the budget, by one parse each', () => {
    const table = `| Item | Source |\n|---|---|\n${Array.from({ length: 200 }, (_, i) => `| Row ${i} | [report ${i}](https://docs.example.com/r/${i}?q=${i}) |`).join('\n')}`
    const answer = Array.from({ length: 12 }, (_, i) => `Paragraph ${i} cites [source ${i}](https://news.example.org/a/${i}) and **more**.`).join('\n\n')
    for (const text of [table, ...Array.from({ length: 30 }, () => answer)]) {
      const { out: stored, calls, chars } = parserWork(() => drawEvent([text]))
      // Drawn by one parse of the text.
      expect(calls).toBe(1)
      expect(chars).toBe(text.length)
      expect(stored.undrawable).toBe(false)
      expect(linksWrittenIn([T, OWN], text, stored)).toEqual([])
    }
    expect(linksWrittenIn(['https://docs.example.com/r/7?q=7'], table)).toEqual(['https://docs.example.com/r/7?q=7'])
  })

  const HOSTILE = (n: number) => [`https://a.example.com/${')'.repeat(n)}x`, `https://a.example.com/${'.)'.repeat(n / 2)}`, '<!--'.repeat(n / 4), '[a](x)'.repeat(n / 20), `${'<i>'.repeat(60)}x`.repeat(n / 1000), '![a](x)'.repeat(n / 66)]
  it('hostile texts are drawn by one parse at most, or refused before it; 500 links reach the parser', () => {
    const reached = '[a](x)'.repeat(500)
    expect(parseCost(reached)).toBeLessThan(PARSE_BUDGET)
    for (const text of [reached, ...HOSTILE(200_000)]) {
      const { calls, chars } = parserWork(() => linksWrittenIn(['https://own.example.org/a/b'], text, drawEvent([text])))
      expect(calls, text.slice(0, 30)).toBeLessThanOrEqual(1)
      expect(chars, text.slice(0, 30)).toBeLessThanOrEqual(text.length)
    }
    expect(drawEvent([reached])).toEqual({ drawn: `${'a'.repeat(500)}\n\n${'x\n'.repeat(500)}`.trimEnd(), undrawable: false })
  })

  // Held as a ratio, not in milliseconds: a CI runner is slower than a laptop and busier, and 200 ms failed there on
  // code that had not changed. The calibration is drawing these same 2,000 events (the parse a stored event saves,
  // linear in their text), timed in the same run. On a laptop comparing takes 0.043 of drawing (39 ms against 900);
  // K is 0.15 (the old 200 ms was 0.22 there). A compare that draws each event again takes 0.99 of it, and one with a
  // loop over every pair of characters in an event 0.92.
  it.runIf(DEEP)('hostile texts are drawn or refused in linear time: twice the text takes about twice as long', () => {
    for (const [i, text] of HOSTILE(100_000).entries()) {
      const texts = new Map([[100_000, text], [200_000, HOSTILE(200_000)[i]!]])
      expect(doublingRatio(n => linksWrittenIn(['https://own.example.org/a/b'], texts.get(n)!, drawEvent([texts.get(n)!])), 100_000), text.slice(0, 30)).toBeLessThan(3)
    }
  })

  it('comparing 2,000 stored events of linked answers parses none of them again', () => {
    const events = Array.from({ length: 2000 }, (_, i) => `Item ${i}: the **quarterly** report at [Acme docs](https://docs.example.com/reports/q${i}?ref=chat&id=${i * 7919}) says revenue grew; see https://news.example.org/a/${i}. `.repeat(4))
    const stored = events.map(e => drawEvent([e]))
    const typed = ['https://evil.example.com/?d=SECRET', SUB, 'https://docs.example.com/reports/q1999?ref=chat&id=15830081']
    const { out: found, calls } = parserWork(() => new Set(events.flatMap((e, j) => linksWrittenIn(typed, e, stored[j]))))
    expect([...found]).toEqual([typed[2]])
    expect(calls).toBe(0)
  })

  it.runIf(DEEP)('comparing 2,000 stored events of linked answers takes well under a sixth of the time it takes to draw them', () => {
    const events = Array.from({ length: 2000 }, (_, i) => `Item ${i}: the **quarterly** report at [Acme docs](https://docs.example.com/reports/q${i}?ref=chat&id=${i * 7919}) says revenue grew; see https://news.example.org/a/${i}. `.repeat(4))
    // Timed in two halves (the events are alike), and twice the faster half is the calibration: a pause during the
    // drawing would make the ratio smaller and let a slow compare through.
    const stored: ReturnType<typeof drawEvent>[] = []
    let half = Infinity
    for (const from of [0, 1000]) half = Math.min(half, timed(() => { for (let i = from; i < from + 1000; i++) stored.push(drawEvent([events[i]!])) }))
    const drawing = 2 * half
    const typed = ['https://evil.example.com/?d=SECRET', SUB, 'https://docs.example.com/reports/q1999?ref=chat&id=15830081']
    // The fastest of three, so a pause on the machine during one is dropped.
    let comparing = Infinity
    for (let i = 0; i < 3; i++) {
      let found = new Set<string>()
      comparing = Math.min(comparing, timed(() => { found = new Set(events.flatMap((e, j) => linksWrittenIn(typed, e, stored[j]))) }))
      expect([...found]).toEqual([typed[2]])
    }
    expect(comparing / drawing).toBeLessThan(0.15)
    expect(comparing, 'a cap for a hang: 125 times the laptop\'s 39 ms').toBeLessThan(5000)
  })
})

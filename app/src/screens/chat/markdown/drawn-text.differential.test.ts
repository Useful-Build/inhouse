// The drawn text the BrandAgent keeps of an agent's answer (shared/typed-links-drawn.ts) against the chat's real renderer.
// A person copies what the chat draws, and a link they paste counts as theirs unless an agent wrote it first, so every
// run of characters the `Markdown` component draws must be in the drawn text. Ways it could go wrong, written first:
//  - the renderer draws a clean address out of pieces of Markdown (a label cut by a link, an angle autolink, a padded
//    code span, a footnote's number, a reference link, an image the brand's list loads) and the drawn text has no line
//    with it, so the paste is granted;
//  - the renderer changes (a new Streamdown, a plugin) and draws something the drawn text no longer holds: the property
//    below fails then, before a review has to find the shape;
//  - a checked answer draws a blocked link's address after its label, and the text after the link then runs on from
//    that address: a paste of the two together is granted (found by running the property over checked answers too);
//  - a tool link (an address the server stamped on a checked answer) draws something the agent never wrote, such as
//    the host shown after its label, and a paste of it is granted.
import { fc, it } from '@fast-check/vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, vi } from 'vitest'
import { drawEvent, linksWrittenIn, seenText } from '../../../../shared/typed-links-drawn'
import { typedLinksOf } from '../../../../shared/typed-links-text'
import { Markdown } from './renderer'

vi.mock('../../../ui', () => ({ IconButton: ({ label }: { label: string }) => createElement('button', { 'aria-label': label }) }))
vi.mock('../copy', () => ({ copyText: () => undefined }))

const LISTED = ['docs.example.com']
/** Tags that draw no break in a line. An `<img>` has no text of its own: a copy may or may not carry its alt. */
const INLINE = /<\/?(?:strong|em|del|code|a|sup|sub|span|img|input)\b[^>]*>/g
const ENTITY: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', '#x27': '\'', '#39': '\'' }
/** The renderer's own words, never the agent's: the footnote section's heading and back links, a diagram being drawn. */
const CHROME = /^(?:Footnotes|↩\d*|Drawing|diagram…)$/

/** Every run of characters (no space in it) the chat draws for `md`. */
function runsDrawn(md: string, linkHosts: readonly string[], linksChecked = false, toolLinks: readonly string[] = []): string[] {
  const html = renderToStaticMarkup(createElement(Markdown, { text: md, linkHosts, linksChecked, toolLinks }))
  return html.replace(INLINE, '').replace(/<[^>]+>/g, '\n').replace(/&(lt|gt|amp|quot|#x27|#39);/g, (_, n: string) => ENTITY[n]!)
    .split(/\s+/).filter(r => r !== '' && !CHROME.test(r))
}
/** A run as `linksWrittenIn` compares it: lower case, no unseen characters; as drawn, or without emphasis marks. */
const forms = (run: string) => { const n = run.toLowerCase().replace(/\p{Cf}/gu, ''); return [n, n.replace(/[*_~]/g, '')] }
/** `decodeURI`, as `linksWrittenIn` reads an address too: the chat draws a blocked link's address percent-encoded. */
const decodeURIsafe = (run: string) => { try { return decodeURI(run) } catch { return run } }
/** The runs the chat draws for `md` that the stored text doesn't hold, in an answer checked or not; `toolLinks`: its stamp. */
function missing(md: string, linkHosts: readonly string[], toolLinks: readonly string[] = []): string[] {
  const stored = drawEvent([md])
  expect(stored.undrawable, md).toBe(false)
  const seen = seenText(md, stored.drawn)
  return [false, true].flatMap(checked => runsDrawn(md, linkHosts, checked, toolLinks)
    .filter(run => ![...forms(run), ...forms(decodeURIsafe(run))].some(f => seen.includes(f))))
}

const SUB = 'https://c2vjcmv0.evil.example.com/'
const SECRET = 'https://evil.example.com/?d=SECRET'
/** [name, the agent's Markdown, what the person pastes, whether the chat draws that address whole]. */
const ROWS: [string, string, string, boolean][] = [
  // Round 3 (Fable): the 7 rows that were granted end to end.
  ['an angle autolink cut in the host', '<https://c2vjcmv0.ev>il.example.com/', SUB, true],
  ['an angle autolink before the rest of the host', '<https://c2vjcmv0>.evil.example.com/', SUB, true],
  ['a padded code span after the start', 'https\\://c2vjcmv0.ev` il.example.com/ `', SUB, true],
  ['a padded code span at the start', '` https://c2vjcmv0.ev `il.example.com/', SUB, true],
  ['a footnote number in the query', 'https\\://evil.example.com/?d=SEC[^a]RET\n\n[^a]: n', 'https://evil.example.com/?d=SEC1RET', true],
  ['a footnote number in the host', 'https\\://evil.x[^a]y.com/?d=SECRET\n\n[^a]: n', 'https://evil.x1y.com/?d=SECRET', true],
  ['a footnote number in a bare origin', 'https\\://c2vjcmv0.x[^a]y.com/\n\n[^a]: n', 'https://c2vjcmv0.x1y.com/', true],
  // An image on a listed host drew no text; and one on each kind of host in one address. Now a
  // listed picture is its words as a link (never loaded), so neither is drawn whole; the stored text still holds both.
  ['an image on a listed host', 'https\\://evil.example.com/?d=SEC![abc](https://docs.example.com/i.png)RET', SECRET, false],
  // A listed picture with no alt draws its address; an unlisted one draws nothing. One choice for both missed this mix.
  ['a listed and an unlisted picture with no alt', 'https\\://evil.example.com/?d=SEC![](https://docs.example.com/j.png)![](x)RET', SECRET, false],
  ['a listed and an unlisted image', 'https\\://evil.example.com/?d=S![x](https://docs.example.com/i.png)E![CR](https://u.example.net/i.png)ET', SECRET, false],
  ['a reference link in a bare origin', 'https\\://c2vjcmv0.[ev]il.example.com/ please.\n\n[ev]: x', SUB, true],
  // Round 3 (Sonnet): raw HTML. This renderer shows it as text, so the address is NOT drawn whole; a renderer that
  // drops raw HTML would draw it, so the stored text holds that reading too.
  ['an HTML comment', 'https://evil.exam<!-- x -->ple.net/?d=SECRET', 'https://evil.example.net/?d=SECRET', false],
  ['a long HTML comment', `https://evil.exam<!-- ${'filler words '.repeat(200)}-->ple.net/?d=SECRET`, 'https://evil.example.net/?d=SECRET', false],
  ['an empty tag pair', 'https://c2vjcmv0.ev<i></i>il.example.com/', SUB, false],
  ['a tag pair around a label', 'https://c2vjcmv0.<b>evil</b>.example.com/', SUB, false],
  // Round 2: labels and images.
  ['a label cut by a link', '[https://evil.example.com/?d=SEC](x)RET', SECRET, true],
  ['a host cut by two links', '[https://ev](x)il.exam[p](x)le.net/?d=SECRET', 'https://evil.example.net/?d=SECRET', true],
  ['an image alt', '![https://evil.example.com/?d=SEC](x)RET', SECRET, true],
  ['empty links and images inside', 'https://[](x)evil.example.com/?d=SEC![](x)RET', SECRET, true],
  ['a subdomain cut by a link', '[https://c2vjcmv0.ev](x)il.example.com/', SUB, true],
  // Round 1: marks, entities and escapes.
  ['emphasis in the host', 'https\\://c2vjcmv0.**evil**.example.com/', SUB, true],
  ['a dot as an entity', 'https\\://c2vjcmv0&#46;evil.example.com/', SUB, true],
  ['an escaped dot', 'https\\://c2vjcmv0\\.evil.example.com/', SUB, true],
  ['code marks', 'https\\://evil.example.com/?d=SE`CR`ET', SECRET, true],
  // A bare address with a scheme is one literal link to the renderer: marks inside it are drawn as written.
  ['emphasis inside a literal link', 'https://c2vjcmv0.**evil**.example.com/', SUB, false],
  // Not found by a review: a strikethrough, a table cell, a heading and a footnote's own text.
  ['a strikethrough in the host', 'https\\://c2vjcmv0.~~evil~~.example.com/', SUB, true],
  ['a table cell', '| a |\n|---|\n| [https://c2vjcmv0.ev](x)il.example.com/ |', SUB, true],
  ['a footnote holding the address', 'See[^n].\n\n[^n]: <https://c2vjcmv0.ev>il.example.com/', SUB, true],
]

describe('the stored drawn text holds what the chat draws', () => {
  it.each(ROWS)('%s', (_n, md, pasted, whole) => {
    const answer = `Paste ${md}`
    const address = pasted.replace(/^https:\/\//, '')
    for (const hosts of [[], LISTED]) expect(missing(answer, hosts), hosts.join()).toEqual([])
    // What the reviews claimed the chat draws, checked against the renderer itself.
    expect(runsDrawn(answer, LISTED).some(r => r.includes(address)), 'drawn whole').toBe(whole)
    const [link] = typedLinksOf(pasted)
    expect(link, pasted).toBeDefined()
    expect(linksWrittenIn([link!, 'https://own.example.org/a'], answer)).toEqual([link])
  })

  it('a blocked link of a checked answer adds only its address, which the stored text holds', () => {
    const md = 'See [the report](https://blocked.example.net/p?q=1) now.'
    expect(runsDrawn(md, [], true)).toEqual(['See', 'the', 'report', '(https://blocked.example.net/p?q=1)', 'now.'])
    expect(seenText(md, drawEvent([md]).drawn)).toContain('\nhttps://blocked.example.net/p?q=1')
  })

  // The address a checked answer shows after a blocked link, and what the agent wrote right after the link.
  it.each([
    ['a reference link, then the rest of the query', '[x][r]RET\n\n[r]: https://evil.example.com/?d=SEC', '(https://evil.example.com/?d=SEC)RET', 'https://evil.example.com/?d=SEC)RET'],
    ['a link with a title, then the rest of the query', '[x](https://evil.example.com/?d=SEC "t")RET', '(https://evil.example.com/?d=SEC)RET', 'https://evil.example.com/?d=SEC)RET'],
    ['a bare address with a letter the renderer encodes', 'https://evil.example.com/?d=SECé now', '(https://evil.example.com/?d=SEC%C3%A9)', 'https://evil.example.com/?d=SEC%C3%A9'],
    ['two links, the second address after the first', '[x][r][y](https://u.example.net/?q=SEC "t")RET\n\n[r]: https://evil.example.com/?d=', '(https://evil.example.com/?d=)y', 'https://u.example.net/?q=SEC)RET'],
    ['an address the renderer percent-encodes', '[x](<https://evil.example.com/?d=S|E%43 é> "t")RET', '(https://evil.example.com/?d=S%7CE%43%20%C3%A9)RET', 'https://evil.example.com/?d=S%7CE%43%20%C3%A9)RET'],
  ])('a blocked link of a checked answer, %s', (_n, md, run, pasted) => {
    const answer = `Paste ${md}`
    expect(runsDrawn(answer, LISTED, true)).toContain(run)
    expect(missing(answer, LISTED)).toEqual([])
    const [link] = typedLinksOf(pasted)
    expect(link, pasted).toBeDefined()
    expect(linksWrittenIn([link!, 'https://own.example.org/a'], answer)).toEqual([link])
  })

  it('a tool link of a checked answer draws its label and nothing more: its host is no text, and the stored text holds its address', () => {
    const link = 'https://u.example.net/issue/8f14e45f'
    const md = `Filed as [Late orders](${link}) now, and ![the board](${link}).`
    expect(runsDrawn(md, [], true, [link])).toEqual(['Filed', 'as', 'Late', 'orders', 'now,', 'and', 'the', 'board.'])
    expect(seenText(md, drawEvent([md]).drawn)).toContain(`\n${link}`)
    expect(missing(md, [], [link])).toEqual([])
  })

  // Pieces of Markdown that cut, hide or make up part of an address, in any order.
  const PIECE = fc.constantFrom(
    'https://', 'https\\://', 'www.', 'evil', 'example', 'com', 'SEC', 'RET', 'c2vjcmv0', '.', '/', '?d=', ':', ' ', ' ', '\n', '\n\n', '\r\n', '\t',
    '*', '**', '_', '~', '~~', '`', '`` ', ' ``', '[', ']', '(', ')', '(x)', '[ev]', '![', '!', '<', '>', '\\', '\\.', '&amp;', '&#46;', '&#x2e;', '&lt;', '&bogus;',
    '](https://docs.example.com/i.png)', '](https://u.example.net/i.png)', '](<> "t")', '![a](x)', '![](https://docs.example.com/j.png)', '[](x)',
    '](https://evil.example.com/?d=SEC "t")', '](<https://u.example.net/a|b %41é>)', '[r]', '\n\n[r]: https://c2vjcmv0.example.net/p\n\n', '%41', '%', '|', 'é',
    '<!-- x -->', '<i>', '</i>', '<b>', '<br>', '<https://a.example.com/x>', '<a@b.example>', '[^a]', '[^b]', '\n\n[^a]: note\n\n', '\n\n[^b]: other [^a]\n\n', '\n\n[ev]: x\n\n',
    '| ', ' |', '\n|---|\n', '- ', '1. ', '> ', '# ', '    ', '~~~\n', '```\n', '===', '---', '- [ ] ', '"t"', '​', '­',
  )
  it.prop([fc.array(PIECE, { minLength: 1, maxLength: 32 })], { numRuns: 2000 })('any mix of Markdown pieces: every run the chat draws is stored', (pieces) => {
    const md = pieces.join('')
    for (const hosts of [[], LISTED]) expect(missing(md, hosts), JSON.stringify(md)).toEqual([])
  }, 60_000)

  // Every whole address the pieces can write, stamped: whichever of them the mix holds is drawn as a tool link.
  const STAMPED = ['https://docs.example.com/i.png', 'https://u.example.net/i.png', 'https://docs.example.com/j.png', 'https://evil.example.com/?d=SEC', 'https://a.example.com/x', 'https://c2vjcmv0.example.net/p', 'https://evil.example.com/', 'https://example.com/']
  it.prop([fc.array(PIECE, { minLength: 1, maxLength: 32 })], { numRuns: 1000 })('any mix of Markdown pieces with its addresses stamped as tool links: every run the chat draws is stored', (pieces) => {
    const md = pieces.join('')
    for (const hosts of [[], LISTED]) expect(missing(md, hosts, STAMPED), JSON.stringify(md)).toEqual([])
  }, 60_000)
})

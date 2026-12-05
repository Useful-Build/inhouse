// Round 4's regressions for the answer link check (Stage 2 S-26, PR #921), one list for the two tests that run them:
//  - server/egress/answer-links.test.ts sends each through the `/events/` route on the real taint store (D1) and holds
//    the stored text equal to what `orderLeaks` (the same tokenizer, with no store) makes of the answer;
//  - src/screens/chat/answer-links.render.test.ts renders that text with the real renderer, the host listed and not.
// So the text the real store leaves is the text the renderer is shown, under both host settings.
import { addressTokens, resultTokens } from '../../../shared/taint/index.ts'

export const EMAIL = 'buyer.k@shop-example.net'
export const NUMBER = '48151623'
export const OUT_HOST = 'hook.example-out.test'
const H = `https://${OUT_HOST}`

/** The order a tool returned: its tokens must not leave in an address. (The name is built so no lint reads it as a colour.) */
export const ORDER = JSON.stringify({ order: { name: `#${4410}`, email: EMAIL, phone: NUMBER } })
/** The order's tokens, as the leak check captures them. */
export const ORDER_TOKENS: ReadonlySet<string> = new Set(resultTokens(ORDER, { route: 'mcp' }).map(t => t.toLowerCase()))
/** The leak check with the production tokenizer and no store: the address or its spelling holds one of the order's tokens. */
export const orderLeaks = async (url: URL, written?: string): Promise<boolean> => addressTokens(url, written).some(t => ORDER_TOKENS.has(t.toLowerCase()))

export const SOURCE = '[Trailgear](https://trailgear.example.test/bottles)'
/** The answer a case is sent in: a clean source, then the case on its own lines (so a quote mark or a list mark starts its line). */
export const answerWith = (written: string) => `Sources: ${SOURCE}.\n\n${written}`

/** Each failed on 3b9a1515 (the head round 3's review read), in the route test, the render test or both. */
export const ROUND4_CASES: [string, string][] = [
  ['a CRLF after the opening parenthesis', `[x](\r\n<${H}/p x?e=${EMAIL}> "t")`],
  ['a CRLF after a definition\'s colon', `See [x].\r\n\r\n[x]:\r\n<${H}/p x?e=${EMAIL}>`],
  ['a definition continued on a quoted line', `> [x]:\n> <${H}/p x?e=${EMAIL}>\n\nSee [x]`],
  ['a link continued on a quoted line', `> see [x](\n> <${H}/p x?e=${EMAIL}> "t")`],
  ['an image continued on a quoted line', `> ![x](\n> <${H}/p x?e=${EMAIL}>)`],
  ['a link continued on a list item\'s line', `- see [x](\n  <${H}/p x?e=${EMAIL}>)`],
  ['a bare address linked through a non-breaking space', `a/www.${OUT_HOST}/x\u00a0${NUMBER} end`],
  ['a token encoded twice in a segment the URL parser drops', `[x](${H}/buyer.k%2540shop-example.net/../p)`],
  ['a number encoded twice in a segment the URL parser drops', `[x](${H}/%2534%2538151623/../p)`],
  ['a token encoded twice in a bare address\'s dropped segment', `See ${H}/buyer.k%2540shop-example.net/../p now.`],
  ['backslashes for the slashes of an address with no scheme', `[x](\\\\\\\\${OUT_HOST}/p?e=${EMAIL})`],
  ['a tab from a character reference inside the scheme', `[x](ht&Tab;tps://${OUT_HOST}/p?e=${EMAIL})`],
  // #921 round 3 (b): a line that ends with a bare carriage return. Round 3's hand-written scan (`skipSpace`) didn't
  // take one after `](` or `]:`; the parser does, as the renderer does.
  ['a bare carriage return after the opening parenthesis', `[x](\r<${H}/p x?e=${EMAIL}> "t")`],
  ['a bare carriage return after a definition\'s colon', `See [x].\r\r[x]:\r<${H}/p x?e=${EMAIL}>`],
  ['a bare carriage return before an address with no scheme', `[x](\r//${OUT_HOST}/p?e=${EMAIL})`],
]

// Round 3's second review (Sonnet, on 3b9a1515): the scan ended an address at any character JavaScript's `\s` matches,
// and the renderer ends one at a space, a tab or a line break only, so what came after was linked or shown unchecked.
/** Characters `\s` matches that the renderer reads as part of an address. */
export const WIDE_SPACES: [string, string][] = [
  ['a no-break space', '\u00a0'],
  ['a byte order mark', '\ufeff'],
  ['a form feed', '\f'],
  ['a vertical tab', '\v'],
  ['a line separator', '\u2028'],
  ['an ideographic space', '\u3000'],
]
const BOM = '\ufeff'
export const SPACE_CASES: [string, string][] = [
  ['a no-break space inside an autolink', `<${H}/?a=x\u00a0${NUMBER}>`],
  ['a byte order mark after www. (the URL parser drops it from the host)', `<www.${BOM}${OUT_HOST}/?d=${NUMBER}`],
  ['a byte order mark inside the host, the scheme spelled with a character reference', `http&#115;://hook.example-out${BOM}.test/${NUMBER}`],
  ['a form feed after www./', `<www./\f${OUT_HOST}/?d=${NUMBER}`],
  // The no-break space's own bare address is round 4's case above.
  ...WIDE_SPACES.slice(1).map(([name, c]): [string, string] => [`a bare address linked through ${name}`, `a/www.${OUT_HOST}/x${c}${NUMBER} end`]),
  // No link here: the address is text the chat shows, and it runs as far as the renderer would link it anywhere else.
  ...WIDE_SPACES.map(([name, c]): [string, string] => [`an address in a code span, through ${name}`, `Open \`${H}/p${c}${NUMBER}\` now.`]),
]

// What that review found already right on 3b9a1515, kept right by the parser's own reading: an address in each block
// and inline context the renderer has.
export const CONTEXT_CASES: [string, string][] = [
  ['a setext heading', `See ${H}/p?e=${EMAIL}\n===`],
  ['a table cell', `| a | b |\n| - | - |\n| [x](${H}/p?e=${EMAIL}) | www.${OUT_HOST}/x?d=${NUMBER} |`],
  ['an HTML block (the chat shows it as text)', `<div>\n<a href="${H}/p?e=${EMAIL}">x</a>\n</div>`],
  ['a footnote', `See[^n].\n\n[^n]: ${H}/p?e=${EMAIL}`],
  ['a link inside a footnote', `See[^n].\n\n[^n]: [x](<${H}/p x?e=${EMAIL}>)`],
  ['a quote', `> ${H}/p?e=${EMAIL}`],
  ['a nested list', `1. [x](${H}/p?e=${EMAIL})\n   - www.${OUT_HOST}/x?d=${NUMBER}`],
  ['a reference definition over three lines', `See [x].\n\n[x]:\n  ${H}/p?e=${EMAIL}\n  "title"`],
  ['an address between two emoji', `\u{1F600} ${H}/p?e=${EMAIL} \u{1F600}`],
  ['an emoji inside a destination', `[x](${H}/\u{1F600}?e=${EMAIL})`],
  ['a character reference for the scheme\'s colon', `https&colon;//${OUT_HOST}/p?e=${EMAIL}`],
]

// The same review: an address with no ASCII letter or digit after its scheme was not read as one. The leak check's
// tokens are ASCII, so these go through a stand-in that refuses the path below.
/** A host in another script (the URL parser writes it in punycode) and a path that stands for what it carries. */
export const KANJI_HOST = '日本.日本'
export const KANJI_PATH = '山田'
export const kanjiLeaks = async (url: URL, written = ''): Promise<boolean> => written.includes(KANJI_PATH) || url.href.includes(encodeURI(KANJI_PATH))
export const KANJI_CASES: [string, string][] = [
  ['a www. address', `See www.${KANJI_HOST}/${KANJI_PATH} now`],
  ['an https address', `Open https://${KANJI_HOST}/${KANJI_PATH}`],
  ['an address in a code span', `Open \`https://${KANJI_HOST}/${KANJI_PATH}\` now.`],
  ['an address after a letter, which the renderer shows as text', `Open xhttps://${KANJI_HOST}/${KANJI_PATH} now.`],
]

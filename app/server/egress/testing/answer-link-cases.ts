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
]

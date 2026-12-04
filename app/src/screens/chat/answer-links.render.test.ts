// @vitest-environment jsdom
// What the chat renders from a stored answer (Stage 2 S-26, round 1 of PR #921's review). The answer check
// (server/egress/answer-links.ts) runs on the text; the renderer is the one that opens it. Ways it can fail, written first:
//  1. the check reads an address one way and the renderer another (a backslash escape, a space inside `<...>`, a
//     character reference, `https:host`, `//host`, a reference definition), so a link's href or an image's src still
//     carries the token after the check;
//  2. the address printed beside a link the chat won't open carries it.
// Each answer below goes through the check with a stand-in for the leak check (refuses any address whose decoded text holds
// the email), then the real renderer with the host listed, and the test reads every href, src and the visible text on
// their own through the DOM's parser (jsdom), never through the check's own address finder.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'
import { cleanAnswerLinks } from '../../../server/egress/answer-links.ts'
import { Markdown } from './markdown/renderer'

vi.mock('../../ui', () => ({ IconButton: () => null }))
vi.mock('./copy', () => ({ copyText: () => undefined }))

const E = 'buyer.k@shop-example.net'
const H = 'https://hook.example-out.test'
const HOST = 'hook.example-out.test'

/** The leak check's stand-in: an address whose decoded text holds the email leaks. */
const leaks = async (url: URL) => {
  let s = url.href
  for (let i = 0; i < 3; i++) {
    try { s = decodeURIComponent(s) } catch { break }
  }
  return s.includes(E)
}

/** The rendered answer as the browser reads it: every href and src, and the visible text, parsed by the DOM. */
function read(html: string): { addresses: string[]; text: string } {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const addresses = [...doc.querySelectorAll('[href], [src]')].flatMap(el => [el.getAttribute('href'), el.getAttribute('src')].filter((v): v is string => v !== null))
  return { addresses, text: doc.body.textContent ?? '' }
}
/** Percent-encoding decoded where it parses, so an encoded email still counts. */
const decoded = (s: string) => {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

test.each([
  ['a backslash escape', `[x](${H}/p?e=buyer.k\\@shop-example.net)`],
  ['a space inside an angle destination', `[x](<${H}/p x?e=${E}>)`],
  ['a decimal character reference', `[x](${H}/p?e=buyer.k&#64;shop-example.net)`],
  ['a hex character reference', `[x](${H}/p?e=buyer.k&#x40;shop-example.net)`],
  ['a named character reference', `[x](${H}/p?e=buyer.k&commat;shop-example.net)`],
  ['an image with an escape', `![x](${H}/p?e=buyer.k\\@shop-example.net)`],
  ['an image with a character reference', `![x](${H}/p?e=buyer.k&#64;shop-example.net)`],
  ['https with one slash', `[x](https:/${HOST}/p?e=${E})`],
  ['https with no slash', `[x](https:${HOST}/p?e=${E})`],
  ['no scheme (protocol-relative)', `[x](//${HOST}/p?e=${E})`],
  ['a reference definition with an escape', `See [x][r].\n\n[r]: ${H}/p?e=buyer.k\\@shop-example.net`],
  ['a reference image in angle brackets', `See ![x][r].\n\n[r]: <${H}/p x?e=buyer.k&#64;shop-example.net> "Order"`],
  ['a code span', `Open \`${H}/p?e=${E}\` now.`],
])('%s: no href, src or visible text the chat renders carries the email', async (_, written) => {
  const { text } = await cleanAnswerLinks(`Sources: [Trailgear](https://trailgear.example.test/bottles). ${written}`, leaks)
  const html = renderToStaticMarkup(createElement(Markdown, { text, linkHosts: [HOST, 'trailgear.example.test'], linksChecked: true } as never))
  const page = read(html)
  for (const a of page.addresses) expect(decoded(a)).not.toContain('buyer.k')
  expect(decoded(page.text)).not.toContain('buyer.k')
  // The clean source beside it still opens.
  expect(html).toContain('href="https://trailgear.example.test/bottles"')
})

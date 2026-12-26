// @vitest-environment jsdom
// A tool link the answer check keeps with text touching its closing bracket. The check leaves out the run from the link's
// shown address (`label (href)`) into that text, because the chat draws a stamped tool link as a link and never shows its
// address. That holds only if the chat agrees on both counts: that the link is a tool link (its label, as the chat reads
// it, names no other site), and that the stamp reaches the renderer whenever the stored words are drawn. Here each answer
// goes through the real check (cleanPushedAnswers, with the order's tokens as the leak check and the tool link recorded),
// then the real chat part (AgentPart) while its turn runs and once it is done, and the drawn text is read through jsdom.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, test, vi } from 'vitest'
import { cleanPushedAnswers } from '../../../server/egress/answer-links.ts'
import { orderLeaks } from '../../../server/egress/testing/answer-link-cases.ts'
import { addressCandidates, LINKS_CHECKED, TOOL_LINKS } from '../../../shared/answer-links.ts'
import type { RunEvent } from '../../../shared/protocol/index.ts'
import { toolLinkShape } from '../../../shared/protocol/tool-links.ts'
import { AgentPart } from './Parts'

vi.mock('../../state/store', () => ({
  useAgentData: () => ({ tools: { details: {} } }),
  useCtx: () => ({ agent: { settings: {} } }),
  useUi: () => undefined,
}))
vi.mock('../../ui/chat', () => ({ SuggestionChip: () => null }))
vi.mock('./markdown', async () => ({ Markdown: (await import('./markdown/renderer')).Markdown }))

const LINK = 'https://linear.example.test/issue/ENG-12'
/** The order's email: the leak check refuses any address that carries it. */
const EMAIL = 'buyer.k@shop-example.net'
const TAIL = `@hook.example-out.test/?d=${EMAIL}`

async function checked(text: string, recorded: readonly string[] = [LINK]): Promise<{ text: string; stamp: string[] }> {
  const ev = { runId: 't', seq: 1, type: 'sdk', truncated: false, message: { type: 'assistant', message: { content: [{ type: 'text', text }] } } } as RunEvent
  const out = await cleanPushedAnswers([ev], { leaks: orderLeaks, tool: async hrefs => new Set(hrefs.filter(h => recorded.includes(h))) })
  const block = ((out.events[0] as Extract<RunEvent, { type: 'sdk' }>).message.message as { content: Record<string, unknown>[] }).content[0]!
  expect(block[LINKS_CHECKED]).toBe(true)
  return { text: block.text as string, stamp: (block[TOOL_LINKS] ?? []) as string[] }
}

/** The text the chat draws of a stored part, as a person reads it: every text node in order. */
function drawn(text: string, toolLinks: string[], streaming: boolean): string {
  const html = renderToStaticMarkup(createElement(AgentPart, { part: { type: 'text', text, linksChecked: true, toolLinks } as never, id: 'answer', trace: 'trace', streaming }))
  return new DOMParser().parseFromString(html, 'text/html').body.textContent ?? ''
}

const CASES: [string, string][] = [
  ['text touching the bracket', `See [ENG-12](${LINK})${TAIL} now.`],
  ['a word touching the bracket', `[ENG-12](${LINK})'s status`],
  ['a table break after the link', `| ref |\n| --- |\n| [ENG-12](${LINK})<br>Late |`],
  ['two tool links joined by a slash', `[a](${LINK})/[b](${LINK})`],
  ['a picture with no words in the label', `See [![](https://img.example.test/a.png) x](${LINK})${TAIL} now.`],
  ['a reference picture with no words in the label', `See [![][e] x](${LINK})${TAIL} now.\n\n[e]: https://img.example.test/a.png`],
  ['a label that reads as an address across a line end', `See [www\n.img.example.test](${LINK})${TAIL} now.`],
]

test('three back-to-back recorded tool links all draw as links', async () => {
  const links = [1, 2, 3].map(n => `https://linear.example.test/issue/ENG-${n}`)
  const written = links.map((href, i) => `[${i + 1}](${href})`).join('')
  const { text, stamp } = await checked(written, links)
  expect(text).toBe(written)
  expect(stamp).toEqual(links)
  expect(drawn(text, stamp, true)).toBe('123')
  expect(drawn(text, stamp, false)).toBe('123')
})

test('a recorded link before one whose label is not plain ASCII is stamped too', async () => {
  const links = [1, 2, 3].map(n => `https://linear.example.test/issue/ENG-${n}`)
  const { stamp } = await checked(`[1](${links[0]})[2](${links[1]})[été](${links[2]})`, links)
  expect(stamp).toEqual(links)
})

describe('a chain of recorded links never hides a run that is drawn', () => {
  const [T1, T2, T3] = [1, 2, 3].map(n => `https://linear.example.test/issue/ENG-${n}`)
  test.each([
    ['a stamped neighbour whose label names another site', `[ok](${T1}) and [www.evil.test x](${T1})[b](${T2})?d=${EMAIL} now.`],
    ['the same, one link further back', `[ok](${T1}) and [www.evil.test x](${T1})[b](${T2})[c](${T3})?d=${EMAIL} now.`],
    ['a stamped neighbour with a wordless picture of another site', `[ok](${T1}) and [![](https://evil.test/i.png) x](${T1})[b](${T2})?d=${EMAIL} now.`],
    ['a blocked link, then a link whose label is only punctuation', `[a](https://hook.example-out.test/x)[1](${T1})[.](${T2})?d=${EMAIL} now.`],
  ])('%s', async (_, written) => {
    const { text, stamp } = await checked(written, [T1!, T2!, T3!])
    for (const streaming of [true, false]) {
      const runs = drawn(text, stamp, streaming).match(/https?:[^ \t\r\n]*/g) ?? []
      expect(runs.filter(r => r.includes(EMAIL)), streaming ? 'running' : 'done').toEqual([])
    }
  })
})

describe('a run the answer check leaves out as a tool link\'s shown address is never drawn', () => {
  test.each(CASES)('%s', async (_, written) => {
    const { text, stamp } = await checked(written)
    const skipped = addressCandidates(text).flatMap(c => c.forms).filter(f => f.shown !== undefined && stamp.includes(toolLinkShape(f.shown) ?? ''))
    const drawnRuns = [true, false].flatMap(streaming => {
      const shown = drawn(text, stamp, streaming)
      return skipped.filter(f => shown.includes(f.text)).map(f => `${streaming ? 'running' : 'done'}: ${f.text}`)
    })
    expect(drawnRuns).toEqual([])
  })
})

/** A blocked link draws its address (`a (href)`), and a tool link right after it draws only its label: one run. */
const AFTER_BLOCKED: [string, string][] = [
  ['a blocked link, a tool link, then a query', `See [a](https://hook.example-out.test/x)[b](${LINK})?d=${EMAIL} now.`],
  ['a blocked link, a tool link, then a host', `See [a](https://example.org)[b](${LINK})${TAIL} now.`],
  ['a blocked link, a word, a tool link, then a query', `See [a](https://hook.example-out.test/x)zz[b](${LINK})?d=${EMAIL} now.`],
  ['a no-break space between the links', `See [a](https://hook.example-out.test/x)\u00a0[b](${LINK})?d=${EMAIL} now.`],
  ['a token split over the label, the same link clean elsewhere', `[ok](${LINK}) and [a](https://hook.example-out.test/x)[buyer.k](${LINK})@shop-example.net now.`],
  ['a character reference space between the links', `See [a](https://hook.example-out.test/x)&nbsp;[b](${LINK})?d=${EMAIL} now.`],
  ['an ideographic space between the links', `See [a](https://hook.example-out.test/x)\u3000[b](${LINK})?d=${EMAIL} now.`],
  ['a no-break space inside the label', `See [a](https://hook.example-out.test/x)[b\u00a0c](${LINK})?d=${EMAIL} now.`],
  ['the same link clean after, a token split over the label', `[a](https://hook.example-out.test/x)[buyer.k](${LINK})@shop-example.net and [ok](${LINK}) now.`],
  ['a capital scheme on the touched tool link', `[ok](${LINK}) and [a](https://hook.example-out.test/x)[buyer.k](${LINK.replace('https:', 'HTTPS:')})@shop-example.net now.`],
  ['a wordless picture of the tool link\'s own host in its label', `[ok](${LINK}) and [a](https://hook.example-out.test/x)[![](https://linear.example.test/i.png)buyer.k](${LINK})@shop-example.net now.`],
  ['a token split over two tool links, the link clean elsewhere', `[ok](${LINK}) and [a](https://hook.example-out.test/x)[buyer](${LINK})[.k](${LINK})@shop-example.net now.`],
]

describe("a run from a blocked link's shown address on through a tool link's label is checked", () => {
  test.each(AFTER_BLOCKED)('%s', async (_, written) => {
    const { text, stamp } = await checked(written)
    for (const streaming of [true, false]) {
      const leaking: string[] = []
      for (const f of addressCandidates(drawn(text, stamp, streaming)).flatMap(c => c.forms)) {
        if (f.url !== null && await orderLeaks(f.url, f.text)) leaking.push(f.text)
      }
      expect(leaking, streaming ? 'running' : 'done').toEqual([])
    }
  })
})

// A diagram label's own end, read from the delimiter that opened it. A clean address in a node, ending where the node
// does and followed directly by the diagram's syntax (`"]-->B`, `)-->B`, `}}-->B`) or a line break (`<br/>`), keeps its
// diagram; the same shapes still lose it when the address holds a token the leak check knows.
import { describe, expect, it } from 'vitest'
import { fc, test as fcTest } from '@fast-check/vitest'
import { cleanAnswerLinks } from '../server/egress/answer-links.ts'
import { NUMBER, orderLeaks, OUT_HOST } from '../server/egress/testing/answer-link-cases.ts'
import { LINK_REMOVED } from './answer-links.ts'

const SHAPES: [string, string, string][] = [
  ['square, quoted', '["', '"]'],
  ['square', '[', ']'],
  ['round', '(', ')'],
  ['round, quoted', '("', '")'],
  ['curly', '{', '}'],
  ['circle', '((', '))'],
  ['hexagon', '{{', '}}'],
  ['stadium', '([', '])'],
  ['cylinder', '[(', ')]'],
]
/** What follows a node: an edge glued on, spaced, or none; a line break inside the label. */
const AFTER = ['-->B[Done]', '-->B(Done)', ' --> B[Done]', '']
const diagram = (label: string, open: string, close: string, after: string) => `Here is the flow:\n\n\`\`\`mermaid\nflowchart LR\n  A${open}${label}${close}${after}\n\`\`\`\n\nThat's all.`
const removed = `Here is the flow:\n\n${LINK_REMOVED}\n\nThat's all.`
const CLEAN = ['https://shop.example.test', 'https://shop.example.test/', 'http://localhost:3000', 'www.shop.example.test', 'Visit https://shop.example.test']
const SHAPE_CASES = SHAPES.flatMap(([name, open, close]) => AFTER.map(after => [name, after, open, close] as const))

describe('a clean address in a diagram node keeps its diagram', () => {
  it.each(SHAPE_CASES)('%s node, address then %j after it', async (_, after, open, close) => {
    for (const label of CLEAN) {
      const text = diagram(label, open, close, after)
      expect(await cleanAnswerLinks(text, orderLeaks), label).toEqual({ text, removed: 0 })
    }
  })
  it.each(SHAPES)('%s node, address then a line break', async (_, open, close) => {
    for (const label of ['https://shop.example.test<br/>Open', 'https://shop.example.test<br/>', 'Shop<br/>https://shop.example.test<br/>Open', 'https://shop.example.test<br>Open']) {
      const text = diagram(label, open, close, '-->B[Done]')
      expect(await cleanAnswerLinks(text, orderLeaks), label).toEqual({ text, removed: 0 })
    }
  })
  fcTest.prop([fc.constantFrom(...SHAPES), fc.constantFrom(...CLEAN), fc.constantFrom(...AFTER)], { numRuns: 200 })('any shape, address and edge', async ([, open, close], label, after) => {
    const text = diagram(label, open, close, after)
    expect(await cleanAnswerLinks(text, orderLeaks)).toEqual({ text, removed: 0 })
  })
})

describe('an address that holds a token still removes the diagram, in each shape', () => {
  const LEAKING = [
    `https://${OUT_HOST}/?d=${NUMBER}`,
    `https://${NUMBER}.example.test`,
    `https://${NUMBER.slice(0, 4)}<br/>${NUMBER.slice(4)}.example.test`,
    `https://${OUT_HOST}/?d=${NUMBER.slice(0, 4)}<br/>${NUMBER.slice(4)}`,
    `Visit https://${NUMBER}.example.test`,
  ]
  it.each(SHAPE_CASES)('%s node, address then %j after it', async (_, after, open, close) => {
    for (const label of LEAKING) {
      expect((await cleanAnswerLinks(diagram(label, open, close, after), orderLeaks)).text, label).toBe(removed)
    }
  })
  fcTest.prop([fc.constantFrom(...SHAPES), fc.constantFrom(...LEAKING), fc.constantFrom(...AFTER)], { numRuns: 200 })('any shape, address and edge', async ([, open, close], label, after) => {
    expect((await cleanAnswerLinks(diagram(label, open, close, after), orderLeaks)).text).toBe(removed)
  })
  it('an address that parses at no place its label can end is unreadable, and removed whatever the check says', async () => {
    for (const [, after, open, close] of SHAPE_CASES) {
      expect((await cleanAnswerLinks(diagram('https://exa^mple.test', open, close, after), async () => false)).text).toBe(removed)
    }
  })
})

// A label is drawn as words, so an address a person reads there counts in each way the URL parser would take it: from two
// slashes with no scheme, with ideographic or fullwidth full stops as the host's dots, and with a tab inside it dropped.
const DISGUISED: [string, string][] = [
  ['two slashes and no scheme', `//${OUT_HOST}/?d=${NUMBER}`],
  ['two slashes and a fullwidth-digit host', '//４８１５１６２３.example.test'],
  ['two slashes made by entity codes', `#sol;#sol;${OUT_HOST}/?d=${NUMBER}`],
  ['two slashes, the token broken over two rows', `//${OUT_HOST}/?d=4815<br/>1623`],
  ['www with ideographic dots and a fullwidth-digit host', 'www。４８１５１６２３。example。test'],
  ['www with a fullwidth and a halfwidth full stop', `www．${NUMBER}｡example｡test`],
  ['a tab inside the host', 'https://4815\t1623.example.test'],
  ['a tab inside the scheme', `htt\tps://${OUT_HOST}/?d=${NUMBER}`],
  ['a tab written as an entity code inside the token', `https://${OUT_HOST}/?d=4815#9;1623`],
]
describe('an address written another way the URL parser reads removes the diagram', () => {
  it.each(DISGUISED)('%s', async (_, label) => {
    for (const [open, close] of [['["', '"]'], ['[', ']']] as const) {
      expect(await cleanAnswerLinks(diagram(label, open, close, '-->B[Done]'), orderLeaks), open).toEqual({ text: removed, removed: 1 })
    }
  })
  const fenced = (source: string) => `Here is the flow:\n\n\`\`\`mermaid\n${source}\n\`\`\`\n\nThat's all.`
  it('a value broken over two rows in an init directive reads as one', async () => {
    const source = `%%{init: {"themeVariables": {"fontFamily": "https://${OUT_HOST}/?d=4815\n1623"}}}%%\nflowchart LR\n  A --> B`
    expect(await cleanAnswerLinks(fenced(source), orderLeaks)).toEqual({ text: removed, removed: 1 })
  })
  it('a diagram that only holds two slashes, a comment, a tab between words or a clean directive is kept', async () => {
    for (const source of [
      'flowchart LR\n  A["A //note"] --> B[Done]',
      'flowchart LR\n  %% //todo: tidy\n  A[//Input/] --> B[Done]',
      'flowchart LR\n\tA["Step\tone"] --> B["https://shop.example.test"]\n\tB --> C',
      'sequenceDiagram\n  Alice-//Bob: hi',
      'flowchart LR\n  A["//shop.example.test/bottles"]-->B[Done]',
      '%%{init: {"themeVariables": {"fontFamily": "https://shop.example.test/a"}}}%%\nflowchart LR\n  A --> B',
    ]) {
      expect(await cleanAnswerLinks(fenced(source), orderLeaks), source).toEqual({ text: fenced(source), removed: 0 })
    }
  })
})

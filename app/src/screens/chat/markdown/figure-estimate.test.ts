// @vitest-environment jsdom
// The size a flowchart is given from its source (figure-estimate.ts) against what real Mermaid 12.3.0 and ELK lay out,
// drawn the way the diagram frame draws (`MERMAID_CONFIG`, 14px), under jsdom with layout stubs that measure as the
// browser does: a line of label text 18 px tall (the cold-open motion run's drawn card says so), further lines 1.1em,
// 7 px a character, and each shape its own drawn size. What the figure spans is read back from where Mermaid put its
// nodes and link labels, plus its padding. Ways it can fail, written first:
//  1. a spacing, padding or line step of Mermaid's differs from the estimate's, so a box held while drawing is the wrong
//     height and the rows under it move when the figure lands;
//  2. the estimate reads a statement (a link's label, `&`, a loop, a direction) as a different shape of graph;
//  3. a Mermaid upgrade changes its layout (this test then fails on its fixed cases);
//  4. a source it can't read gets a made-up size instead of none (the card's fixed box then stays).
import { fc } from '@fast-check/vitest'
import { beforeAll, describe, expect, it } from 'vitest'
import { runs } from '../../../../shared/testing/prop-runs'
import { MERMAID_CONFIG } from './diagram-theme'
import { estimateFigureSize } from './figure-estimate'

type Mermaid = typeof import('mermaid').default
let mermaid: Mermaid
interface Box { x: number; y: number; width: number; height: number }

const n = (el: Element, name: string) => Number(el.getAttribute(name) ?? 0)
const spanOf = (xs: number[], ys: number[]): Box => ({ x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) })
/** A text's box: its lines (Mermaid's row tspans) 7 px a character, 18 px for the first line and 1.1em each after. */
function textBox(el: Element): Box {
  const rows = [...el.querySelectorAll('tspan.text-outer-tspan')].map(r => r.textContent ?? '')
  const lines = rows.length > 0 ? rows : [el.textContent ?? '']
  return { x: 0, y: 0, width: Math.max(...lines.map(l => l.length * 7)), height: 18 + (lines.length - 1) * 15.4 }
}
/** A shape's own box, from its attributes; null for one this can't read. */
function shapeBox(el: Element): Box | null {
  if (el.tagName === 'rect' && el.hasAttribute('width')) return { x: n(el, 'x'), y: n(el, 'y'), width: n(el, 'width'), height: n(el, 'height') }
  if (el.tagName === 'circle') return { x: -n(el, 'r'), y: -n(el, 'r'), width: 2 * n(el, 'r'), height: 2 * n(el, 'r') }
  if (el.tagName === 'polygon') {
    const p = (el.getAttribute('points') ?? '').trim().split(/[\s,]+/).map(Number)
    return spanOf(p.filter((_, i) => i % 2 === 0), p.filter((_, i) => i % 2 === 1))
  }
  return null
}

beforeAll(async () => {
  const svg = window.SVGElement.prototype as unknown as Record<string, unknown>
  const box = function (this: Element) {
    const shape = shapeBox(this) ?? (() => {
      const inner = this.querySelector(':scope > .label-container, :scope > polygon, :scope > circle')
      return inner ? shapeBox(inner) : null
    })()
    const text = this.tagName === 'text' || this.tagName === 'tspan' ? this : this.querySelector('text')
    const b = shape ?? (text ? textBox(text) : { x: 0, y: 0, width: 0, height: 0 })
    return { ...b, top: b.y, left: b.x, right: b.x + b.width, bottom: b.y + b.height }
  }
  svg.getBBox = box
  window.Element.prototype.getBoundingClientRect = box as unknown as () => DOMRect
  svg.getComputedTextLength = function (this: Element) { return (this.textContent ?? '').length * 7 }
  svg.getTotalLength = () => 100
  svg.getPointAtLength = () => ({ x: 0, y: 0 })
  svg.createSVGPoint = () => ({ x: 0, y: 0, matrixTransform() { return this } })
  mermaid = (await import('mermaid')).default
}, 60_000)

const translate = (el: Element | null) => /translate\(([-\d.e]+),\s*([-\d.e]+)\)/.exec(el?.getAttribute('transform') ?? '')?.slice(1).map(Number) ?? [0, 0]
let figures = 0
/** The figure's height as Mermaid lays it out: from the top of its highest node or link label to the bottom of its lowest, padded. */
async function drawnHeight(source: string): Promise<number> {
  mermaid.initialize({ ...MERMAID_CONFIG, fontFamily: 'Geist', themeVariables: { fontSize: '14px' } })
  const { svg } = await mermaid.render(`est${figures++}`, source)
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml')
  const ys: number[] = []
  for (const g of doc.querySelectorAll('g.node, g.edgeLabel')) {
    const label = g.classList.contains('edgeLabel')
    const shape = g.querySelector(label ? 'rect.background' : ':scope > .label-container, :scope > polygon, :scope > circle')
    const b = shape && shapeBox(shape)
    if (!b) throw new Error(`no box for ${g.outerHTML.slice(0, 120)}`)
    // A shape may carry its own offset (a diamond's polygon does).
    const y = translate(g)[1]! + translate(label ? g.querySelector('g.label') : shape)[1]! + b.y
    ys.push(y, y + b.height)
  }
  return Math.max(...ys) - Math.min(...ys) + 2 * FIGURE_PAD
}
const FIGURE_PAD = 8
const height = (source: string) => estimateFigureSize(source)?.h

describe('a flowchart\'s size from its source', () => {
  it.each([
    ['the cold-open run\'s diagram', 'flowchart LR\n  A[Asked] --> B[Approved] --> C[Refunded]'],
    ['a chain down', 'flowchart TD\n  A[Asked] --> B[Approved] --> C[Refunded]'],
    ['graph, no direction', 'graph\n  A-->B'],
    ['bottom to top', 'flowchart BT\n  A --> B'],
    ['right to left, a fork', 'flowchart RL\n  A --> B\n  A --> C'],
    ['a fork across', 'flowchart LR\n  A[Asked] --> B[Approved]\n  A --> C[Two]'],
    ['a diamond of links', 'flowchart TD\n  A --> B\n  A --> C\n  B --> D\n  C --> D'],
    ['two nodes into one', 'flowchart TD\n  A & B --> C'],
    ['a loop', 'flowchart TD\n  A --> B --> C\n  C --> A'],
    ['a link past a layer, down', 'flowchart TD\n  A --> B --> C --> D\n  A --> D'],
    ['a link past a layer, across', 'flowchart LR\n  A --> B --> C\n  A --> C'],
    ['a link label, down', 'flowchart TD\n  A[Asked] -->|yes| B[Approved]'],
    ['a link label, across', 'flowchart LR\n  A[Asked] -->|yes| B[Approved]'],
    ['an inline link label', 'flowchart TD\n  A -- yes --> B'],
    ['link labels of two lines', 'flowchart TD\n  A -->|one| B\n  A -->|two lines<br>here| C'],
    ['a label of two lines', 'flowchart LR\n  A[a line<br>two] --> B'],
    ['a label that wraps', 'flowchart LR\n  A[Customer asks for a refund on the order] --> B'],
    ['a quoted label', 'flowchart TD\n  A["Paid (in full)"] --> B'],
    ['a decision and an end', 'flowchart TD\n  A{Is it ok?} --> B((Done))'],
    ['semicolons, a class and a style', 'graph TD;\n  A-->B;\n  B-->C:::warn;\n  classDef warn stroke-width:3px;\n  style A stroke-width:2px'],
  ])('%s: Mermaid\'s height, within a pixel', async (_, source) => {
    // Within a pixel: ELK places a link passing through a layer half a pixel off its spacing.
    expect(Math.abs(height(source)! - await drawnHeight(source))).toBeLessThanOrEqual(1)
  })

  it('reads the cold-open run\'s diagram as its drawn card does: 58 px, its card 116', () => {
    expect(height('flowchart LR\n  A[Asked] --> B[Approved] --> C[Refunded]')).toBe(58)
  })

  it.each([
    ['another diagram type', 'classDiagram\n  A <|-- B'],
    ['a sequence with a loop', 'sequenceDiagram\n  A->>B: hi\n  loop Daily\n    B->>A: x\n  end'],
    ['a pie with a config block', '%%{init: {"pie": {"legendPosition": "top"}}}%%\npie\n  "A" : 1'],
    ['a subgraph', 'flowchart TD\n  subgraph S\n    A --> B\n  end'],
    ['a statement it can\'t read', 'flowchart TD\n  A --> B --> '],
    ['a label never closed', 'flowchart TD\n  A[open --> B'],
    ['nothing but the header', 'flowchart TD'],
  ])('gives no size for %s', (_, source) => {
    expect(estimateFigureSize(source)).toBeUndefined()
  })

  // Trees of up to seven nodes drawn down (a chain, a fork, a decision's two ways: the shapes an answer draws most), each
  // node branching at most two ways and its links all labelled or none. Each label fits a line or wraps as Mermaid wraps.
  // Across (LR), a fork that forks again is placed by ELK in ways this doesn't follow: docs/features/chats.md's gap.
  const WORDS = ['Ask', 'Check stock', 'Refund', 'Tell the customer', 'Approve the refund in full', 'Done']
  const node = fc.record({ label: fc.constantFrom(...WORDS), parent: fc.nat(), link: fc.option(fc.constantFrom('yes', 'no', 'then refund'), { nil: undefined }) })
  const tree = fc.record({ direction: fc.constantFrom('TD', 'TB', 'BT'), nodes: fc.array(node, { minLength: 2, maxLength: 7 }) }).map(({ direction, nodes }) => {
    const children = nodes.map(() => 0)
    const links = nodes.slice(1).map(({ parent }, i) => {
      // Its parent: one of the nodes before it with room for another link.
      const open = nodes.slice(0, i + 1).map((_, k) => k).filter(k => children[k]! < 2)
      const from = open[parent % open.length]!
      children[from]!++
      const label = nodes[from]!.link
      return `  N${from} -->${label ? `|${label}|` : ''} N${i + 1}`
    })
    return [`flowchart ${direction}`, ...nodes.map(({ label }, i) => `  N${i}[${label}]`), ...links].join('\n')
  })

  it('any tree drawn down, branching at most two ways: Mermaid\'s height, within a pixel', async () => {
    await fc.assert(fc.asyncProperty(tree, async source => {
      expect(Math.abs(height(source)! - await drawnHeight(source))).toBeLessThanOrEqual(1)
    }), { numRuns: runs('default') })
  }, 60_000)
})

/** The figure's size as Mermaid sets it (its viewBox's width and height, which tidySvg gives the svg), under the stubs above. */
async function drawnSize(source: string): Promise<{ w: number; h: number }> {
  mermaid.initialize({ ...MERMAID_CONFIG, fontFamily: 'Geist', themeVariables: { fontSize: '14px' } })
  const { svg } = await mermaid.render(`est${figures++}`, source)
  const [, , w, h] = (/viewBox="([^"]*)"/.exec(svg)?.[1] ?? '').split(/\s+/).map(Number)
  return { w: w!, h: h! }
}

describe('a pie\'s and a sequence diagram\'s size from its source', () => {
  it.each([
    ['a pie', 'pie\n  "Shopify" : 60\n  "Amazon" : 40'],
    ['a pie with a title', 'pie title Sales by channel\n  "Shopify" : 60\n  "Amazon" : 40'],
    ['a pie with its numbers', 'pie showData\n  title Sales\n  "Shopify" : 60.5\n  "Wholesale orders" : 40'],
    ['a pie with a long title', 'pie title A title much wider than the chart under it, so the figure widens to fit it all\n  "A" : 1'],
    ['one message', 'sequenceDiagram\n  A->>B: hi'],
    ['participants only', 'sequenceDiagram\n  participant A\n  participant B'],
    ['messages there and back', 'sequenceDiagram\n  participant Shop\n  participant Bank\n  Shop->>Bank: charge\n  Bank-->>Shop: paid\n  Shop-)Bank: async\n  Shop-xBank: cross'],
    ['lines in a message', 'sequenceDiagram\n  A->>B: hi<br>two<br>three'],
    ['a message to itself', 'sequenceDiagram\n  A->>A: check'],
    ['notes over and beside', 'sequenceDiagram\n  A->>B: hi\n  Note over A,B: a note\n  Note right of B: two<br>lines'],
    ['a note on the left', 'sequenceDiagram\n  A->>B: hi\n  Note left of A: n'],
    ['numbers and activations', 'sequenceDiagram\n  autonumber\n  A->>+B: hi\n  activate A\n  B-->>-A: x\n  deactivate A'],
    ['a title and an actor', 'sequenceDiagram\n  title Refunds\n  actor U as Customer\n  U->>B: hi'],
    ['a long label', 'sequenceDiagram\n  participant A as Alice the shop owner here today\n  A->>B: hi'],
    ['a wide message', 'sequenceDiagram\n  A->>B: a much longer message that is wide'],
    ['a wide message back', 'sequenceDiagram\n  A->>B: x\n  B->>A: a much longer message that is wide'],
    ['a wide message past an actor', 'sequenceDiagram\n  A->>C: a message that spans two gaps and is wider than both of them\n  A->>B: x\n  B->>C: y'],
    ['five actors', 'sequenceDiagram\n  A->>B: x\n  B->>C: y\n  C->>D: z\n  D->>E: w'],
  ])('%s: Mermaid\'s size, within a pixel', async (_, source) => {
    const drawn = await drawnSize(source)
    const est = estimateFigureSize(source)!
    expect(Math.abs(est.h - drawn.h), `height ${est.h} for ${drawn.h}`).toBeLessThanOrEqual(1)
    expect(Math.abs(est.w - drawn.w), `width ${est.w} for ${drawn.w}`).toBeLessThanOrEqual(1)
  })
})

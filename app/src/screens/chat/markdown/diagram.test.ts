// Mermaid diagrams in an answer. Ways they could break, written first: a text with no diagram loads Mermaid (the weight
// leaks into every chat: engine test); a fence is not seen as a diagram (```mermaid, ~~~mermaid) or a lookalike is
// (```mermaidx); a diagram takes a code block's number; a half-written fence draws or errors mid-stream; a diagram that
// can't be drawn shows nothing instead of its source; Mermaid runs with a looser mode than strict, or with HTML labels; a
// token is missing and the colours come out wrong without a word.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { Markdown } from './renderer'
import { rehypeNumberBlocks } from './plugins'
import { DRAWING_BOX_PX, DiagramCard, MIN_FIGURE_SCALE, figureBoxStyle } from './diagram'
import { figureSizeOf } from './figure-cache'
import { MERMAID_CONFIG, readTheme } from './diagram-theme'
import { endsInOpenFence } from './policy'

vi.mock('../../../ui', () => ({ IconButton: ({ label }: { label: string }) => `<button aria-label="${label}"></button>` }))
vi.mock('../copy', () => ({ copyText: () => undefined }))

const render = (text: string, live = false) => renderToStaticMarkup(createElement(Markdown, { text, live }))
const FLOW = 'flowchart LR\n  A[Start] --> B[End]'
const fence = (lang: string, body = FLOW, mark = '```') => `${mark}${lang}\n${body}\n${mark}`
const diagrams = (html: string) => [...html.matchAll(/data-md-diagram/g)].length
const codeBlocks = (html: string) => [...html.matchAll(/data-md-code/g)].length

describe('endsInOpenFence', () => {
  it.each([
    ['```mermaid\nflowchart LR', true],
    ['```mermaid\nflowchart LR\n```', false],
    ['```mermaid\nflowchart LR\n```\n\nand then', false],
    ['~~~mermaid\nflowchart LR', true],
    ['~~~mermaid\nflowchart LR\n~~~', false],
    // A closing fence is as long as the opening one, and of the same mark.
    ['````mermaid\nx\n```', true],
    ['````mermaid\nx\n````', false],
    ['```mermaid\nx\n~~~', true],
    // A closing fence holds no text after it.
    ['```mermaid\nx\n``` y', true],
    ['> ```mermaid\n> flowchart LR', true],
    ['no fence at all', false],
    ['', false],
    // Two blocks: the second is the open one.
    [`${fence('sql', 'select 1')}\n\n\`\`\`mermaid\nflow`, true],
  ])('%j -> %s', (text, open) => expect(endsInOpenFence(text)).toBe(open))
})

describe('a mermaid fence is a diagram', () => {
  it.each([['```', 'mermaid'], ['~~~', 'mermaid'], ['```', 'mermaid title="x"']])('%s%s', (mark, lang) => {
    const html = render(`before\n\n${fence(lang, FLOW, mark)}\n\nafter`)
    expect(diagrams(html)).toBe(1)
    expect(codeBlocks(html)).toBe(0)
    // Until Mermaid has drawn it (it loads on first use, in the browser), a quiet line, not the source.
    expect(html).toContain('Drawing diagram')
    expect(html).not.toContain('flowchart LR')
  })

  it('other fences stay code blocks, whatever their name looks like', () => {
    for (const lang of ['', 'sql', 'mermaidx', 'xmermaid', 'mermaid-js']) {
      const html = render(fence(lang, 'select 1'))
      expect(diagrams(html), lang).toBe(0)
      expect(codeBlocks(html), lang).toBe(1)
    }
  })

  it('a diagram is numbered apart from the code blocks around it', () => {
    const html = render([fence('sql', 'select 1'), fence('mermaid'), fence('sql', 'select 2')].join('\n\n'))
    expect(html).toContain('Code block 1, sql')
    expect(html).toContain('Code block 2, sql')
    expect(html).not.toContain('Code block 3')
  })

  it('goes on from the diagrams of the chat\'s earlier texts', () => {
    const number = (diagramsBefore?: number) => {
      const tree = { type: 'root', children: [
        { type: 'element', tagName: 'pre', children: [{ type: 'element', tagName: 'code', properties: { className: ['language-mermaid'] } }] },
        { type: 'element', tagName: 'pre', children: [{ type: 'element', tagName: 'code', properties: { className: ['language-sql'] } }] },
        { type: 'element', tagName: 'pre', children: [{ type: 'element', tagName: 'code', properties: { className: ['language-mermaid'] } }] },
      ] }
      rehypeNumberBlocks(diagramsBefore === undefined ? undefined : { diagramsBefore })(tree)
      return tree.children.map(c => (c as { properties?: { dataMdN?: number } }).properties?.dataMdN)
    }
    expect(number()).toEqual([1, 1, 2])
    // The diagrams are 3 and 4; the code block keeps its own count.
    expect(number(2)).toEqual([3, 1, 4])
  })

  it('every diagram of a text is one (each gets its own)', () => {
    expect(diagrams(render([fence('mermaid'), fence('mermaid')].join('\n\n')))).toBe(2)
  })

  it('a diagram in a quote or list is still one', () => {
    expect(diagrams(render(`> ${'```mermaid'}\n> ${FLOW.split('\n').join('\n> ')}\n> \`\`\``))).toBe(1)
  })

  it('while the fence is open and the text is live, it is the quiet line, and no source or error shows', () => {
    const html = render('Here:\n\n```mermaid\nflowchart LR\n  A[Sta', true)
    expect(html).toContain('Drawing diagram')
    expect(html).not.toMatch(/Couldn.t draw|A\[Sta/)
  })
})

describe('the card for each state', () => {
  const card = (view: Parameters<typeof DiagramCard>[0]['view']) => renderToStaticMarkup(createElement(DiagramCard, { n: 2, source: FLOW, view }))

  it('drawing: the quiet line, marked busy', () => {
    const html = card({ kind: 'drawing' })
    expect(html).toContain('data-state="drawing"')
    expect(html).toContain('aria-busy="true"')
  })

  it('failed: a note, and the source as a plain code block', () => {
    const html = card({ kind: 'failed' })
    expect(html).toContain('data-state="failed"')
    expect(html).toContain('Couldn&#x27;t draw this diagram.')
    expect(html).toContain('data-md-code')
    expect(html).toContain('flowchart LR')
    expect(html).toContain('Diagram 2 source')
  })

  it('ready: the figure inside a named, keyboard-scrollable region in a bordered card, with Show source and Copy', () => {
    const html = card({ kind: 'ready', svg: '<svg role="img" aria-label="Diagram 2"></svg>' })
    expect(html).toContain('data-state="ready"')
    expect(html).toContain('<svg role="img" aria-label="Diagram 2"></svg>')
    expect(html).toMatch(/role="region" aria-label="Diagram 2" tabindex="0"[^>]*overflow-x-auto/)
    expect(html).toContain('border border-border')
    expect(html).toContain('Show diagram 2 source')
    expect(html).toContain('Copy diagram 2 source')
    // The source stays folded until asked for.
    expect(html).not.toContain('flowchart LR')
  })
})

describe('the inline figure fits the card', () => {
  const sized = (w: number) => `<svg viewBox="0 0 ${w} 300" width="${w}" height="300" role="img"></svg>`
  const card = (w: number) => renderToStaticMarkup(createElement(DiagramCard, { n: 1, source: FLOW, view: { kind: 'ready', svg: sized(w) } }))

  it('is as wide as the figure but never wider than the card, and never under 70% of its width', () => {
    expect(MIN_FIGURE_SCALE).toBe(0.7)
    // Narrow: natural size (the card is wider than 400px, so min() picks 400px).
    expect(figureBoxStyle(sized(400))).toEqual({ width: 'min(100%, 400px)', minWidth: '280px' })
    // Slightly wide: the card's width wins in min(); the floor (490px) is below any card of 588px.
    expect(figureBoxStyle(sized(700))).toEqual({ width: 'min(100%, 700px)', minWidth: '490px' })
    // Very wide: the floor (840px) is above the card, so the region scrolls for the rest.
    expect(figureBoxStyle(sized(1200))).toEqual({ width: 'min(100%, 1200px)', minWidth: '840px' })
    // No width of its own: left at the browser's size (w-fit), never stretched across the card.
    expect(figureBoxStyle('<svg role="img"></svg>')).toBeUndefined()
    expect(/<div data-diagram-figure[^>]*>/.exec(renderToStaticMarkup(createElement(DiagramCard, { n: 1, source: FLOW, view: { kind: 'ready', svg: '<svg role="img"></svg>' } })))?.[0]).toMatch(/class="figure-box mx-auto w-fit"(?![^>]*style=)/)
  })

  it('puts those widths on the figure box, and makes the svg fill it', () => {
    const html = card(700)
    const box = /<div data-diagram-figure[^>]*>/.exec(html)?.[0] ?? ''
    expect(box).toContain('width:min(100%, 700px)')
    expect(box).toContain('min-width:490px')
    expect(box).toContain('figure-box')
    expect(box).toContain('[&amp;&gt;svg]:w-full')
    expect(box).toContain('[&amp;&gt;svg]:h-auto')
    expect(html).toMatch(/aria-label="Diagram 1" tabindex="0"[^>]*overflow-x-auto/)
  })
})

describe('a figure drawing holds its box, so the rows under it hardly move when it lands', () => {
  const drawing = (size?: { w: number; h: number }) => renderToStaticMarkup(createElement(DiagramCard, { n: 1, source: FLOW, view: { kind: 'drawing', size } }))
  const ready = (w: number, h: number) => renderToStaticMarkup(createElement(DiagramCard, { n: 1, source: FLOW, view: { kind: 'ready', svg: `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img"></svg>` } }))
  const tag = (html: string, attr: string) => new RegExp(`<div ${attr}[^>]*>`).exec(html)?.[0] ?? ''

  it("reads a drawn figure's natural size from its root, and nothing without both numbers", () => {
    expect(figureSizeOf('<svg viewBox="0 0 640 300" width="640" height="300" role="img"><rect width="5" height="9"/></svg>')).toEqual({ w: 640, h: 300 })
    expect(figureSizeOf('<svg width="640" role="img"><rect height="9"/></svg>')).toBeUndefined()
    expect(figureSizeOf('<svg role="img"></svg>')).toBeUndefined()
  })

  it('a figure of known size reserves the drawn card: the same header row and its box at its width and aspect ratio', () => {
    const html = drawing({ w: 700, h: 350 })
    expect(html).toContain('Drawing diagram…')
    expect(html).toContain('data-state="drawing"')
    const box = tag(html, 'data-diagram-reserved')
    expect(box).toContain('width:min(100%, 700px)')
    expect(box).toContain('min-width:490px')
    expect(box).toContain('aspect-ratio:700 / 350')
    // It holds an empty figure of that size, as the drawn card does, so the answer's column widens to it the same way.
    expect(html).toContain('<svg aria-hidden="true" width="700" height="350" viewBox="0 0 700 350"></svg>')
    // The header and the figure's region take the drawn card's classes, so the two are one height at any column width.
    const header = 'class="flex items-center justify-between gap-2 py-1.5 pr-1.5 pl-4"'
    expect(html).toContain(header)
    expect(ready(700, 350)).toContain(header)
    expect(html).toContain('class="min-w-0 overflow-x-auto px-4 pb-4"')
    expect(ready(700, 350)).toMatch(/aria-label="Diagram 1" tabindex="0" class="min-w-0 overflow-x-auto px-4 pb-4"/)
    // The spacer stands for the drawn card's buttons (icon-sm is size-7).
    expect(html).toContain('<span aria-hidden="true" class="size-7"></span>')
  })

  it('a figure never drawn in this tab reserves the default box', () => {
    expect(DRAWING_BOX_PX).toBe(150)
    const html = drawing()
    expect(tag(html, 'data-md-diagram')).toContain(`height:${DRAWING_BOX_PX}px`)
    expect(html).not.toContain('data-diagram-reserved')
  })

  it('a flowchart never drawn in this browser reserves the size its source gives; another diagram the default box', () => {
    // FLOW, two box nodes side by side: 2 x 152 + 40 + 16 wide, 42 + 16 tall (figure-estimate.test.ts holds it to Mermaid).
    expect(tag(render(fence('mermaid')), 'data-diagram-reserved')).toContain('aspect-ratio:360 / 58')
    const other = render(fence('mermaid', 'sequenceDiagram\n  A->>B: hi'))
    expect(tag(other, 'data-md-diagram')).toContain(`height:${DRAWING_BOX_PX}px`)
  })
})

describe('Mermaid is set up for untrusted text', () => {
  it('uses the strict level, no HTML labels, no scanning of the page, and no error figure of its own', () => {
    expect(MERMAID_CONFIG).toMatchObject({ securityLevel: 'strict', htmlLabels: false, startOnLoad: false, suppressErrorRendering: true })
  })
})

describe('the theme comes from the tokens', () => {
  // The values are stand-ins: the conversion to a colour Mermaid can read is the browser's (simpleColor), left out here.
  const tokens: Record<string, string> = {
    '--card': 'card-value', '--foreground': 'ink-value', '--foreground-3': 'line-value', '--fill': 'fill-value', '--fill-hover': 'hover-value',
    '--muted': 'muted-value', '--border-strong': 'edge-value', '--brand-tint': 'tint-value', '--font-sans': ' Geist, sans-serif ',
    '--chart-1': 'c1', '--chart-2': 'c2', '--chart-3': 'c3', '--chart-4': 'c4', '--chart-5': 'c5',
  }
  const read = (name: string) => tokens[name] ?? ''

  it('maps role tokens to Mermaid variables, with the font and the mode', () => {
    const t = readTheme(read, true, c => c)
    expect(t.dark).toBe(true)
    expect(t.fontFamily).toBe('Geist, sans-serif')
    expect(t.themeVariables).toMatchObject({
      darkMode: true, background: 'card-value', textColor: 'ink-value', lineColor: 'line-value', primaryColor: 'fill-value',
      nodeBorder: 'edge-value', secondaryColor: 'hover-value', clusterBkg: 'muted-value',
    })
  })

  it('gives pie slices and chart series the chart tokens, in order, so neighbours never share a colour (S-02)', () => {
    const t = readTheme(read, false, c => c)
    const pies = Array.from({ length: 12 }, (_, i) => t.themeVariables[`pie${i + 1}`])
    expect(pies).toEqual(['c1', 'c2', 'c3', 'c4', 'c5', 'c1', 'c2', 'c3', 'c4', 'c5', 'c1', 'c2'])
    for (let i = 1; i < pies.length; i++) expect(pies[i], `pie${i + 1}`).not.toBe(pies[i - 1])
    expect(t.themeVariables).toMatchObject({
      pieSectionTextColor: 'card-value', pieStrokeColor: 'card-value', pieOuterStrokeColor: 'edge-value', pieTitleTextColor: 'ink-value',
      pieLegendTextColor: 'ink-value', pieOpacity: '1',
    })
    expect(t.themeVariables.xyChart).toEqual({ plotColorPalette: 'c1,c2,c3,c4,c5', backgroundColor: 'card-value', titleColor: 'ink-value',
      dataLabelColor: 'ink-value', legendTextColor: 'ink-value',
      xAxisLabelColor: 'ink-value', xAxisTitleColor: 'ink-value', xAxisTickColor: 'line-value', xAxisLineColor: 'line-value',
      yAxisLabelColor: 'ink-value', yAxisTitleColor: 'ink-value', yAxisTickColor: 'line-value', yAxisLineColor: 'line-value' })
  })

  it('fails loud on a chart token the page does not set', () => {
    expect(() => readTheme(name => (name === '--chart-3' ? '' : read(name)), false, c => c)).toThrow('--chart-3 is not set')
  })

  it('fails loud on a token the page does not set', () => {
    expect(() => readTheme(name => (name === '--fill' ? '' : read(name)), false, c => c)).toThrow('--fill is not set')
  })
})

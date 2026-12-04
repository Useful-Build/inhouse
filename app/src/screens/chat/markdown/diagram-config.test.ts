// @vitest-environment jsdom
// The config lock, against the real Mermaid (parsing only: drawing needs a browser's layout). Ways it could break, written
// first: a diagram's own `%%{init}%%` or frontmatter turns HTML labels back on (its text then comes as HTML in a
// foreignObject), or sets the theme, its CSS (an address in `themeCSS`), fonts, the look, the layout or absolute marker
// addresses; or what one diagram sets stays in force for the next.
import { describe, expect, it } from 'vitest'
import { MERMAID_CONFIG } from './diagram-theme'

const INIT = '%%{init: {"htmlLabels": true, "flowchart": {"htmlLabels": true}, "theme": "dark", "themeCSS": ".node rect { background: url(/x) }", "themeVariables": {"fontSize": "40px"}, "fontFamily": "x", "altFontFamily": "y", "look": "handDrawn", "layout": "dagre", "arrowMarkerAbsolute": true, "darkMode": true, "dompurifyConfig": {"ADD_TAGS": ["img"], "FORBID_ATTR": []}}}%%'
const FRONTMATTER = ['---', 'config:', '  htmlLabels: true', '  theme: dark', '  themeCSS: ".a { background: image-set(\\"/x\\" 1x) }"', '  look: handDrawn', '  dompurifyConfig:', '    ADD_TAGS: [img]', '    FORBID_TAGS: []', '---'].join('\n')

describe('a diagram cannot change the locked config', () => {
  it.each([
    ['an init directive', `${INIT}\nflowchart LR\n  A --> B`],
    ['frontmatter', `${FRONTMATTER}\nstateDiagram-v2\n  [*] --> A`],
  ])('%s', async (_, source) => {
    const mermaid = (await import('mermaid')).default
    mermaid.initialize({ ...MERMAID_CONFIG, themeVariables: { fontSize: '13px' } })
    // `parse` sets the config the way `render` does (processAndSetConfigs), and leaves it in force for a look.
    await mermaid.parse(source)
    const c = mermaid.mermaidAPI.getConfig()
    expect(c.htmlLabels).toBe(false)
    expect(c.flowchart?.htmlLabels).toBeUndefined()
    expect(c.theme).toBe('base')
    expect(c.themeCSS).toBe(MERMAID_CONFIG.themeCSS)
    expect(c.themeVariables?.fontSize).toBe('13px')
    expect(c.fontFamily).not.toBe('x')
    expect(c.altFontFamily).not.toBe('y')
    expect(c.look).not.toBe('handDrawn')
    expect(c.layout).not.toBe('dagre')
    expect(c.arrowMarkerAbsolute).toBe(false)
    expect(c.darkMode).not.toBe(true)
    expect(c.securityLevel).toBe('strict')
    expect(c.dompurifyConfig).toEqual(MERMAID_CONFIG.dompurifyConfig)
  })
})

describe("Mermaid's sanitizer keeps no tag that loads something and no style in a label", () => {
  // Review round 2: a backstop behind checkSource. Mermaid's default lets `<br style=...>`, `<img>` and `<svg>` through.
  it('strips a <br> style, an image and an svg from a flowchart label, even when the diagram asks to keep them', async () => {
    const mermaid = (await import('mermaid')).default
    mermaid.initialize({ ...MERMAID_CONFIG })
    const source = `${FRONTMATTER}\nflowchart LR\n  A["x<br style='font-weight:bold'>y<img src=/x><svg><use href=/u></use></svg><video src=/v></video>"] --> B`
    const diagram = await mermaid.mermaidAPI.getDiagramFromText(source)
    const text = (diagram.db as unknown as { getVertices: () => Map<string, { text: string }> }).getVertices().get('A')!.text
    expect(text).toBe('x<br>y')
  })

  // Review round 3: what DOMPurify's defaults still keep that can load something.
  it('strips table backgrounds, image inputs, tracks and pictures from a label', async () => {
    const mermaid = (await import('mermaid')).default
    mermaid.initialize({ ...MERMAID_CONFIG })
    const source = `flowchart LR\n  A["x<table background=/t><tr><td background=/d>c</td></tr></table><input type=image src=/i><track src=/k><picture><source srcset=/p></picture>y"] --> B`
    const diagram = await mermaid.mermaidAPI.getDiagramFromText(source)
    const text = (diagram.db as unknown as { getVertices: () => Map<string, { text: string }> }).getVertices().get('A')!.text
    expect(text).not.toMatch(/background|src|<input|<track|<picture|<table|<td/i)
  })
})

describe("Mermaid's sanitizer keeps only the formatting tags a label needs, with no attributes", () => {
  // Review round 3: an allowlist, so a tag or attribute nobody listed (a link, a form control, a class or title, a
  // custom element) can't come through the way the forbid list let it.
  it('keeps br, p, span, strong, em, b, i, sub, sup and code; drops every other tag (keeping its text) and every attribute', async () => {
    const mermaid = (await import('mermaid')).default
    mermaid.initialize({ ...MERMAID_CONFIG })
    const label = [
      'x<br>', '<p class="c">p</p>', '<span title="t" id="s">s</span>', '<strong>st</strong><em>em</em><b>b</b><i>i</i>',
      '<sub>1</sub><sup>2</sup><code>c</code>', '<a href="/a">a</a>', '<u>u</u>', '<font face="serif">f</font>', '<my-el>m</my-el>', '<dialog open>d</dialog>y',
    ].join('')
    const diagram = await mermaid.mermaidAPI.getDiagramFromText(`flowchart LR\n  A["${label}"] --> B`)
    const text = (diagram.db as unknown as { getVertices: () => Map<string, { text: string }> }).getVertices().get('A')!.text
    expect(text).toBe('x<br><p>p</p><span>s</span><strong>st</strong><em>em</em><b>b</b><i>i</i><sub>1</sub><sup>2</sup><code>c</code>aufmdy')
  })
})

describe('a journey draws its text as SVG', () => {
  // Its default text placement is a foreignObject per section and task, which tidySvg refuses: every journey would fail.
  it('uses tspan text, and a diagram cannot switch it back', async () => {
    const mermaid = (await import('mermaid')).default
    mermaid.initialize({ ...MERMAID_CONFIG })
    await mermaid.parse('%%{init: {"journey": {"textPlacement": "fo"}}}%%\njourney\n  title Refund\n  section Ask\n    Customer writes: 3: Customer')
    expect(mermaid.mermaidAPI.getConfig().journey?.textPlacement).toBe('tspan')
  })
})

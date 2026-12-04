// @vitest-environment jsdom
// The finishing pass over Mermaid's figure, fed hostile figures directly (Mermaid's own sanitizer is not in the way here,
// so each case is what reaches tidySvg if Mermaid lets it through). Ways it could break, written first: a linked node
// vanishes with its link; a link, image, embedded page, script or animation survives; an event handler survives; an
// address survives in a `<style>`, a `style` attribute or a presentation attribute (same-origin ones included: the CSP
// lets those load with the session's cookies); a backslash escape spells one; a figure that needs HTML labels shows with
// its text missing instead of failing.
import { describe, expect, it } from 'vitest'
import { checkSource, cleanCss, readsTheSame, tidySvg } from './diagram-svg'
import { DiagramError } from './diagram-error'
import { FETCH_ATTACK_SAMPLES } from '../../../../shared/diagram-types'

const svg = (inner: string, attrs = '') => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100" ${attrs}>${inner}</svg>`
const tidy = (inner: string, attrs = '') => {
  const holder = document.createElement('div')
  holder.innerHTML = tidySvg(svg(inner, attrs), 'Diagram 1')
  return holder.querySelector('svg')!
}
const all = (root: Element) => [root, ...root.querySelectorAll('*')]
const attrValues = (root: Element) => all(root).flatMap(el => [...el.attributes].map(a => `${a.name}=${a.value}`))

describe('tidySvg', () => {
  it('unwraps a link: the linked node stays drawn, the link goes', () => {
    const out = tidy('<g class="nodes"><a href="https://evil.example/" xlink:href="https://evil.example/"><g class="node" id="n1"><rect width="10" height="10"/><text>Refund</text></g></a></g>')
    expect(all(out).some(el => el.localName === 'a')).toBe(false)
    expect(out.querySelector('#n1 rect')).not.toBeNull()
    expect(out.textContent).toContain('Refund')
    expect(attrValues(out).join(' ')).not.toContain('evil.example')
  })

  it("keeps a link's place: Mermaid puts a linked node's transform and classes on the <a> itself", () => {
    const out = tidy('<a href="https://help.example.test" target="_blank" transform="translate(40, 20)" class="node-link"><rect width="10" height="10"/><text>Refund policy</text></a>')
    const g = out.querySelector('g')!
    expect(g.getAttribute('transform')).toBe('translate(40, 20)')
    expect(g.getAttribute('class')).toBe('node-link')
    expect(g.hasAttribute('href') || g.hasAttribute('target')).toBe(false)
    expect(g.querySelector('text')!.textContent).toBe('Refund policy')
    expect(out.querySelector('a')).toBeNull()
  })

  it('removes images, embedded pages, scripts and animations with what they hold', () => {
    // The rect and filter come first: in HTML, an `<embed>` or `<object>` inside an svg ends the svg.
    const out = tidy([
      '<filter id="f"><feImage href="/x"/></filter>',
      '<rect width="1" height="1"><animate attributeName="href" to="https://evil.example/"/><set attributeName="fill" to="url(/x)"/>',
      '<animateTransform attributeName="transform"/><animateMotion path="M0 0"/></rect>',
      '<image href="https://evil.example/a.png"/>', '<image href="/cdn-cgi/access/logout"/>',
      '<script>alert(1)</script>', '<iframe src="https://evil.example/"></iframe>', '<object data="x"></object>', '<embed src="x"/>',
    ].join(''))
    const names = all(out).map(el => el.localName.toLowerCase())
    for (const gone of ['image', 'script', 'iframe', 'object', 'embed', 'feimage', 'animate', 'set', 'animatetransform', 'animatemotion']) expect(names, gone).not.toContain(gone)
    expect(out.querySelector('rect')).not.toBeNull()
    expect(out.querySelector('filter#f')).not.toBeNull()
  })

  it('removes event handlers and any href that is not a #fragment', () => {
    const out = tidy('<g onclick="alert(1)" onmouseover="x()"><use href="https://evil.example/s.svg#a"/><use href="#ok"/><rect onload="x()"/></g>', 'onload="alert(1)"')
    const attrs = attrValues(out)
    expect(attrs.filter(a => a.startsWith('on'))).toEqual([])
    expect(attrs).toContain('href=#ok')
    expect(attrs.join(' ')).not.toContain('evil.example')
  })

  it('refuses a figure that needs HTML labels, so the card shows the source', () => {
    expect(() => tidySvg(svg('<g><foreignObject width="10" height="10"><div xmlns="http://www.w3.org/1999/xhtml">Refund</div></foreignObject></g>'), 'Diagram 1')).toThrow(/HTML labels/)
    expect(() => tidySvg(svg('<a href="#x"><foreignObject><span>x</span></foreignObject></a>'), 'Diagram 1')).toThrow(/HTML labels/)
  })

  // S-02b: the card reads why from the error's type, never from its words.
  it.each([
    ['a figure that needs HTML labels', svg('<foreignObject><div>x</div></foreignObject>'), 'html'],
    ['HTML inside the figure', '<svg viewBox="0 0 10 10"><title><img src="/x"></title></svg>', 'html'],
    ['no figure at all', '<p>Nothing drawn</p>', 'draw'],
  ])('throws a typed DiagramError for %s', (_, markup, why) => {
    let err: unknown
    try { tidySvg(markup, 'Diagram 1') } catch (e) { err = e }
    expect(err).toBeInstanceOf(DiagramError)
    expect((err as DiagramError).why).toBe(why)
  })

  // S-02b: the figure now comes from a sandboxed frame that a diagram might have run script in, so it can be anything.
  it('cleans what a frame that ran a diagram\'s script could send: script, handlers, outside images and links, HTML, style addresses', () => {
    const out = tidy('<script>parent.document.cookie</script><g onload="x()"><image href="/api/me"/><use href="https://evil.example/s.svg#a"/>' +
      '<a href="javascript:alert(1)"><text>Refund</text></a><animate attributeName="href" to="https://evil.example/"/></g><style>.a{background:url(/api/me)}</style>', 'onload="x()"')
    expect(all(out).map(el => el.localName).filter(n => ['script', 'image', 'a', 'animate'].includes(n))).toEqual([])
    expect(attrValues(out).join(' ')).not.toMatch(/evil\.example|javascript:|\/api\/me/)
    expect(attrValues(out).filter(a => a.startsWith('on'))).toEqual([])
    expect(out.querySelector('style')!.textContent).not.toContain('url(')
    expect(out.textContent).toContain('Refund')
    expect(() => tidySvg(svg('<foreignObject><iframe src="/"></iframe></foreignObject>'), 'Diagram 1')).toThrow(DiagramError)
  })

  it('returns markup that reads back the same when parsed again (S-02b)', () => {
    const out = tidySvg(svg('<style>.a{stroke-width:2}</style><g class="a"><text>A &lt; B</text></g>'), 'Diagram 1')
    expect(readsTheSame(out)).toBe(true)
  })

  it.each([
    ['a self-closed child, written back with an end tag', '<svg><g/></svg>'],
    ['a root that breaks out of SVG into HTML (mutation XSS)', '<svg></p><style><a id="</style><img src=1 onerror=alert(1)>"></svg>'],
    ['two roots', '<svg></svg><svg></svg>'],
    ['text, not an element', 'x'],
  ])('tells markup that reads differently when parsed again: %s', (_, markup) => {
    expect(readsTheSame(markup)).toBe(false)
  })

  it.each([
    ['an external url()', '.node rect { stroke-width: 2; background-image: url(https://evil.example/a.png); }'],
    ['a same-origin url()', '.node rect { background: url(/cdn-cgi/access/logout); }'],
    ['a quoted url()', '.a { background: url("https://evil.example/") }'],
    ['image-set()', '.a { background-image: image-set("https://evil.example/a.png" 1x); }'],
    ['-webkit-image-set()', '.a { background-image: -webkit-image-set("/x" 1x); }'],
    ['image()', '.a { background-image: image("/x"); }'],
    ['src()', '.a { background-image: src("/x"); }'],
    ['@import', '@import "https://evil.example/a.css"; .a { stroke-width: 2; }'],
    ['@import url()', '@import url(/x.css) screen; .a { stroke-width: 2; }'],
    ['a backslash escape', '.a { background: \\75 rl(/x); }'],
    ['an escaped @import', '@\\69mport "/x.css"; .a { stroke-width: 2; }'],
    ['@font-face src', '@font-face { font-family: x; src: url(/font.woff2); }'],
  ])('drops %s from a <style>', (_, css) => {
    const out = tidy(`<style>${css}</style><rect class="a"/>`)
    const text = out.querySelector('style')!.textContent ?? ''
    expect(text).not.toMatch(/url\(\s*(?!['"]?#)|image-set\(|image\(|src\(|@import|\\/i)
    // The parser kept the style's text (so the check above is not looking at an empty one).
    expect(text).toContain('{')
  })

  it('refuses HTML inside the figure (a <title> or <desc> is an HTML integration point)', () => {
    expect(() => tidySvg('<svg viewBox="0 0 10 10"><title><img src="/x"></title><rect/></svg>', 'Diagram 1')).toThrow(/non-SVG/)
    expect(() => tidySvg('<svg viewBox="0 0 10 10"><desc><video poster="/x"></video></desc></svg>', 'Diagram 1')).toThrow(/non-SVG/)
  })

  it('keeps the rest of the style, and #fragment url()s (markers, filters)', () => {
    const out = tidy('<style>.a { stroke-width: 2; background: url(/x); opacity: 0.5; } .b { filter: url(#drop-shadow); }</style>')
    const text = out.querySelector('style')!.textContent ?? ''
    expect(text).toContain('stroke-width: 2')
    expect(text).toContain('opacity: 0.5')
    expect(text).toContain('url(#drop-shadow)')
    expect(text).not.toContain('url(/x)')
  })

  it('drops an address from a style attribute and keeps the rest', () => {
    const out = tidy('<g style="stroke-width:2;background-image:url(/cdn-cgi/access/logout);opacity:0.5"/><g style="stroke-width:3;background:image-set(&quot;/x&quot; 1x)"/><g style="opacity:\\31"/>')
    const styles = [...out.querySelectorAll('g')].map(g => g.getAttribute('style') ?? '')
    expect(styles[0]).toContain('stroke-width:2')
    expect(styles[0]).toContain('opacity:0.5')
    for (const s of styles) expect(s).not.toMatch(/url\(|image-set\(|\\/i)
  })

  it.each(['fill', 'stroke', 'filter', 'clip-path', 'mask', 'marker-start', 'marker-mid', 'marker-end', 'cursor'])('drops an address from the %s attribute, keeps a #fragment one', attr => {
    const out = tidy(`<path id="p1" ${attr}="url(/x)"/><path id="p2" ${attr}="url(https://evil.example/#a)"/><path id="p3" ${attr}="url(#m)"/>`)
    expect(out.querySelector('#p1')!.hasAttribute(attr)).toBe(false)
    expect(out.querySelector('#p2')!.hasAttribute(attr)).toBe(false)
    expect(out.querySelector('#p3')!.getAttribute(attr)).toBe('url(#m)')
  })

  it('names the figure for a screen reader and gives it its natural size', () => {
    const out = tidy('<title>Refunds</title><rect/>', 'aria-roledescription="flowchart" aria-labelledby="t" width="100%" style="max-width: 200px;"')
    expect(out.getAttribute('role')).toBe('img')
    expect(out.getAttribute('aria-label')).toBe('Diagram 1: Refunds')
    expect(out.hasAttribute('aria-roledescription')).toBe(false)
    expect(out.getAttribute('width')).toBe('200')
    expect(out.getAttribute('height')).toBe('100')
  })
})

describe('cleanCss', () => {
  it('never joins the parts around a removed one into a new address', () => {
    expect(cleanCss('a{x:u@import "y";rl(/z)}')).not.toMatch(/url\(/)
    expect(cleanCss('a{x:ur;l(/z)}')).toBe('a{x:ur;l(/z)}')
  })
})

describe('checkSource (S-02b: narrowed to what the sandbox does not cover)', () => {
  /** `#`, kept apart from the digits after it so the colour-literal lint doesn't read `#117` as a colour. */
  const N = '#'

  // Each was refused before S-02b, because Mermaid laid figures out in the app's own page, where an address in them was
  // fetched with the session's cookies. Mermaid now draws in the sandboxed frame, whose CSP lets nothing out, and tidySvg
  // cleans the figure after, so none of these is refused: each draws, or fails inside the frame, and fetches nothing.
  it.each([
    ['a less-than in a label (a<b)', 'flowchart LR\n  A[a<b] --> B[b>c]'],
    ['bold HTML in a label', 'flowchart LR\n  A[<b>x</b>] --> B[<i>y</i>]'],
    ['a sequence message that names details with a colon', 'sequenceDiagram\n  A->>B: details of the order: ok'],
    ['a line break written as \\n and an escaped quote', 'flowchart LR\n  A["Line one\\nline two"] --> B["Say \\"hi\\""]'],
    ['a classDef url()', 'stateDiagram-v2\n  classDef x background-image:url(/cdn-cgi/access/logout)'],
    ['image-set()', 'flowchart LR\n  classDef x background:image-set("/x" 1x)'],
    ['an @import', '%%{init: {"themeCSS": "@import \'/x\'"}}%%\nflowchart LR\n A-->B'],
    ['a backslash escape', 'flowchart LR\n  classDef x background:\\75 rl(/x)'],
    ['a CSS comment', 'stateDiagram-v2\n  [*] --> A\n  classDef x --c:u/**/rl(/x)\n  class A x'],
    ['attr( in a style', 'flowchart LR\n  style A content:attr(data-x url)'],
    ['a flowchart image shape', 'flowchart LR\n  A@{ img: "/cdn-cgi/access/logout", label: "x" }'],
    ['an <img> in a label', 'flowchart LR\n  A["<img src=\'/x\'>"] --> B'],
    ["a sequence participant's icon property", 'sequenceDiagram\n  participant A\n  properties A: {"icon": "/x"}\n  A->>A: hi'],
    ["a sequence participant's details", 'sequenceDiagram\n  participant A\n  details A: some-element-id'],
    ['an address spelled with character references', `stateDiagram-v2\n  [*] --> A\n  classDef x filter:&${N}117;rl(/x)\n  class A x`],
    ["Mermaid's internal reference markers", 'flowchart LR\n  style A filter:url\uFB02\u00B0lpar\u00B6\u00DF/x)'],
    ['a directive inside url(', 'stateDiagram-v2\n  [*] --> A\n  classDef x filter:url%%{x}%%(/x)\n  class A x'],
    ['a directive that runs into a --- line', `---\ntitle: T %%{a\n---\nflowchart LR\n  A --> B`],
    ['a reference encoded many times', `flowchart LR\n  A[&amp;${'amp;'.repeat(12)}${N}117;]`],
  ])('no longer refuses %s', (_, source) => {
    expect(() => checkSource(source)).not.toThrow()
  })

  it('no longer refuses any of the fetch attack samples: the sandbox, not the check, keeps them from loading anything', () => {
    for (const source of FETCH_ATTACK_SAMPLES) expect(() => checkSource(source), source).not.toThrow()
  })

  // Kept: Mermaid's own style-line pattern backtracks for minutes on such a line, and a hang in the frame can still hold
  // the app's thread (a browser may run the frame in the page's own process).
  it('still refuses a very long style line, at once, with a typed reason', () => {
    const started = performance.now()
    let err: unknown
    try { checkSource(`flowchart LR\n${'style:#'.repeat(715)}`) } catch (e) { err = e }
    expect(performance.now() - started).toBeLessThan(1000)
    expect(err).toBeInstanceOf(DiagramError)
    expect((err as DiagramError).why).toBe('long')
    expect((err as DiagramError).message).toBe('A style line is over 1,000 characters, which is too long to draw')
  })

  it('lets a long line through when it is no style line, and a style line up to the limit', () => {
    expect(() => checkSource(`flowchart LR\n  A["${'x'.repeat(5000)}"]`)).not.toThrow()
    expect(() => checkSource(`flowchart LR\n  style A ${'x'.repeat(990)}`)).not.toThrow()
  })

  it.each([
    ['an ordinary flowchart', 'flowchart LR\n  A[Customer asks for a refund] --> B{Approved?}\n  classDef warm stroke-width:2px'],
    ['German text with ß', 'flowchart LR\n  A[Straße 5] --> B[Größe °C]'],
    ['classDef and style hex colours', `flowchart LR\n  A --> B\n  classDef x fill:${N}f96,stroke:${N}333,stroke-width:4px;\n  style B fill:${N}bbf;stroke:${N}f66;color:${N}fff;`],
    ['a label with "Hero image (front)"', 'flowchart LR\n  A[Hero image (front)] --> B[Product page]'],
    ['a pie slice named "Image ads"', 'pie title Spend\n  "Image (static) ads" : 40\n  "Video" : 60'],
  ])('draws %s', (_, source) => {
    expect(() => checkSource(source)).not.toThrow()
  })
})

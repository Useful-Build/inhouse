// @vitest-environment jsdom
// The finishing pass over Mermaid's figure, fed hostile figures directly (Mermaid's own sanitizer is not in the way here,
// so each case is what reaches tidySvg if Mermaid lets it through). Ways it could break, written first: a linked node
// vanishes with its link; a link, image, embedded page, script or animation survives; an event handler survives; an
// address survives in a `<style>`, a `style` attribute or a presentation attribute (same-origin ones included: the CSP
// lets those load with the session's cookies); a backslash escape spells one; a figure that needs HTML labels shows with
// its text missing instead of failing.
import { describe, expect, it } from 'vitest'
import { checkSource, cleanCss, decodeReferences, mermaidForms, tidySvg } from './diagram-svg'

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

describe('checkSource', () => {
  it.each([
    ['a classDef url()', 'stateDiagram-v2\n  classDef x background-image:url(/cdn-cgi/access/logout)'],
    ['a style url() with spaces', 'flowchart LR\n  style A background: url ( "https://evil.example" )'],
    ['image-set()', 'flowchart LR\n  classDef x background:image-set("/x" 1x)'],
    ['an @import', '%%{init: {"themeCSS": "@import \'/x\'"}}%%\nflowchart LR\n A-->B'],
    ['a backslash escape', 'flowchart LR\n  classDef x background:\\75 rl(/x)'],
    // S-02: a CSS function has no space before its bracket, so image( and src( are refused only that way, in any case.
    ['image()', 'flowchart LR\n  classDef x background:image("/x")'],
    ['Image() in capitals', 'flowchart LR\n  classDef x background:IMAGE("/x")'],
    ['src()', 'flowchart LR\n  classDef x background:src("/x")'],
    ['-webkit-image-set()', 'flowchart LR\n  classDef x background:-webkit-image-set("/x" 1x)'],
    ['image-set () with a space', 'flowchart LR\n  classDef x background:image-set ("/x" 1x)'],
    ['a style url (x) with a space', 'flowchart LR\n  style A fill:url (x)'],
    ['a url( split across a line', 'flowchart LR\n  classDef x background:url\n(/x)'],
  ])('refuses %s', (_, source) => { expect(() => checkSource(source)).toThrow(/url\(, image-set\(, image\(, src\(, attr\(, @import, \/\* or a backslash/) })

  // Mermaid 12.3.0 fetches these while it lays the figure out, before tidySvg sees it: each must never reach Mermaid.
  it.each([
    ['a flowchart image shape (the reported one)', 'flowchart LR\n  A@{ img: "/cdn-cgi/access/logout", label: "x" }', /image \(img\)/],
    ['an image shape with a quoted key', 'flowchart LR\n  A@{ "img": "/x", label: "Hero", pos: "t", w: 60, h: 60 }', /image \(img\)/],
    ["an image shape with a single-quoted key", "flowchart LR\n  A@{ label: 'x', 'img': '/x' }", /image \(img\)/],
    ['an image shape in block form', 'flowchart LR\n  A@{\n    label: "Logo"\n    img: /x\n  }', /image \(img\)/],
    ['an image shape after a } inside a label', 'flowchart LR\n  A@{ label: "a } b", img: "/x" }', /image \(img\)/],
    ['an image shape with a space before the brace', 'flowchart LR\n  A@ { img: "/x" }', /image \(img\)/],
    ['an image shape as a YAML explicit key', 'flowchart LR\n  A@{ ? img\n  : /x }', /image \(img\)/],
    ['an IMG key in capitals', 'flowchart LR\n  A@{ IMG: "/x" }', /image \(img\)/],
    ['an <img> in a label', 'flowchart LR\n  A["<img src=\'/x\'>"] --> B', /HTML tag/],
    ['an <IMG> in capitals', 'flowchart LR\n  A["<IMG SRC=/x>"] --> B', /HTML tag/],
    ['an <image href> in a label', 'flowchart LR\n  A["<svg><image href=\'/x\'/></svg>"]', /HTML tag/],
    ['an <img> after an annotation', 'stateDiagram-v2\n  state c <<choice>>\n  note right of c : <<<img src=/x>>', /HTML tag/],
    ['an <img> in a sequence note', 'sequenceDiagram\n  A->>B: hi\n  Note over A: <img src=/x>', /HTML tag/],
    ['an <img> in a markdown string', 'flowchart LR\n  A["`**x** <img src=/x>`"]', /HTML tag/],
    ['a closing tag', 'flowchart LR\n  A["x</p><img src=/x>"]', /HTML tag/],
    ["a sequence participant's icon property", 'sequenceDiagram\n  participant A\n  properties A: {"icon": "/x"}\n  A->>A: hi', /properties or details/],
    ['the property line in capitals, after a semicolon', 'sequenceDiagram\n  participant A; PROPERTIES A: {"icon": "/x"}', /properties or details/],
    ["a sequence participant's details (read from the page)", 'sequenceDiagram\n  participant A\n  details A: some-element-id', /properties or details/],
    // Review round 2: Mermaid takes a statement straight after `sequenceDiagram` or `end` on the same line.
    ['properties on the first line', 'sequenceDiagram properties A: {"icon": "/x"}\n  A->>A: hi', /properties or details/],
    ['properties after an end', 'sequenceDiagram\n  loop x\n    A->>A: hi\n  end properties A: {"icon": "/x"}', /properties or details/],
    ['details on the first line', 'sequenceDiagram details A: id\n  A->>A: hi', /properties or details/],
    // Review round 3: a participant's extras as a statement anywhere on a line, and a name holding `(`, `/` or `+`.
    ['properties after a semicolon mid-line', 'sequenceDiagram\n  A->>B: hi; properties A: {"icon": "/x"}', /properties or details/],
    ['properties for a name with brackets', 'sequenceDiagram\n  participant A(x)\n  properties A(x): {"icon": "/x"}', /properties or details/],
    ['details for a name with a slash', 'sequenceDiagram\n  participant A/b\n  details A/b: id', /properties or details/],
    ['properties after a tab', 'sequenceDiagram\n  participant A\n  properties\tA: {"icon": "/x"}', /properties or details/],
    // Review round 2: a `<br>` with anything in it (a style is CSS; DOMPurify keeps it).
    ['a <br> with a style', 'architecture-beta\n  service s"<br style=\'background:red\'>"[S]', /HTML tag/],
    ['a <br/> with a style', 'flowchart LR\n  A["x<br/ style=color:red>"]', /HTML tag/],
    ['a <br> with a class', 'flowchart LR\n  A["x<BR class=y>"]', /HTML tag/],
  ])('refuses %s', (_, source, reason) => { expect(() => checkSource(source)).toThrow(reason) })

  /** `#`, kept apart from the digits after it so the colour-literal lint doesn't read `#117` as a colour. */
  const N = '#'
  // Review round 2: Mermaid's sanitizer decodes character references into the text it hands back, and Mermaid's own
  // `#117;` becomes `&#117;` before it parses, so each of these is `url(`, `@import`, a backslash, an HTML tag, an image
  // shape or a participant's properties by the time it is drawn.
  it.each([
    ['a state classDef (the reported one)', `stateDiagram-v2\n  [*] --> A\n  classDef x filter:&${N}117;rl(/x)\n  class A x`, /url\(.*decoded/],
    ['a class style (the reported one)', `classDiagram\n  class A\n  style A filter:&${N}117;rl(/x)`, /url\(.*decoded/],
    ['a <br style> in an architecture label (the reported one)', `architecture-beta\n  service s"<br style='background-image:&${N}117;rl(/x)'>"[S]`, /url\(|HTML tag/],
    ['a hex reference', 'flowchart LR\n  classDef x filter:&#x75;rl(/x)', /url\(.*decoded/],
    ['a hex reference in capitals with leading zeros', 'flowchart LR\n  classDef x filter:&#X0075;RL(/x)', /url\(.*decoded/],
    ['a reference with no semicolon', `flowchart LR\n  classDef x filter:&${N}117rl(/x)`, /url\(.*decoded/],
    ['a hex reference with no semicolon', 'flowchart LR\n  classDef x filter:&#x75rl(/x)', /url\(.*decoded/],
    ['an @import', '%%{init: {"themeCSS": "&#64;import \'/x\'"}}%%\nflowchart LR\n A-->B', /@import.*decoded/],
    ['a named bracket', 'flowchart LR\n  classDef x filter:url&lpar;/x)', /url\(.*decoded/],
    ['a named at sign', 'flowchart LR\n  classDef x a:b;&commat;import "/x"', /@import.*decoded/],
    ['a named backslash (a CSS escape)', 'flowchart LR\n  classDef x background:&bsol;75 rl(/x)', /backslash.*decoded/],
    ["Mermaid's own number form", `flowchart LR\n  style A filter:${N}117;rl(/x);`, /url\(.*decoded/],
    ["Mermaid's own name form", 'flowchart LR\n  style A filter:url#lpar;/x)', /url\(.*decoded/],
    ['a reference encoded twice', `flowchart LR\n  classDef x filter:&amp;${N}117;rl(/x)`, /url\(.*decoded/],
    ["a reference in Mermaid's form, then HTML's", `flowchart LR\n  classDef x filter:#amp;${N}117;rl(/x)`, /url\(.*decoded/],
    ['an HTML tag', 'flowchart LR\n  A["&lt;img src=/x&gt;"]', /HTML tag.*decoded/],
    ['an image shape key', `flowchart LR\n  A@{ &${N}105;mg: "/x" }`, /image \(img\).*decoded/],
    ["a participant's properties after a named colon", 'sequenceDiagram\n  properties A&colon; {"icon": "/x"}', /properties or details.*decoded/],
  ])('refuses an address spelled with character references: %s', (_, source, reason) => {
    expect(() => checkSource(source)).toThrow(reason)
  })

  it("decodes HTML references (numeric, hex, no semicolon, named) and, as asked, Mermaid's own, until nothing changes", () => {
    for (const mermaidForm of [false, true]) {
      expect(decodeReferences(`&${N}117;&#x72;&${N}108&lpar;&colon;&sol;&commat;&bsol;`, mermaidForm)).toBe('url(:/@\\')
      expect(decodeReferences('&amp;amp;#38;#x75;', mermaidForm)).toContain(mermaidForm ? '&x75;' : 'u')
      expect(decodeReferences('<img src=x>', mermaidForm)).toBe('<img src=x>')
    }
    expect(decodeReferences(`${N}117;#lpar;`, true)).toBe('u(')
    expect(decodeReferences(`${N}117;#lpar;`, false)).toBe(`${N}117;#lpar;`)
  })

  it("refuses what only one way of decoding reveals: HTML's alone, or Mermaid's form first", () => {
    expect(() => checkSource('flowchart LR\n  classDef x filter:&#38;#x75;rl(/x)')).toThrow(/url\(.*decoded/)
    expect(() => checkSource(`flowchart LR\n  style A filter:${N}117;rl(/x);`)).toThrow(/url\(.*decoded/)
  })

  it.each([
    ['a number marker', 'stateDiagram-v2\n  [*] --> A\n  classDef x filter:\uFB02\u00B0\u00B0117\u00B6\u00DFrl(/x)\n  class A x'],
    ['a name marker', 'flowchart LR\n  style A filter:url\uFB02\u00B0lpar\u00B6\u00DF/x)'],
    ['a marker spelling a tag', 'flowchart LR\n  A["\uFB02\u00B0lt\u00B6\u00DFimg src=/x>"]'],
  ])("refuses Mermaid's internal reference markers (review round 3): %s", (_, source) => {
    expect(() => checkSource(source)).toThrow(/internal markers/)
  })

  // Review round 3: Mermaid's own preprocessing (removeDirectives, cleanupComments, encodeEntities' dropped `;`) runs
  // before it parses, so text it removes can join `url(`, a tag or a participant's properties that the source doesn't spell.
  it.each([
    ['a directive inside url(', 'stateDiagram-v2\n  [*] --> A\n  classDef x filter:url%%{x}%%(/x)\n  class A x', /url\(.*removed/],
    ['a directive with a key inside url(', 'classDiagram\n  class A\n  style A filter:url%%{init: {}}%%(/x)', /url\(.*removed/],
    ['an unclosed directive inside url( (Mermaid removes to the next word)', 'stateDiagram-v2\n  classDef x filter:url%%{x y(/x)', /url\(.*removed/],
    ['a directive inside a tag', 'flowchart LR\n  A["<%%{x}%%img src=/x>"] --> B', /HTML tag.*removed/],
    ['a directive inside an image shape key', 'flowchart LR\n  A@{ i%%{x}%%mg: "/x" }', /image \(img\).*removed/],
    ["a directive between properties and the participant", 'sequenceDiagram\n  participant A\n  properties%%{x}%% A: {"icon": "/x"}', /properties or details.*removed/],
    ['a directive inside a reference', `flowchart LR\n  classDef x filter:&${N}11%%{x}%%7;rl(/x)`, /url\(.*removed/],
    ['a directive in the body after front matter that holds an unclosed one', `---\ntitle: T %%{a\n---\nstateDiagram-v2\n  classDef x filter:url%%{x}%%(/x)`, /runs into a --- line/],
    ['a classDef whose dropped ; joins url(', `stateDiagram-v2\n  [*] --> A\n  classDef x fill:${N}fff,filter:url;(/x)\n  class A x`, /url\(.*removed/],
    ['a style whose dropped ; joins url(', `classDiagram\n  class A\n  style A fill:${N}fff,filter:url;(/x)`, /url\(.*removed/],
    ['a classDef whose dropped ; joins @import', `flowchart LR\n  classDef x fill:${N}fff,a:b;@imp;ort "/x"`, /@import.*removed/],
    ["a style whose dropped ; ends Mermaid's own reference", `classDiagram\n  class A\n  style A fill:${N}fff,filter:${N}117;;rl(/x)`, /url\(.*decoded/],
    ['a directive holding a lone \\r, which Mermaid reads as a line end', 'stateDiagram-v2\n  classDef x filter:url%%{x: "a\rb"}%%(/x)', /url\(.*removed/],
    // Review round 4 (Fable): the state and block diagrams drop a classDef's or a style's `;` after parsing.
    ['a state classDef whose ; the state diagram drops', 'stateDiagram-v2\n  [*] --> A\n  classDef x filter:ur;l(/x)\n  class A x', /url\(.*removed/],
    ['a state style whose ;s the state diagram drops', 'stateDiagram-v2\n  [*] --> A\n  style A filter:u;r;l(/x)', /url\(.*removed/],
    ['a block classDef whose ; the block diagram drops', 'block-beta\n  A\n  classDef x filter:ur;l(/x)\n  class A x', /url\(.*removed/],
    ['a CSS comment that stylis removes from inside url(', 'stateDiagram-v2\n  [*] --> A\n  classDef x --color-x:u/**/rl(/x),filter:var(--color-x)\n  class A x', /\/\*/],
    ['attr( in a style', 'flowchart LR\n  style A content:attr(data-x url)', /attr\(/],
    ['properties after an accDescr block on the same line', 'sequenceDiagram\n  participant A\n  accDescr { a: b } properties A: {"icon": "/x"}\n  A->>A: hi', /properties or details/],
  ])("refuses what Mermaid's preprocessing joins (review round 3): %s", (_, source, reason) => {
    expect(() => checkSource(source)).toThrow(reason)
  })

  it("mirrors Mermaid's preprocessing: directives out, comment lines kept and out, the last ; of a style line with a # dropped", () => {
    expect(mermaidForms(`%%{init: {"x": 1}}%%\nflowchart LR\n%% a comment\n  A --> B\n  style A fill:${N}f96;stroke:${N}333;`)).toEqual([
      `\nflowchart LR\n%% a comment\n  A --> B\n  style A fill:${N}f96;stroke:${N}333`,
      `flowchart LR\n  A --> B\n  style A fill:${N}f96;stroke:${N}333`,
    ])
    expect(mermaidForms('flowchart LR\n  classDef x stroke-width:2px;')).toEqual(['flowchart LR\n  classDef x stroke-width:2px;', 'flowchart LR\n  classDef x stroke-width:2px;'])
  })

  it('refuses a very long style line before any pattern runs, at once (review round 4)', () => {
    const started = performance.now()
    expect(() => checkSource(`flowchart LR\n${'style:#'.repeat(715)}`)).toThrow(/style line is too long/)
    expect(performance.now() - started).toBeLessThan(1000)
  })

  it('lets German text with ß through', () => {
    expect(() => checkSource('flowchart LR\n  A[Straße 5] --> B[Größe °C]')).not.toThrow()
  })

  it('refuses a source still changing after many decoding passes', () => {
    expect(() => checkSource(`flowchart LR\n  A[&amp;${'amp;'.repeat(12)}${N}117;]`)).toThrow(/encoded too many times/)
  })

  it('lets an ordinary diagram through', () => {
    expect(() => checkSource('flowchart LR\n  A[Customer asks for a refund] --> B{Approved?}\n  classDef warm stroke-width:2px')).not.toThrow()
  })

  it.each([
    ['an image shape label with no img key', 'flowchart LR\n  A@{ shape: rect, label: "Hero image (front)" }'],
    ['a line break tag', 'flowchart LR\n  A[Two<br>lines] --> B[Three<br/>more<BR />lines</br>here]'],
    ['character references that spell nothing unsafe', `flowchart LR\n  A["Fish &amp; chips #quot;daily#quot; &lt; 5"] --> B[${N}9829; love]\n  classDef x stroke-width:2px;stroke-dasharray:3;`],
    ['classDef and style hex colours', `flowchart LR\n  A --> B\n  classDef x fill:${N}f96,stroke:${N}333,stroke-width:4px;\n  style B fill:${N}bbf;stroke:${N}f66;color:${N}fff;`],
    ['a sequence message that names details mid-text', 'sequenceDiagram\n  A->>B: Sends the details\n  B->>A: properties'],
    // Review round 3: properties or details after a `:` is a message's or a note's text, not a statement.
    ['a sequence message naming details with a colon', 'sequenceDiagram\n  A->>B: Sends the details of the order: ok\n  B-->>A: properties checked: 3'],
    ['a sequence note naming properties with a colon', 'sequenceDiagram\n  participant A\n  Note over A: Check properties A: size, colour'],
    ['an ordinary sequence diagram with participants, a loop and an alt', 'sequenceDiagram\n  participant C as Customer\n  participant S as Shop\n  C->>S: Asks for the order details: 1042\n  loop Daily\n    S->>S: Checks stock\n  end\n  alt In stock\n    S-->>C: Ships it\n  else Out of stock\n    S-->>C: Refunds\n  end'],
    ['state annotations', 'stateDiagram-v2\n  state c <<choice>>\n  state f <<fork>>\n  [*] --> c'],
    ['arrows with <', 'flowchart LR\n  A <--> B\n  B <-.-> C\n  C <==> D'],
    ['sequence arrows', 'sequenceDiagram\n  A<<->>B: both ways\n  A-->>B: dotted'],
    ['a less-than with a space', 'flowchart LR\n  A[Spend < budget] --> B[Margin > 20%]'],
    ['a journey task named "Details"', 'journey\n  section Plan\n    Details of the order: 5: Me\n    properties check: 3: Me'],
    ['shape data with img inside a word', 'flowchart LR\n  A@{ label: "IMG_1234 upload" } --> B@{ label: "Check imgs" }'],
    ['a label with "image (front)"', 'flowchart LR\n  A[Hero image (front)] --> B[Product page]'],
    ['a label with "src (raw)"', 'flowchart LR\n  A[Photo src (raw)] --> B[Edited]'],
    ['a pie slice named "Image ads"', 'pie title Spend\n  "Image (static) ads" : 40\n  "Video" : 60'],
  ])('draws %s (S-02: prose that only looks like CSS, HTML or an image shape is not refused)', (_, source) => {
    expect(() => checkSource(source)).not.toThrow()
  })
})

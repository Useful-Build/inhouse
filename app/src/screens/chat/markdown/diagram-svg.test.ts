// @vitest-environment jsdom
// The finishing pass over Mermaid's figure, fed hostile figures directly (Mermaid's own sanitizer is not in the way here,
// so each case is what reaches tidySvg if Mermaid lets it through). Ways it could break, written first: a linked node
// vanishes with its link; a link, image, embedded page, script or animation survives; an event handler survives; an
// address survives in a `<style>`, a `style` attribute or a presentation attribute (same-origin ones included: the CSP
// lets those load with the session's cookies); a backslash escape spells one; a figure that needs HTML labels shows with
// its text missing instead of failing.
import { describe, expect, it } from 'vitest'
import { checkSource, localUrls, prefixSelectorClasses, readsTheSame, scopeCss, tidySvg } from './diagram-svg'
import { DiagramError } from './diagram-error'
import { FETCH_ATTACK_SAMPLES } from '../../../../shared/diagram-types'

const ID = 'ih-diagram-1'
const svg = (inner: string, attrs = '') => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100" ${attrs}>${inner}</svg>`
const tidy = (inner: string, attrs = '') => {
  const holder = document.createElement('div')
  holder.innerHTML = tidySvg(svg(inner, attrs), 'Diagram 1', ID)
  return holder.querySelector('svg')!
}
const all = (root: Element) => [root, ...root.querySelectorAll('*')]
const attrValues = (root: Element) => all(root).flatMap(el => [...el.attributes].map(a => `${a.name}=${a.value}`))

describe('tidySvg', () => {
  it('refuses an address made from a date axis, including one split across spans', () => {
    const source = 'gantt\n  axisFormat https://%Y.test\n  Task :a, 2026-01-01, 3d'
    for (const address of ['https://2026.test', 'www.2026.test', 'http://2026.test', 'https://<tspan>2026</tspan>.test']) {
      expect(() => tidySvg(svg('<text>' + address + '</text>'), 'Diagram 1', ID, source)).toThrow(/address missing/)
    }
  })

  it('unwraps a link: the linked node stays drawn, the link goes', () => {
    const out = tidy('<g class="nodes"><a href="https://evil.example/" xlink:href="https://evil.example/"><g class="node" id="n1"><rect width="10" height="10"/><text>Refund</text></g></a></g>')
    expect(all(out).some(el => el.localName === 'a')).toBe(false)
    expect(out.querySelector(`#${ID}-n1 rect`)).not.toBeNull()
    expect(out.textContent).toContain('Refund')
    expect(attrValues(out).join(' ')).not.toContain('evil.example')
  })

  it("keeps a link's place: Mermaid puts a linked node's transform and classes on the <a> itself", () => {
    const out = tidy('<a href="https://help.example.test" target="_blank" transform="translate(40, 20)" class="node-link"><rect width="10" height="10"/><text>Refund policy</text></a>')
    const g = out.querySelector('g')!
    expect(g.getAttribute('transform')).toBe('translate(40, 20)')
    expect(g.getAttribute('class')).toBe('ih-fig-node-link')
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
    expect(out.querySelector(`filter#${ID}-f`)).not.toBeNull()
  })

  it('removes event handlers and any href that is not a #fragment', () => {
    const out = tidy('<g onclick="alert(1)" onmouseover="x()"><use href="https://evil.example/s.svg#a"/><use href="#ok"/><rect id="ok" onload="x()"/></g>', 'onload="alert(1)"')
    const attrs = attrValues(out)
    expect(attrs.filter(a => a.startsWith('on'))).toEqual([])
    expect(attrs).toContain(`href=#${ID}-ok`)
    expect(attrs.join(' ')).not.toContain('evil.example')
  })

  it('refuses a figure that needs HTML labels, so the card shows the source', () => {
    expect(() => tidySvg(svg('<g><foreignObject width="10" height="10"><div xmlns="http://www.w3.org/1999/xhtml">Refund</div></foreignObject></g>'), 'Diagram 1', ID)).toThrow(/HTML labels/)
    expect(() => tidySvg(svg('<a href="#x"><foreignObject><span>x</span></foreignObject></a>'), 'Diagram 1', ID)).toThrow(/HTML labels/)
  })

  // S-02b: the card reads why from the error's type, never from its words.
  it.each([
    ['a figure that needs HTML labels', svg('<foreignObject><div>x</div></foreignObject>'), 'html'],
    ['HTML inside the figure', '<svg viewBox="0 0 10 10"><title><img src="/x"></title></svg>', 'html'],
    ['no figure at all', '<p>Nothing drawn</p>', 'draw'],
  ])('throws a typed DiagramError for %s', (_, markup, why) => {
    let err: unknown
    try { tidySvg(markup, 'Diagram 1', ID) } catch (e) { err = e }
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
    expect(() => tidySvg(svg('<foreignObject><iframe src="/"></iframe></foreignObject>'), 'Diagram 1', ID)).toThrow(DiagramError)
  })

  it('returns markup that reads back the same when parsed again (S-02b)', () => {
    const out = tidySvg(svg('<style>.a{stroke-width:2}</style><g class="a"><text>A &lt; B</text></g>'), 'Diagram 1', ID)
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
    const out = tidy(`<style>${css} .b { stroke-width: 3 }</style><rect class="a"/>`)
    const text = out.querySelector('style')!.textContent ?? ''
    expect(text).not.toMatch(/url\(\s*(?!['"]?#)|image-set\(|image\(|src\(|@import|\\/i)
    // The parser kept the style's text (so the check above is not looking at an empty one).
    expect(text).toContain('{')
  })

  it.each([
    ['a backslash', 'Sales \\ costs'], ['a comment mark', 'Sales /* costs'], ['src(', 'Plan src(a)'], ['url(#x)', 'Flow url(#x)'],
    ['url(/x)', 'Flow url(/x)'], ['image(', 'Image(s) sold'], ['@import', '@import "x"'],
    ['image-set(', 'Image-set(a) view'], ['attr(', 'Attr(x) map'],
  ])('draws the figure when its title holds %s, with the mark broken', (_, title) => {
    const out = tidySvg(`<svg viewBox="0 0 10 10"><title>${title}</title><rect/></svg>`, 'Diagram 1', ID)
    const label = new DOMParser().parseFromString(out, 'image/svg+xml').documentElement.getAttribute('aria-label')!
    expect(label.startsWith('Diagram 1: ')).toBe(true)
    expect(label).not.toMatch(/url\(|image-set\(|image\(|src\(|attr\(|@import|\/\*|\\/i)
  })

  it('refuses HTML inside the figure (a <title> or <desc> is an HTML integration point)', () => {
    expect(() => tidySvg('<svg viewBox="0 0 10 10"><title><img src="/x"></title><rect/></svg>', 'Diagram 1', ID)).toThrow(/non-SVG/)
    expect(() => tidySvg('<svg viewBox="0 0 10 10"><desc><video poster="/x"></video></desc></svg>', 'Diagram 1', ID)).toThrow(/non-SVG/)
  })

  it('keeps the rest of the style, and #fragment url()s (markers, filters)', () => {
    const out = tidy('<style>.a { stroke-width: 2; background: url(/x); opacity: 0.5; } .b { filter: url(#drop-shadow); }</style><filter id="drop-shadow"/>')
    const text = out.querySelector('style')!.textContent ?? ''
    expect(text).toContain('stroke-width:2')
    expect(text).toContain('opacity:0.5')
    expect(text).toMatch(new RegExp(`filter:url\\("?#${ID}-drop-shadow"?\\)`))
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
    const out = tidy(`<path id="p1" ${attr}="url(/x)"/><path id="p2" ${attr}="url(https://evil.example/#a)"/><path id="p3" ${attr}="url(#m)"/><marker id="m"/>`)
    expect(out.querySelector(`#${ID}-p1`)!.hasAttribute(attr)).toBe(false)
    expect(out.querySelector(`#${ID}-p2`)!.hasAttribute(attr)).toBe(false)
    expect(out.querySelector(`#${ID}-p3`)!.getAttribute(attr)).toBe(`url(#${ID}-m)`)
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

/** The rules of a figure's <style>, as the browser parses them. */
const rulesOf = (figure: Element) => {
  const sheet = new CSSStyleSheet()
  sheet.replaceSync(figure.querySelector('style')?.textContent ?? '')
  return [...sheet.cssRules] as CSSStyleRule[]
}
const props = (rule: CSSStyleRule) => [...Array(rule.style.length)].map((_, i) => rule.style.item(i))

// Round 1 (GPT, Sonnet): a <style> in the figure applied to the whole page, so a figure could hide or fake the app's
// controls. Now every rule is held to the figure, and the root can't leave its own box.
describe('tidySvg: the figure styles only itself', () => {
  const HOSTILE = [
    'body { display: none }', 'p { visibility: hidden }', '* { visibility: hidden }', ':root { opacity: 0 }',
    '}body{display:none}', '@media all { body { display: none } }', '@supports (display: grid) { p { display: none } }',
    '@layer x { p { display: none } }', '@keyframes spin { from { opacity: 0 } }', '@font-face { font-family: x }',
    '@import "/x.css";', '.inner { visibility: hidden }',
  ].join('\n')

  it('holds every rule to the figure (its descendants, or its root by id), and drops every at-rule', () => {
    const out = tidy(`<style>${HOSTILE}</style><g class="inner"><rect/></g>`)
    const rules = rulesOf(out)
    expect(rules.length).toBeGreaterThan(0)
    for (const rule of rules) {
      expect(rule).toBeInstanceOf(CSSStyleRule)
      expect(rule.selectorText.startsWith(`:is(#${ID} *):is(`) || rule.selectorText.startsWith(`#${ID}:is(`), rule.selectorText).toBe(true)
    }
    expect(out.querySelector('style')!.textContent).not.toMatch(/@/)
  })

  it('changes no style outside the figure, on a page that holds it', () => {
    const page = document.createElement('div')
    page.innerHTML = `<p id="outside">Send</p>${tidySvg(svg(`<style>${HOSTILE}</style><g class="inner"><rect/></g>`), 'Diagram 1', ID)}`
    // jsdom applies no SVG <style>, so the figure's own CSS goes on the page as a browser would apply it.
    const applied = document.createElement('style')
    applied.textContent = page.querySelector('svg style')!.textContent
    page.append(applied)
    document.body.append(page)
    try {
      const outside = page.querySelector('#outside')!
      expect(getComputedStyle(outside).display).toBe('block')
      expect(getComputedStyle(outside).visibility).toBe('visible')
      expect(getComputedStyle(document.body).display).toBe('block')
      // Inside, it still styles its own parts (the check above is not looking at a style that does nothing).
      expect(getComputedStyle(page.querySelector('.ih-fig-inner')!).visibility).toBe('hidden')
    } finally {
      page.remove()
    }
  })

  it("can't move, grow, shadow or uncover its root: the root keeps only text and paint its contents inherit", () => {
    const escape = 'position: fixed; inset: 0; top: 0; z-index: 9999; width: 100vw; height: 100vh; margin: -500px; transform: scale(10); ' +
      'box-shadow: 0 0 0 9999px currentcolor; outline: 9999px solid; filter: drop-shadow(500px 500px 0 currentcolor); overflow: visible; ' +
      'clip-path: none; display: block; font-weight: 600; stroke-width: 2'
    const out = tidy(`<style>#${ID} { ${escape} } svg { ${escape} } :root { ${escape} }</style><rect/>`, `style="${escape}"`)
    const root = rulesOf(out).filter(r => r.selectorText.startsWith(`#${ID}:is(`))
    expect(root.length).toBeGreaterThan(0)
    for (const rule of root) expect(props(rule).filter(p => !/^(font|stroke|line-height)/.test(p)), rule.cssText).toEqual([])
    expect(out.getAttribute('style')).toMatch(/^font-weight:600;stroke-width:2;max-width:none;overflow:hidden$/)
  })

  it("keeps Mermaid's own styling: the root's font and fill, its parts' fill, stroke and markers", () => {
    const out = tidy(`<style>#${ID}{font-family:Geist;font-size:16px;fill:currentcolor;}#${ID} .node rect{fill:none;stroke:currentcolor;stroke-width:1px;}` +
      `#${ID} .flowchart-link{stroke-dasharray:3 3;marker-end:url(#${ID}_arrow)}</style><marker id="${ID}_arrow"/><g class="node"><rect/></g>`)
    const text = rulesOf(out).map(r => r.cssText).join('\n')
    expect(text).toContain(`#${ID}:is(#${ID})`)
    expect(text).toMatch(/font-family: ?Geist/)
    expect(text).toContain(`:is(#${ID} *):is(#${ID} .ih-fig-node rect)`)
    expect(text).toMatch(/stroke-width: ?1px/)
    expect(text).toMatch(new RegExp(`marker-end: ?url\\("?#${ID}_arrow"?\\)`))
  })

  it('refuses CSS that would not stay held to the figure once written back', () => {
    // A reference that closes its own rule and opens another: the second one is read back outside the figure.
    const escape = () => '#x)} .app{fill:none'
    expect(() => scopeCss('.a { fill: url(#x) }', ID, escape)).toThrow(DiagramError)
  })
})

// Round 1 (GPT, Sonnet): the figure was safe as HTML but not as a standalone .svg: an `xmlns` on a child could put HTML
// (a <video>) into it, `xml:base` could rebase its references, and a prefix could spell `svg:script` or an XLink address.
describe('tidySvg: the same safe figure as HTML and as XML', () => {
  const HOSTILE: [string, string][] = [
    ['an XHTML namespace on a child', '<g xmlns="http://www.w3.org/1999/xhtml"><video src="/fetch-probe/video"></video><rect/></g>'],
    ['xml:base', '<g xml:base="https://evil.example/"><use href="#a"/></g>'],
    ['a prefix for SVG', '<g xmlns:svg="http://www.w3.org/2000/svg"><svg:script>alert(1)</svg:script><svg:image href="/x"/></g>'],
    ['an XLink address', '<use xlink:href="https://evil.example/s.svg#a"/><use xmlns:x="http://www.w3.org/1999/xlink" x:href="/x"/>'],
    ['XML namespaces on attributes', '<g xmlns:xlink="http://www.w3.org/1999/xlink" xml:space="preserve" xml:lang="en"><rect/></g>'],
    ['text XML refuses', '<text>a ]]&gt; b &lt;c&gt; d e \u0001</text>'],
  ]

  it.each(HOSTILE)('%s: the HTML reading is inert, and the XML reading has no script, other namespace or outside reference', (_, inner) => {
    const out = tidySvg(svg(inner), 'Diagram 1', ID)
    expect(readsTheSame(out)).toBe(true)

    const html = document.createElement('template')
    html.innerHTML = out
    const htmlEls = [...html.content.querySelectorAll('*')]
    expect(htmlEls.filter(el => el.namespaceURI !== 'http://www.w3.org/2000/svg').map(el => el.localName)).toEqual([])
    expect(htmlEls.map(el => el.localName).filter(n => /script|image|video|foreignobject|^a$/i.test(n))).toEqual([])

    const xml = new DOMParser().parseFromString(out, 'image/svg+xml')
    expect(xml.getElementsByTagName('parsererror')).toHaveLength(0)
    const xmlEls = [xml.documentElement, ...xml.documentElement.querySelectorAll('*')]
    expect(xmlEls.filter(el => el.namespaceURI !== 'http://www.w3.org/2000/svg').map(el => el.nodeName)).toEqual([])
    expect(xmlEls.map(el => el.localName).filter(n => /script|image|video|foreignobject|^a$/i.test(n))).toEqual([])
    const attrs = xmlEls.flatMap(el => [...el.attributes].map(a => ({ el, a })))
    expect(attrs.filter(({ el, a }) => a.namespaceURI !== null && !(el === xml.documentElement && a.name === 'xmlns')).map(({ a }) => a.name)).toEqual([])
    expect(attrs.filter(({ a }) => /href$/i.test(a.name) && !a.value.startsWith('#')).map(({ a }) => a.value)).toEqual([])
    expect(attrs.filter(({ a }) => /^on/i.test(a.name) || /evil\.example|fetch-probe/.test(a.value)).map(({ a }) => a.name)).toEqual([])
  })

  it('keeps a #fragment XLink reference, written as a plain href', () => {
    const out = tidy('<defs><path id="p"/></defs><use xlink:href="#p"/>')
    expect(out.querySelector('use')!.getAttribute('href')).toBe(`#${ID}-p`)
    expect([...out.querySelector('use')!.attributes].map(a => a.name)).toEqual(['href'])
  })

  it('keeps the text as written, in both readings', () => {
    const out = tidySvg(svg('<text>a ]]&gt; b &lt;c&gt; d e</text>'), 'Diagram 1', ID)
    const xml = new DOMParser().parseFromString(out, 'image/svg+xml')
    expect(xml.querySelector('text')!.textContent).toBe('a ]]> b <c> d e')
  })

  it.each([
    ['an entity XML does not know', '<svg xmlns="http://www.w3.org/2000/svg"><text>a&nbsp;b</text></svg>'],
    ['a child in another namespace in XML', '<svg xmlns="http://www.w3.org/2000/svg"><g xmlns="http://www.w3.org/1999/xhtml"></g></svg>'],
    ['a prefixed element', '<svg xmlns="http://www.w3.org/2000/svg" xmlns:s="http://www.w3.org/2000/svg"><s:script>x</s:script></svg>'],
    ['an attribute with a namespace', '<svg xmlns="http://www.w3.org/2000/svg"><g xml:base="/x"></g></svg>'],
    ['an outside href', '<svg xmlns="http://www.w3.org/2000/svg"><use href="/x"></use></svg>'],
  ])('refuses markup the two readings disagree on, or either reading finds unsafe: %s', (_, markup) => {
    expect(readsTheSame(markup)).toBe(false)
  })
})

// Round 3 (GPT, High): the figure kept the classes it was sent, so a class of the app's (`fixed inset-0`) on its root could
// lay it over the app's controls. Now the root has none, and every other class is the figure's own.
describe('tidySvg: no class of the app applies to the figure', () => {
  it("keeps no class on the root, and prefixes every class inside, in the markup and in the figure's CSS alike", () => {
    const out = tidy(`<style>.node rect, g.edge > path:not(.x) { stroke-width: 2px } [class~="node"] { fill: none } .fixed { stroke-width: 3px }</style>` +
      '<g class="node fixed inset-0"><rect class="z-50"/></g>', 'class="fixed inset-0 z-50 h-screen w-screen"')
    expect(out.hasAttribute('class')).toBe(false)
    expect(out.querySelector('g')!.getAttribute('class')).toBe('ih-fig-node ih-fig-fixed ih-fig-inset-0')
    expect(out.querySelector('rect')!.getAttribute('class')).toBe('ih-fig-z-50')
    const css = out.querySelector('style')!.textContent ?? ''
    expect(css).toContain('.ih-fig-node rect')
    expect(css).toContain('g.ih-fig-edge > path:not(.ih-fig-x)')
    expect(css).toContain('.ih-fig-fixed')
    expect(css).not.toMatch(/\.(?!ih-fig-)[A-Za-z_-]/)
  })

  it('an app class rule, on a page that holds the figure, applies to none of it', () => {
    const page = document.createElement('div')
    page.innerHTML = '<style>.fixed { position: fixed } .hidden { display: none }</style>' +
      tidySvg(svg('<g class="hidden"><rect class="fixed"/></g>', 'class="fixed hidden"'), 'Diagram 1', ID)
    document.body.append(page)
    try {
      for (const el of page.querySelectorAll('svg, svg *')) {
        expect(getComputedStyle(el).position, el.localName).not.toBe('fixed')
        expect(getComputedStyle(el).display, el.localName).not.toBe('none')
      }
    } finally {
      page.remove()
    }
  })

  it.each([
    ['.a', '.ih-fig-a'], ['g.a.b', 'g.ih-fig-a.ih-fig-b'], ['.a > .b ~ .c + .d', '.ih-fig-a > .ih-fig-b ~ .ih-fig-c + .ih-fig-d'],
    [':not(.a):is(.b, .c)', ':not(.ih-fig-a):is(.ih-fig-b, .ih-fig-c)'], ['[title=".a"].b', '[title=".a"].ih-fig-b'],
    ["[title='.a'] .b", "[title='.a'] .ih-fig-b"], ['.\\31 23', '.ih-fig-\\31 23'], ['.-a', '.ih-fig--a'], ['#x.a', '#x.ih-fig-a'],
    ['#x', '#x'], ['rect', 'rect'],
  ])('prefixes the classes of %s', (selector, out) => {
    expect(prefixSelectorClasses(selector)).toBe(out)
  })
})

// Round 3 (Sonnet, Medium): an id or a #fragment inside the figure could take or draw an element of the app's, or of
// another figure's. Each id is the figure's own (its id, then `-` or `_`), or renamed to; a reference that points
// anywhere else goes.
describe("tidySvg: the figure's ids and references stay its own", () => {
  it("renames an id that isn't the figure's own (the app's `root`, another figure's `ih-diagram-2`), and keeps Mermaid's own", () => {
    const out = tidy(`<g id="root"><rect id="ih-diagram-2"/><rect id="${ID}-node-A"/><marker id="${ID}_arrow"/></g>`)
    expect(all(out).map(el => el.getAttribute('id'))).toEqual([ID, `${ID}-root`, `${ID}-ih-diagram-2`, `${ID}-node-A`, `${ID}_arrow`])
    expect(readsTheSame(tidySvg(svg('<g id="root"><rect id="ih-diagram-2"/></g>'), 'Diagram 1', ID))).toBe(true)
  })

  it("drops a reference to an element that isn't in the figure: `<use href=\"#app-id\">`, url(#app-id), in attributes and CSS", () => {
    const out = tidy('<use href="#app-id"/><use xlink:href="#ih-diagram-2"/><path id="p" fill="url(#app-id)" style="stroke:url(#app-id);opacity:0.5"/>' +
      '<style>.a { filter: url(#app-id); opacity: 0.4 } #app-id { fill: none }</style>')
    expect(attrValues(out).join(' ')).not.toMatch(/app-id|#ih-diagram-2/)
    expect([...out.querySelectorAll('use')].map(u => u.hasAttribute('href'))).toEqual([false, false])
    expect(out.querySelector(`#${ID}-p`)!.getAttribute('style')).toBe('opacity:0.5')
    const css = out.querySelector('style')!.textContent ?? ''
    expect(css).toContain('opacity:0.4')
    expect(css).not.toMatch(/url\(/)
  })

  it('keeps a reference to the figure\'s own element, written with its renamed id, in attributes, style and CSS selectors', () => {
    const out = tidy('<marker id="m"/><use href="#m"/><path marker-end="url(#m)" style="filter:url(&quot;#m&quot;)"/><style>#m { fill: none }</style>')
    expect(out.querySelector('use')!.getAttribute('href')).toBe(`#${ID}-m`)
    expect(out.querySelector('path')!.getAttribute('marker-end')).toBe(`url(#${ID}-m)`)
    expect(out.querySelector('path')!.getAttribute('style')).toMatch(new RegExp(`filter:url\\("?#${ID}-m"?\\)`))
    expect(out.querySelector('style')!.textContent).toContain(`#${ID}-m`)
    expect(out.querySelector('style')!.textContent).not.toMatch(/#m\b/)
  })

  it('drops attributes that point a screen reader at other elements by id', () => {
    const out = tidy('<g aria-labelledby="app-heading" aria-describedby="x" aria-owns="y"><rect/></g>')
    expect(attrValues(out).filter(a => /^aria-(labelledby|describedby|owns)/.test(a))).toEqual([])
  })

  it("drops a reference that only looks like the figure's own: an id with its prefix that no element of it holds", () => {
    const out = tidy(`<use href="#${ID}-missing"/><path fill="url(#${ID}_missing)"/><style>.a { filter: url(#${ID}-missing); opacity: 0.4 }</style>`)
    expect(out.querySelector('use')!.hasAttribute('href')).toBe(false)
    expect(out.querySelector('path')!.hasAttribute('fill')).toBe(false)
    expect(out.querySelector('style')!.textContent).not.toMatch(/url\(/)
  })

  // Round 3 (GPT, Medium): a raw `a` renamed to `ih-diagram-1-a` and a raw `ih-diagram-1-a` used to be written with the
  // same id, so a reference to either could draw the other.
  it('writes every id once: a renamed id that one of its own already holds takes a number, and each reference keeps its element', () => {
    const out = tidy(`<rect id="a" width="1"/><rect id="${ID}-a" width="2"/><use href="#a"/><use href="#${ID}-a"/><path marker-end="url(#a)"/>`)
    const ids = all(out).map(el => el.getAttribute('id')).filter(Boolean)
    expect(new Set(ids).size).toBe(ids.length)
    const width = (href: string) => out.querySelector(`[id="${href.slice(1)}"]`)!.getAttribute('width')
    const [toA, toOwn] = [...out.querySelectorAll('use')].map(u => u.getAttribute('href')!)
    expect(width(toA!)).toBe('1')
    expect(width(toOwn!)).toBe('2')
    expect(out.querySelector('path')!.getAttribute('marker-end')).toBe(`url(${toA})`)
  })

  it('keeps an id written twice on its first element only, where the browser finds it', () => {
    const out = tidy('<rect id="a" width="1"/><rect id="a" width="2"/><use href="#a"/>')
    expect([...out.querySelectorAll('rect')].map(r => r.getAttribute('id'))).toEqual([`${ID}-a`, null])
    expect(out.querySelector('use')!.getAttribute('href')).toBe(`#${ID}-a`)
  })

  it("reads as unsafe a figure whose id or reference isn't its own", () => {
    const safe = (inner: string) => readsTheSame(`<svg xmlns="http://www.w3.org/2000/svg" id="${ID}" viewBox="0 0 1 1">${inner}</svg>`)
    expect(safe(`<rect id="${ID}-a"/><use href="#${ID}-a"/>`)).toBe(true)
    expect(safe('<rect id="root"/>')).toBe(false)
    expect(safe('<use href="#app-id"/>')).toBe(false)
    expect(safe('<rect fill="url(#app-id)"/>')).toBe(false)
    expect(safe('<g aria-labelledby="app-heading"/>')).toBe(false)
    // Round 3 (GPT): an id written twice, or a reference to an id the figure doesn't hold (its prefix is not enough).
    expect(safe(`<rect id="${ID}-a"/><rect id="${ID}-a"/>`)).toBe(false)
    expect(safe(`<rect id="${ID}-a"/><use href="#${ID}-b"/>`)).toBe(false)
    expect(safe(`<rect id="${ID}-a"/><rect fill="url(#${ID}-b)"/>`)).toBe(false)
    expect(safe(`<rect id="${ID}-a"/><style>:is(#${ID} *):is(.x){filter:url(#${ID}-b)}</style>`)).toBe(false)
  })

  // Round 3 (Sonnet): the attributes were a list of what to drop, so `tabindex`, `autofocus`, `role`, `aria-live` and any
  // `data-*` reached the app's page (focus stops, live regions, `[data-composer]` for the app's own selectors).
  it('keeps listed attributes alone: no focus, role, live region or data attribute of the app reaches the page', () => {
    const out = tidy('<g tabindex="0" autofocus="" role="button" aria-live="assertive" aria-hidden="true" data-composer="" data-md-diagram="" focusable="true" title="x" data-look="neo" data-color-id="color-1" transform="translate(1,2)"><rect width="3" stroke-width="2"/></g>')
    const g = out.querySelector('g')!
    expect([...g.attributes].map(a => a.name).sort()).toEqual(['data-color-id', 'data-look', 'transform'])
    expect([...out.querySelector('rect')!.attributes].map(a => a.name).sort()).toEqual(['stroke-width', 'width'])
    const safe = (attrs: string) => readsTheSame(`<svg xmlns="http://www.w3.org/2000/svg" id="${ID}" viewBox="0 0 1 1"><g ${attrs}/></svg>`)
    expect(safe('data-look="neo"')).toBe(true)
    for (const attrs of ['tabindex="0"', 'autofocus=""', 'role="button"', 'aria-live="polite"', 'aria-label="x"', 'data-composer=""']) expect(safe(attrs), attrs).toBe(false)
  })

  // Round 3 (Sonnet): `url("#app-id" x)` slipped past the fragment pattern, so it stayed whole.
  it('drops a url() that is not a lone #fragment, in an attribute and in any value the check reads', () => {
    const out = tidy(`<marker id="m"/><path id="p1" fill='url("#app-id" x)'/><path id="p2" fill='url("#m" x)'/>`)
    expect(out.querySelector(`#${ID}-p1`)!.hasAttribute('fill')).toBe(false)
    expect(out.querySelector(`#${ID}-p2`)!.hasAttribute('fill')).toBe(false)
    // A style attribute's value is the browser's parse of it first (a browser drops the declaration; jsdom's parser
    // rewrites it), and then the same check.
    expect(localUrls('url("#app-id" x)', f => f)).toBeNull()
    expect(localUrls('url(#m) url(/x)', f => f)).toBeNull()
    expect(localUrls('url( "#m" )', f => f)).toBe('url(#m)')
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
  // the app's thread (a browser may run the frame in the page's own process). A refusal that came after that pattern
  // would run past this test's timeout.
  it('still refuses a very long style line, at once, with a typed reason', () => {
    let err: unknown
    try { checkSource(`flowchart LR\n${'style:#'.repeat(715)}`) } catch (e) { err = e }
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

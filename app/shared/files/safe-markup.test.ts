// The HTML stamp and the SVG clean-up (S-20), case by case: each known way an SVG runs script or reaches out, and where
// the CSP tag goes in an HTML file. The generated cases are in safe-markup.property.test.ts.
import { describe, expect, it } from 'vitest'
import { HTML_CSP_META, HTML_FILE_CSP, cleanCss, cleanSvg, safeMarkup, stampHtml } from './safe-markup.ts'
import { sniffType } from './sniff.ts'
import demo from '../../public-demo/library/weekly-numbers-dashboard.html?raw'

const NS = 'xmlns="http://www.w3.org/2000/svg"'

describe('stampHtml', () => {
  it('puts the no-network CSP right after the doctype, keeping everything else byte for byte', () => {
    const page = '<!DOCTYPE html>\n<html><head><script>document.title = "x"</script></head><body>hi</body></html>'
    expect(stampHtml(page)).toBe(`<!DOCTYPE html>${HTML_CSP_META}\n<html><head><script>document.title = "x"</script></head><body>hi</body></html>`)
  })

  it('puts it first when there is no doctype, after a byte order mark, and before a comment that never closes', () => {
    expect(stampHtml('<p>hi</p>')).toBe(`${HTML_CSP_META}<p>hi</p>`)
    expect(stampHtml('\ufeff<p>hi</p>')).toBe(`\ufeff${HTML_CSP_META}<p>hi</p>`)
    expect(stampHtml('<!-- open <script>x</script>')).toBe(`${HTML_CSP_META}<!-- open <script>x</script>`)
    expect(stampHtml('<!DOCTYPE html')).toBe(`${HTML_CSP_META}<!DOCTYPE html`)
  })

  it('skips comments and processing instructions that lead to a doctype', () => {
    expect(stampHtml('<!-- a --> <?x y?>\n<!doctype HTML><p>')).toBe(`<!-- a --> <?x y?>\n<!doctype HTML>${HTML_CSP_META}<p>`)
  })

  it('changes nothing the second time, and the stamped page still sniffs as HTML', () => {
    for (const page of ['<p>x</p>', '<!DOCTYPE html><html>', '\ufeff<div>', '<!-- c --><table>']) {
      const once = stampHtml(page)
      expect(stampHtml(once)).toBe(once)
      expect(sniffType(new TextEncoder().encode(once), 'page.html')).toBe('text/html')
    }
  })

  it('a page that brings its own looser policy keeps ours too (the browser enforces both)', () => {
    const loose = '<meta http-equiv="Content-Security-Policy" content="default-src *"><script>fetch("https://x.test")</script>'
    expect(stampHtml(loose).startsWith(HTML_CSP_META)).toBe(true)
  })

  it('the demo Library\'s sample dashboard is saved as a stamp would leave it', () => {
    expect(demo.startsWith(`<!DOCTYPE html>${HTML_CSP_META}`)).toBe(true)
    expect(stampHtml(demo)).toBe(demo)
  })

  it('names no outside source and allows no fetch, form post or base address', () => {
    expect(HTML_FILE_CSP).toBe("default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'")
  })
})

describe('cleanSvg', () => {
  it('keeps a plain drawing as it is, adding only the SVG namespace when it is missing', () => {
    const svg = `<svg ${NS} viewBox="0 0 10 10"><rect x="1" y="1" width="8" height="8" fill="#c33"/><text x="1" y="9">A &amp; B</text></svg>`
    expect(cleanSvg(svg)).toBe(svg)
    expect(cleanSvg('<svg viewBox="0 0 1 1"><circle r="1"/></svg>')).toBe(`<svg ${NS} viewBox="0 0 1 1"><circle r="1"/></svg>`)
  })

  it('drops script and foreignObject with everything inside them, however they are written', () => {
    expect(cleanSvg(`<svg ${NS}><script>alert(1)</script><g/></svg>`)).toBe(`<svg ${NS}><g/></svg>`)
    expect(cleanSvg(`<svg ${NS}><foreignObject><div xmlns="http://www.w3.org/1999/xhtml"><script>x</script></div></foreignObject></svg>`)).toBe(`<svg ${NS}></svg>`)
    expect(cleanSvg(`<svg ${NS} xmlns:h="http://www.w3.org/1999/xhtml"><h:script>x</h:script><SCRIPT>y</SCRIPT></svg>`)).toBe(`<svg ${NS}></svg>`)
    expect(cleanSvg(`<svg ${NS}><script><![CDATA[alert(1)]]></script></svg>`)).toBe(`<svg ${NS}></svg>`)
  })

  it('drops every event handler, in any case', () => {
    expect(cleanSvg(`<svg ${NS} onload="a()"><rect onClick="b()" ONMOUSEOVER='c()' width="1"/></svg>`)).toBe(`<svg ${NS}><rect width="1"/></svg>`)
  })

  it('keeps an href only to a fragment or an inline picture', () => {
    const png = 'data:image/png;base64,iVBORw0KGgo='
    const svg = `<svg ${NS} xmlns:xlink="http://www.w3.org/1999/xlink">` +
      '<a href="javascript:alert(1)"><text>a</text></a><a xlink:href=" JavaScript:x"/><use href="#dot"/><use href="other.svg#dot"/>' +
      `<image href="https://x.test/p.png"/><image xlink:href="${png}"/><image href="data:image/svg+xml,&lt;svg onload=x&gt;"/><a HREF="http://x.test"/></svg>`
    expect(cleanSvg(svg)).toBe(`<svg ${NS} xmlns:xlink="http://www.w3.org/1999/xlink"><a><text>a</text></a><a/><use href="#dot"/><use/><image/><image xlink:href="${png}"/><image/><a/></svg>`)
  })

  it('adds the XLink namespace when an xlink attribute stays and the root lacks it', () => {
    expect(cleanSvg('<svg><use xlink:href="#a"/></svg>')).toBe(`<svg ${NS} xmlns:xlink="http://www.w3.org/1999/xlink"><use xlink:href="#a"/></svg>`)
  })

  it('turns every outside url() into none, in attributes and in a style, escapes and comments included', () => {
    expect(cleanSvg(`<svg ${NS}><rect fill="url(#g)" stroke="url(https://x.test/a)" style="filter:url( 'http://x.test' )"/></svg>`))
      .toBe(`<svg ${NS}><rect fill="url(#g)" stroke="none" style="filter:none"/></svg>`)
    const style = `<svg ${NS}><style>@import "https://x.test/a.css"; .a{background:u\\72l(https://x.test)} .b{fill:url(#g)} .c{background:ur/**/l(x)}</style></svg>`
    const out = cleanSvg(style)!
    // The @import is disabled (its string stays, inert); no url() names an outside address.
    expect(out).not.toMatch(/url\(\s*['"]?[a-z]+:/i)
    expect(out).not.toMatch(/@import/i)
    expect(out).toContain('.b{fill:url(#g)}')
    expect(out).toContain('@blocked')
  })

  it('cleans a style whose text is split by a comment or CDATA as one piece', () => {
    const out = cleanSvg(`<svg ${NS}><style>.a{background:ur<!-- -->l(https://x.test/a)}</style><style><![CDATA[.b{background:u]]>rl(https://x.test/b)}</style></svg>`)!
    expect(out).not.toContain('https://')
  })

  it('drops an animation that sets an address or a handler, and keeps one that moves a shape', () => {
    const svg = `<svg ${NS}><a><set attributeName="href" to="javascript:alert(1)"/><animate attributeName="xlink:href" values="javascript:x"/><set attributeName="onclick" to="x()"/><text>t</text></a>` +
      '<animate attributeName="x" from="0" to="10" dur="1s"/></svg>'
    expect(cleanSvg(svg)).toBe(`<svg ${NS}><a><text>t</text></a><animate attributeName="x" from="0" to="10" dur="1s"/></svg>`)
  })

  it('drops comments, processing instructions (an outside stylesheet), and a doctype with its own entities', () => {
    const svg = '<?xml version="1.0"?><?xml-stylesheet href="https://x.test/s.css"?><!DOCTYPE svg [<!ENTITY x "<script>alert(1)</script>">]>' +
      `<svg ${NS}><!-- note --><text>&x;</text></svg>`
    expect(cleanSvg(svg)).toBe(`<svg ${NS}><text>&amp;x;</text></svg>`)
  })

  it('escapes text and attributes again, closes what was left open and drops what follows the root', () => {
    expect(cleanSvg(`<svg ${NS}><text a="1 < 2 &quot;q&quot;">x < y &lt;b&gt;</text><g><g></svg><script>x</script>`))
      .toBe(`<svg ${NS}><text a="1 &lt; 2 &quot;q&quot;">x &lt; y &lt;b&gt;</text><g><g></g></g></svg>`)
    expect(cleanSvg(`<svg ${NS}><g>`)).toBe(`<svg ${NS}><g></g></svg>`)
  })

  it('drops attributes of other namespaces and xml:base, and keeps xml:space', () => {
    expect(cleanSvg(`<svg ${NS} xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" inkscape:version="1" xml:base="https://x.test/" xml:space="preserve"><sodipodi:namedview/></svg>`))
      .toBe(`<svg ${NS} xml:space="preserve"></svg>`)
  })

  it('refuses a file whose first element is not svg', () => {
    expect(cleanSvg('<!DOCTYPE svg><html><script>x</script></html>')).toBeNull()
    expect(cleanSvg('no tags at all')).toBeNull()
  })

  it('changes nothing the second time, and the result still sniffs as SVG', () => {
    for (const svg of [`<svg ${NS}><style>.a{fill:url(#b)}</style><rect/></svg>`, '<?xml version="1.0"?><svg><g><path d="M0 0"/>', '<svg onload="x"/>']) {
      const once = cleanSvg(svg)!
      expect(cleanSvg(once)).toBe(once)
      expect(sniffType(new TextEncoder().encode(once), 'pic.svg')).toBe('image/svg+xml')
    }
  })
})

describe('cleanCss', () => {
  it('decodes escapes and drops every backslash, so an escaped url( is seen and an escaped backslash rebuilds nothing', () => {
    expect(cleanCss('a{b:\\75 rl(https://x.test)}')).toBe('a{b:none}')
    expect(cleanCss('a{b:\\5c 75rl(https://x.test)}')).toBe('a{b:75rl(https://x.test)}')
    expect(cleanCss('a{b:URL(data:image/png;base64,AAAA)}')).toBe('a{b:URL(data:image/png;base64,AAAA)}')
    expect(cleanCss('a{b:image-set("x.png" 1x); c: src("y")}')).toBe('a{b:blocked("x.png" 1x); c: blocked("y")}')
  })
})

describe('safeMarkup', () => {
  it('stamps HTML, cleans SVG and throws for any other type', () => {
    expect(safeMarkup('text/html', '<p>')).toBe(`${HTML_CSP_META}<p>`)
    expect(safeMarkup('image/svg+xml', '<svg onload="x"/>')).toBe(`<svg ${NS}/>`)
    expect(() => safeMarkup('text/plain', 'x')).toThrow()
  })
})

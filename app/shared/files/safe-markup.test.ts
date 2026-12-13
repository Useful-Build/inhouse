// The HTML stamp and the SVG clean-up, case by case: each known way an SVG runs script or reaches out, and where
// the CSP tag goes in an HTML file. The generated cases are in safe-markup.property.test.ts.
import { describe, expect, it } from 'vitest'
import { HTML_CSP_META, HTML_FILE_CSP, HTML_PREVIEW_LINKS, HTML_PREVIEW_STAMP, HTML_PREVIEW_STORAGE, HTML_STAMP, PAGE_CSP, PAGE_SANDBOX, PAGE_SOURCES, cleanCss, cleanSvg, previewHtml, safeMarkup, stampHtml } from './safe-markup.ts'
import { sniffType } from './sniff.ts'
import demoDashboard from '../../public-demo/library/weekly-numbers-dashboard.html?raw'
import demoRefunds from '../../public-demo/library/refunds-chart.html?raw'
import headersFile from '../../public/_headers?raw'

const NS = 'xmlns="http://www.w3.org/2000/svg"'

describe('stampHtml', () => {
  it('puts the no-network CSP right after the doctype, keeping everything else byte for byte', () => {
    const page = '<!DOCTYPE html>\n<html><head><script>document.title = "x"</script></head><body>hi</body></html>'
    expect(stampHtml(page)).toBe(`<!DOCTYPE html>${HTML_STAMP}\n<html><head><script>document.title = "x"</script></head><body>hi</body></html>`)
  })

  it('puts it first when there is no doctype, after a byte order mark, and before a comment that never closes', () => {
    expect(stampHtml('<p>hi</p>')).toBe(`${HTML_STAMP}<p>hi</p>`)
    expect(stampHtml('\ufeff<p>hi</p>')).toBe(`\ufeff${HTML_STAMP}<p>hi</p>`)
    expect(stampHtml('<!-- open <script>x</script>')).toBe(`${HTML_STAMP}<!-- open <script>x</script>`)
    expect(stampHtml('<!DOCTYPE html')).toBe(`${HTML_STAMP}<!DOCTYPE html`)
  })

  // Well-formed comments and `<?` leads before a doctype keep it, so the page keeps standards mode.
  it('puts it after the doctype when only whitespace, closed comments and <? leads come first', () => {
    expect(stampHtml('<!-- a --> <?x y?>\n<!doctype HTML><p>')).toBe(`<!-- a --> <?x y?>\n<!doctype HTML>${HTML_STAMP}<p>`)
    expect(stampHtml('<?xml version="1.0"?>\n<!-- licence -->\n<!DOCTYPE html><p>')).toBe(`<?xml version="1.0"?>\n<!-- licence -->\n<!DOCTYPE html>${HTML_STAMP}<p>`)
    expect(stampHtml('<!-- a --!><!---x--><!doctype html>')).toBe(`<!-- a --!><!---x--><!doctype html>${HTML_STAMP}`)
  })

  // A comment closes at its first terminator, so a doctype written later, inside a script, is no doctype.
  it('never reads a comment past its first terminator to reach a doctype in a script', () => {
    const run = 'fetch("https://evil.test")'
    for (const page of [
      `<!-- a --><script>/*--> <!doctype html>*/${run}</script>`,
      `<!--x--!><script>/*--> <!doctype html>*/${run}</script>`,
      `<?x?><script>/*?> <!doctype html>*/${run}</script>`,
    ]) expect(stampHtml(page), JSON.stringify(page)).toBe(`${HTML_STAMP}${page}`)
  })

  // Leads a scan could skip but the HTML parser doesn't. Each ran its script with no
  // CSP when the stored file was opened from a disk: the stamp landed after a doctype the parser never saw as one.
  it('puts it at the very start when a lead the parser reads differently (`<!-->`, an early `>`, non-ASCII whitespace) stands before a doctype', () => {
    const run = 'fetch("https://evil.test")'
    const leads = [
      `<?x><script>/*?> <!doctype html>*/${run}</script>`,
      `<!--><script>/*--> <!doctype html>*/${run}</script>`,
      `<!---><script>/*--> <!doctype html>*/${run}</script>`,
      `<!--x--!><script>/*--> <!doctype html>*/${run}</script>`,
      `\u00a0<!DOCTYPE html><script>${run}</script>`,
      `\v<!DOCTYPE html><script>${run}</script>`,
    ]
    for (const page of leads) {
      expect(stampHtml(page), JSON.stringify(page)).toBe(`${HTML_STAMP}${page}`)
      expect(stampHtml(`\ufeff${page}`)).toBe(`\ufeff${HTML_STAMP}${page}`)
    }
    // ASCII whitespace before a doctype is what the parser skips too, so the stamp still goes after the doctype.
    expect(stampHtml(' \t\n\f\r<!doctype html><p>')).toBe(` \t\n\f\r<!doctype html>${HTML_STAMP}<p>`)
  })

  it('keeps a stamp only where it would put one', () => {
    for (const misplaced of [`<!-- c -->${HTML_STAMP}<script>x</script>`, `<?x?>${HTML_STAMP}<p>`, `\u00a0<!doctype html>${HTML_STAMP}<p>`, ` ${HTML_STAMP}<p>`]) {
      expect(stampHtml(misplaced), JSON.stringify(misplaced)).toBe(`${HTML_STAMP}${misplaced}`)
    }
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


  // A CSP doesn't cover WebRTC, so a page could still send data through a peer connection's
  // ICE and STUN traffic. The stamp turns DNS prefetch off and takes the constructors away before any script of the page.
  it('stamps the CSP first, then no DNS prefetch and a script that takes WebRTC away for good', () => {
    expect(HTML_STAMP.startsWith(HTML_CSP_META)).toBe(true)
    expect(HTML_STAMP).toContain('<meta http-equiv="x-dns-prefetch-control" content="off">')
    const open = HTML_STAMP.indexOf('<script>') + '<script>'.length
    const script = HTML_STAMP.slice(open, HTML_STAMP.length - '</script>'.length)
    expect(HTML_STAMP.endsWith('</script>')).toBe(true)
    const RTC = ['RTCPeerConnection', 'webkitRTCPeerConnection', 'mozRTCPeerConnection']
    const win: Record<string, unknown> = { RTCPeerConnection: class {}, webkitRTCPeerConnection: class {} }
    new Function('globalThis', script)(win)
    for (const k of RTC) {
      expect(win[k], k).toBeUndefined()
      expect(Object.getOwnPropertyDescriptor(win, k)).toMatchObject({ value: undefined, writable: false, configurable: false })
      expect(() => Object.defineProperty(win, k, { value: 1 })).toThrow(TypeError)
    }
    // The policy lets that inline script run, and keeps every frame, worker and object source closed.
    expect(HTML_FILE_CSP).toContain("script-src 'unsafe-inline'")
    expect(HTML_FILE_CSP).toMatch(/^default-src 'none';/)
    expect(HTML_FILE_CSP).not.toMatch(/frame-src|child-src|worker-src|object-src/)
  })

  it('names no outside source and allows no fetch, form post or base address', () => {
    expect(HTML_FILE_CSP).toBe("default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'")
  })
})

describe('the preview (previewHtml, PAGE_CSP, PAGE_SANDBOX)', () => {
  const BODY = '<html><body><script>document.body.textContent = "ran"</script></body></html>'

  it('swaps the stamp the save put first for the preview\'s, after a doctype or a byte order mark, and changes nothing else', () => {
    expect(previewHtml(`<!DOCTYPE html>${HTML_STAMP}${BODY}`)).toBe(`<!DOCTYPE html>${HTML_PREVIEW_STAMP}${BODY}`)
    expect(previewHtml(`\ufeff${HTML_STAMP}<p>hi</p>`)).toBe(`\ufeff${HTML_PREVIEW_STAMP}<p>hi</p>`)
    // A copy of the stamp in a comment before the doctype isn't the one in force: only the real one is swapped.
    const commented = `<!-- ${HTML_STAMP} --><!doctype html>${HTML_STAMP}<p>`
    expect(previewHtml(commented)).toBe(`<!-- ${HTML_STAMP} --><!doctype html>${HTML_PREVIEW_STAMP}<p>`)
  })

  it('leaves a page with no stamp first (none, or an older one) under its own stricter policy', () => {
    for (const page of ['<p>hi</p>', `${HTML_CSP_META}<p>hi</p>`, `<p>${HTML_STAMP}</p>`, `<!-- open ${HTML_STAMP}`]) {
      expect(previewHtml(page), page).toBe(page)
    }
  })

  it('puts its policy first, then no referrer, the WebRTC switch-off, the storage and the links rules', () => {
    expect(HTML_PREVIEW_STAMP).toBe(`<meta http-equiv="Content-Security-Policy" content="${PAGE_CSP}"><meta name="referrer" content="no-referrer">${HTML_STAMP.slice(HTML_CSP_META.length)}${HTML_PREVIEW_STORAGE}${HTML_PREVIEW_LINKS}`)
  })

  // The preview's policy, written out: what a generated page needs, and still no fetch, frame, object, worker address,
  // form post or base, and no host but the listed CDNs (cdnjs and Tailwind's) and Google Fonts.
  it('adds only the listed CDNs, Google Fonts, eval and blob: pictures to the file\'s policy', () => {
    const CDNS = 'https://cdnjs.cloudflare.com https://cdn.tailwindcss.com'
    expect(PAGE_CSP).toBe(`default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' ${CDNS}; style-src 'unsafe-inline' ${CDNS} https://fonts.googleapis.com; img-src data: blob: ${CDNS}; font-src data: ${CDNS} https://fonts.gstatic.com; media-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'`)
    expect(PAGE_CSP).not.toMatch(/frame-src|child-src|worker-src|object-src|\*|'self'|https?:(?!\/\/)/)
    const sources = PAGE_CSP.split(';').flatMap(d => d.trim().split(' ').slice(1)).filter(t => t.startsWith('https://'))
    expect(new Set(sources)).toEqual(new Set(PAGE_SOURCES))
  })

  // The demo build has no preview route: its sample pages are static files, served as route 172 serves a saved page.
  it('the demo Library\'s sample pages are kept as the preview shows a saved page, under its policy and sandbox', () => {
    for (const page of [demoDashboard, demoRefunds]) {
      expect(page.startsWith(`<!DOCTYPE html>${HTML_PREVIEW_STAMP}`)).toBe(true)
      const stored = page.replace(HTML_PREVIEW_STAMP, HTML_STAMP)
      expect(stampHtml(stored)).toBe(stored)
      expect(previewHtml(stored)).toBe(page)
    }
    const lines = headersFile.split('\n')
    const at = lines.indexOf('/library/*')
    expect(lines.slice(at + 1, at + 5).map(l => l.trim())).toEqual([
      '! Content-Security-Policy',
      `Content-Security-Policy: ${PAGE_CSP}; frame-ancestors 'self'; sandbox ${PAGE_SANDBOX}`,
      'Cross-Origin-Resource-Policy: same-origin',
      'X-DNS-Prefetch-Control: off',
    ])
  })

  it('runs in a sandbox that never shares the app\'s origin or takes its tab', () => {
    expect(PAGE_SANDBOX).toBe('allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads')
    // No dialogs either: a page can't put up a prompt that looks like the app's.
    expect(PAGE_SANDBOX).not.toMatch(/allow-same-origin|allow-top-navigation|allow-modals/)
  })

  /** The storage rule's script, run on a stand-in for the frame's window. */
  const runStorage = (win: object) => {
    const open = HTML_PREVIEW_STORAGE.indexOf('>') + 1
    new Function('globalThis', HTML_PREVIEW_STORAGE.slice(open, HTML_PREVIEW_STORAGE.length - '</script>'.length))(win)
  }
  const sandboxed = () => {
    const win = {}
    for (const k of ['localStorage', 'sessionStorage']) {
      Object.defineProperty(win, k, { configurable: true, enumerable: true, get: () => { throw new DOMException('The document is sandboxed', 'SecurityError') } })
    }
    return win as { localStorage: Storage; sessionStorage: Storage }
  }

  it('gives a sandboxed page a Storage in its memory in place of each one that throws', () => {
    const win = sandboxed()
    runStorage(win)
    const store = win.localStorage
    expect(store.getItem('tab')).toBeNull()
    store.setItem('tab', 'refunds')
    store.setItem('n', 3 as unknown as string)
    expect(store.getItem('tab')).toBe('refunds')
    expect(store.getItem('n')).toBe('3')
    expect(store.length).toBe(2)
    expect([store.key(0), store.key(1), store.key(2), store.key(-1)]).toEqual(['tab', 'n', null, null])
    store.removeItem('tab')
    expect(store.getItem('tab')).toBeNull()
    store.clear()
    expect(store.length).toBe(0)
    // Two stores, never one: what a page keeps for this tab stays out of the other.
    win.sessionStorage.setItem('tab', 'orders')
    expect(win.localStorage.getItem('tab')).toBeNull()
  })

  it('leaves a storage the page can read as it is', () => {
    const real = { getItem: () => 'kept' }
    const win = { localStorage: real, sessionStorage: real }
    runStorage(win)
    expect(win.localStorage).toBe(real)
    expect(win.sessionStorage).toBe(real)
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

  // attributeName was checked as written, then run through cleanCss, which decoded its escapes
  // into a live href or handler (and made the output change on a second pass).
  it('drops an animation whose attributeName hides an address or a handler behind an escape', () => {
    for (const an of ['h\\ref', 'h\\72 ef', 'xlink:h\\ref', 'o\\nload', 'HREF', 'style', ' href', 'x y']) {
      const svg = `<svg ${NS}><a><set attributeName="${an}" to="javascript:alert(1)"/><animate attributeName="${an}" values="x"/><text>t</text></a></svg>`
      const out = cleanSvg(svg)!
      expect(out, an).toBe(`<svg ${NS}><a><text>t</text></a></svg>`)
      expect(cleanSvg(out)).toBe(out)
    }
    const moving = `<svg ${NS}><rect><animate attributeName="stroke-width" values="1;2"/></rect></svg>`
    expect(cleanSvg(moving)).toBe(moving)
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
    expect(safeMarkup('text/html', '<p>')).toBe(`${HTML_STAMP}<p>`)
    expect(safeMarkup('image/svg+xml', '<svg onload="x"/>')).toBe(`<svg ${NS}/>`)
    expect(() => safeMarkup('text/plain', 'x')).toThrow()
  })
})

// When the side panel says a page tried to load something from the internet that Inhouse blocks: an outside address the
// page would fetch as it opens, never a link the person would follow, an inline script or an inline picture, and never
// an address under a source the preview's policy lists (a public CDN, Google Fonts).
import { describe, expect, test } from 'vitest'
import { loadsFromOutside } from './outside'

describe('loadsFromOutside', () => {
  test.each([
    ['a CDN script', '<script src="https://cdn.jsdelivr.net/npm/chart.js"></script>', true],
    ['a protocol-relative script', "<script src='//cdn.example.test/x.js'></script>", true],
    ['an http script, unquoted and in capitals', '<SCRIPT SRC=http://cdn.example.test/x.js></SCRIPT>', true],
    ['a style sheet', '<link rel="stylesheet" href="https://styles.example.test/site.css">', true],
    ['a preload with no rel words it skips', '<link rel="preload" as="font" href="https://cdn.example.test/f.woff2">', true],
    ['a picture', '<img alt="logo" src="https://example.test/logo.png">', true],
    ['a picture in a srcset', '<img src="a.png" srcset="a.png 1x, https://example.test/a@2x.png 2x">', true],
    ['a frame', '<iframe src="https://example.test/embed"></iframe>', true],
    ['a video poster', '<video poster="https://example.test/p.jpg"></video>', true],
    ['an outside url() in a style element', '<style>body { background: url("https://example.test/bg.png") }</style>', true],
    ['an @import in a style element', "<style>@import 'https://example.test/x.css';</style>", true],
    ['an outside url() in a style attribute', '<div style="background-image:url(//example.test/bg.png)"></div>', true],
    ['an SVG image by href', '<svg><image href="https://example.test/p.png"/></svg>', true],
    ['a link to another page', '<a href="https://shop.example.test/orders">Orders</a>', false],
    ['a canonical link', '<link rel="canonical" href="https://example.test/page">', false],
    ['an inline script', '<script>const u = "<img src=\'https://example.test/x.png\'>"; fetch("https://example.test")</script>', false],
    ['an inline picture', '<img src="data:image/png;base64,iVBORw0KGgo=">', false],
    ['a relative address (the same CSP stops it, but it is not the internet)', '<script src="app.js"></script><img src="/x.png">', false],
    ['an address only in a comment', '<!-- <script src="https://cdn.example.test/x.js"></script> -->', false],
    ['an address in text', '<p>See https://example.test for more.</p>', false],
    ['a quoted > before the address', '<img alt="a > b" src="https://example.test/x.png">', true],
    // The sources the preview's policy lists (PAGE_SOURCES) load, so there's nothing to explain.
    ['a listed CDN script', '<script src="https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.1/chart.umd.min.js"></script>', false],
    ['the listed CDNs, protocol-relative and with a backslash too', '<script src="//cdnjs.cloudflare.com/ajax/libs/d3/7.9.0/d3.min.js"></script><script src="\\\\cdn.tailwindcss.com"></script>', false],
    ['Google Fonts as its snippet writes it', '<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;700&display=swap" rel="stylesheet">', false],
    ['Google Fonts by @import, and a font file by url()', "<style>@import url('https://fonts.googleapis.com/css2?family=Inter');@font-face{src:url(https://fonts.gstatic.com/s/inter/v13/a.woff2)}</style>", false],
    ['a listed CDN in a srcset', '<img src="a.png" srcset="https://cdnjs.cloudflare.com/ajax/libs/flag-icons/7.2.3/flags/4x3/us.svg 2x">', false],
    ['a CDN the policy doesn\'t list', '<script src="https://unpkg.com/d3@7"></script>', true],
    ['a listed CDN over http', '<script src="http://cdnjs.cloudflare.com/ajax/libs/d3/7.9.0/d3.min.js"></script>', true],
    ['a listed CDN on another port', '<script src="https://cdnjs.cloudflare.com:8443/ajax/libs/d3/7.9.0/d3.min.js"></script>', true],
    ['a look-alike host', '<script src="https://cdnjs.cloudflare.com.example.test/d3.min.js"></script>', true],
    ['a listed source, then one that isn\'t', '<script src="https://cdnjs.cloudflare.com/ajax/libs/d3/7.9.0/d3.min.js"></script><img src="https://cdn.shop.example.test/logo.png">', true],
    ['one listed url() and one not in the same style', '<div style="background:url(https://cdnjs.cloudflare.com/ajax/libs/flag-icons/7.2.3/flags/4x3/us.svg), url(https://example.test/b.png)"></div>', true],
  ])('%s: %s', (_what, html, outside) => {
    expect(loadsFromOutside(`<!DOCTYPE html><html><head></head><body>${html}</body></html>`)).toBe(outside)
  })

  // A page is read whole when the panel opens by itself, so input that made the old pattern backtrack (seconds at 64 KB,
  // a hung tab at 5 MiB) must read in one pass. These are about 5 MiB each; the test's own timeout is the guard.
  const MIB5 = 5 * 1024 * 1024
  const big = (unit: string) => unit.repeat(Math.ceil(MIB5 / unit.length))
  test.each([
    ['unbalanced double quotes in tags', big('<a "'), false],
    ['unbalanced single quotes in tags', big("<a '"), false],
    ['a quoted value never closed', `<img alt="${big('x')}`, false],
    ['a comment never closed', `<!--${big('<script src="https://cdn.example.test/x.js"></script>')}`, false],
    ['a style element never closed, all spaces after url(', `<style>a{background:url(${big(' ')}`, false],
    ['many tags, the last one loading', `${big('<p class="a">x</p>')}<img src="https://example.test/x.png">`, true],
  ] as const)('reads a large page in one pass: %s', (_what, html, outside) => {
    expect(loadsFromOutside(html)).toBe(outside)
  })

  test.each([
    ['a quote that opens no value is part of a name, so the tag still ends', '<p "title>x</p><img src="https://example.test/x.png">', true],
    ['an unclosed value swallows the rest of the page, as in the browser', '<p title="x><img src="https://example.test/x.png">', false],
    ['the first of a repeated attribute is the one kept', '<img src="a.png" src="https://example.test/x.png">', false],
    ['a style element\'s end tag in capitals', '<STYLE>p{}</STYLE><img src="https://example.test/x.png">', true],
  ] as const)('%s', (_what, html, outside) => {
    expect(loadsFromOutside(html)).toBe(outside)
  })
})

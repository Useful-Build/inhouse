// When the side panel says a page tried to load something from the internet: an outside address the page would fetch
// as it opens, and never a link the person would follow, an inline script or an inline picture.
import { describe, expect, test } from 'vitest'
import { loadsFromOutside } from './outside'

describe('loadsFromOutside', () => {
  test.each([
    ['a CDN script', '<script src="https://cdn.jsdelivr.net/npm/chart.js"></script>', true],
    ['a protocol-relative script', "<script src='//cdn.example.test/x.js'></script>", true],
    ['an http script, unquoted and in capitals', '<SCRIPT SRC=http://cdn.example.test/x.js></SCRIPT>', true],
    ['a style sheet', '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter">', true],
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

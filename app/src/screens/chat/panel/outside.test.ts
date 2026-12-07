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
})

// S-02b: the diagram frame's script and its headers. Ways it could break, written first: the font's bytes are written so
// they could end the script or change what it does; the script is served somewhere other than where the frame's srcdoc
// page loads it; public/_headers serves it without revalidation (a release's new Mermaid never arrives) or with a
// Cross-Origin-Resource-Policy that stops the frame's opaque origin loading it; the old frame page's route is still
// served (round 3: the drawing page is srcdoc, never an address). P6: the wrapper page is not emitted, is served where
// the app loads it from, runs or loads something, or is served under the app's policy (whose `frame-ancestors 'none'`
// refuses it its frame) or a wrapper policy other than WRAPPER_POLICY.
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { DIAGRAM_FRAME_FILE, DIAGRAM_FRAME_SCRIPT_HEADERS, DIAGRAM_WRAPPER_FILE, DIAGRAM_WRAPPER_HEADERS, FONT_GLOBAL, WRAPPER_HTML, fontBanner } from './diagram-frame.ts'
import { DIAGRAM_FRAME_SCRIPT, DIAGRAM_WRAPPER_PAGE } from '../shared/diagram-types.ts'
import { WRAPPER_PAGE_POLICY, WRAPPER_POLICY } from '../src/screens/chat/markdown/diagram-policy.ts'

const headers = () => readFileSync(new URL('../public/_headers', import.meta.url), 'utf8').split('\n')

describe("the frame's script", () => {
  it('is served from /diagram-frame.js (the static file diagram-frame.js)', () => {
    expect([DIAGRAM_FRAME_SCRIPT, DIAGRAM_FRAME_FILE]).toEqual(['/diagram-frame.js', 'diagram-frame.js'])
  })

  it("starts with the font's bytes as one plain base64 string, which reads back as the same bytes", () => {
    const bytes = new Uint8Array([0, 1, 2, 250, 251, 252, 253, 254, 255, 60, 47, 115])
    const banner = fontBanner(bytes)
    expect(banner).toMatch(new RegExp(`^var ${FONT_GLOBAL}="[A-Za-z0-9+/=]*";$`))
    const read = runInNewContext(`${banner} ${FONT_GLOBAL}`) as string
    expect([...Buffer.from(read, 'base64')]).toEqual([...bytes])
  })
})

describe("the frame script's headers", () => {
  /** The lines of public/_headers' block for `path`, each as written (without its indent), or null without one. */
  const block = (path: string) => {
    const lines = headers()
    const start = lines.indexOf(path)
    if (start === -1) return null
    const out: string[] = []
    for (const line of lines.slice(start + 1)) {
      if (!/^\s/.test(line) || !line.trim()) break
      out.push(line.trim())
    }
    return out
  }

  it('public/_headers sends DIAGRAM_FRAME_SCRIPT_HEADERS with it, revalidated and with no resource policy', () => {
    expect(block(DIAGRAM_FRAME_SCRIPT)).toEqual(Object.entries(DIAGRAM_FRAME_SCRIPT_HEADERS).map(([name, value]) => `${name}: ${value}`))
    expect(DIAGRAM_FRAME_SCRIPT_HEADERS['Cache-Control']).toBe('public, max-age=0, must-revalidate')
    expect(Object.keys(DIAGRAM_FRAME_SCRIPT_HEADERS).map(k => k.toLowerCase())).not.toContain('cross-origin-resource-policy')
  })

  it("public/_headers sends the wrapper page DIAGRAM_WRAPPER_HEADERS: the wrapper's policy in place of the app's, revalidated", () => {
    expect(block(DIAGRAM_WRAPPER_PAGE)).toEqual(['! Content-Security-Policy', ...Object.entries(DIAGRAM_WRAPPER_HEADERS).map(([name, value]) => `${name}: ${value}`)])
    expect(DIAGRAM_WRAPPER_HEADERS['Content-Security-Policy']).toBe(WRAPPER_POLICY)
    expect(DIAGRAM_WRAPPER_HEADERS['Cache-Control']).toBe('public, max-age=0, must-revalidate')
    // Its own X-Robots-Tag: the deploy job drops that header from the /* block alone, so production keeps this one.
    expect(DIAGRAM_WRAPPER_HEADERS['X-Robots-Tag']).toBe('noindex, nofollow')
  })

  it('serves no frame page: the old /diagram-frame route is gone (round 3)', () => {
    expect(block('/diagram-frame')).toBeNull()
    expect(headers().join('\n')).not.toMatch(/diagram-frame\.html/)
  })
})

describe('the wrapper page', () => {
  it('is served from /diagram-wrapper (the static file diagram-wrapper.html, which static assets serve there)', () => {
    expect([DIAGRAM_WRAPPER_PAGE, DIAGRAM_WRAPPER_FILE]).toEqual(['/diagram-wrapper', 'diagram-wrapper.html'])
  })

  it('runs and loads nothing, and carries the marker the app checks before it puts the drawing frame in it', () => {
    expect(WRAPPER_HTML.startsWith('<!DOCTYPE html><html data-diagram-wrapper>')).toBe(true)
    expect(WRAPPER_HTML).not.toMatch(/<script|<link|<img|<iframe|<object|<embed|src=|href=|url\(|@import/i)
  })

  // P6 (Fable): served without its `_headers` block, the page still holds the wrapper's policy (less frame-ancestors,
  // which a meta can't carry), before anything else in it.
  it("holds the wrapper's policy itself, as its first policy, the header's less frame-ancestors", () => {
    // The page's tags in order (it is written as one string: no attribute holds a `<` or `>`).
    const tags = WRAPPER_HTML.match(/<[^>]+>/g)!
    const policies = tags.filter(t => /http-equiv="Content-Security-Policy"/i.test(t)).map(t => /content="([^"]*)"/.exec(t)?.[1])
    expect(policies).toEqual([WRAPPER_PAGE_POLICY])
    expect(WRAPPER_POLICY).toBe(`${WRAPPER_PAGE_POLICY}; frame-ancestors 'self'`)
    expect(tags.slice(0, 4)).toEqual(['<!DOCTYPE html>', '<html data-diagram-wrapper>', '<meta charset="utf-8">', `<meta http-equiv="Content-Security-Policy" content="${WRAPPER_PAGE_POLICY}">`])
  })
})

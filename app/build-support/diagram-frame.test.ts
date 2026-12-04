// S-02b: the diagram frame's page and its headers. Ways it could break, written first: a `</script` or `<!--` inside
// Mermaid's code ends or nests the inline script (the page then runs half a bundle, or text as markup); the escape lands
// outside a string and changes what the code does instead of failing the build; the page loads anything (a script or font
// by address, a missing stamp); public/_headers serves it with the site's CSP (the inline script can't run) or with a
// policy that lets it fetch, reach the app's origin or be framed by another site.
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { DIAGRAM_FRAME_FILE, DIAGRAM_FRAME_HEADERS, framePage, inlineScript } from './diagram-frame.ts'
import { HTML_STAMP, stampHtml } from '../shared/files/safe-markup.ts'
import { DIAGRAM_FRAME_URL } from '../shared/diagram-types.ts'

const script = (html: string) => /^<script>([\s\S]*)<\/script>$/i.exec(html)![1]!

describe('the frame page', () => {
  it('escapes every </script, <!-- and <script in the code, in strings, templates, regular expressions and comments, and the code means the same', () => {
    const code = 'var out = ["</script>", `<!-- x`, /<script>/.test("<script>"), "</SCRIPT", "<Script"]; /* </script> <!-- */ out'
    const safe = script(inlineScript(code))
    expect(safe).not.toMatch(/<\/script|<!--|<script/i)
    expect(runInNewContext(safe)).toEqual(runInNewContext(code))
  })

  it('fails the build when an escape would land in code (a comparison with a variable named script), rather than ship a broken page', () => {
    expect(() => inlineScript('var script = 2, a = 1; a<script')).toThrow(SyntaxError)
  })

  it('is one document that loads nothing: the no-network stamp first, the font as data, one inline script', () => {
    const page = framePage('window.ok = "</script>"', new Uint8Array([1, 2, 3]))
    expect(page.startsWith(`<!DOCTYPE html>${HTML_STAMP}`)).toBe(true)
    // Already stamped exactly where an HTML file's stamp goes, so its CSP covers everything after it.
    expect(stampHtml(page)).toBe(page)
    expect(page).toContain('src:url(data:font/woff2;base64,AQID)')
    expect(page).not.toMatch(/\s(src|href|srcset|action)=/i)
    expect(page.match(/<\/script>/g)).toHaveLength(2)
    expect(page.endsWith('<script>window.ok = "\\x3C/script>"</script>')).toBe(true)
  })

  it('is served from /diagram-frame (the static file /diagram-frame.html)', () => {
    expect([DIAGRAM_FRAME_URL, DIAGRAM_FRAME_FILE]).toEqual(['/diagram-frame', 'diagram-frame.html'])
  })
})

describe("the frame page's headers", () => {
  /** The lines of public/_headers' block for `path`, each as written (without its indent). */
  const block = (path: string) => {
    const lines = readFileSync(new URL('../public/_headers', import.meta.url), 'utf8').split('\n')
    const start = lines.indexOf(path)
    expect(start, `public/_headers has a ${path} block`).toBeGreaterThan(-1)
    const out: string[] = []
    for (const line of lines.slice(start + 1)) {
      if (!/^\s/.test(line) || !line.trim()) break
      out.push(line.trim())
    }
    return out
  }

  it('public/_headers replaces the site CSP with the frame policy, and sends the rest of DIAGRAM_FRAME_HEADERS', () => {
    expect(block(DIAGRAM_FRAME_URL)).toEqual([
      '! Content-Security-Policy',
      ...Object.entries(DIAGRAM_FRAME_HEADERS).map(([name, value]) => `${name}: ${value}`),
    ])
  })

  it('the policy has no network, keeps the frame sandboxed without the app origin, and lets only the app frame it', () => {
    const csp = DIAGRAM_FRAME_HEADERS['Content-Security-Policy']!
    const directives = Object.fromEntries(csp.split(';').map(d => d.trim().split(/\s+/)).map(([name, ...values]) => [name, values.join(' ')]))
    expect(directives).toEqual({
      'default-src': "'none'", 'script-src': "'unsafe-inline'", 'style-src': "'unsafe-inline'", 'img-src': 'data:', 'font-src': 'data:',
      'media-src': 'data:', 'connect-src': "'none'", 'form-action': "'none'", 'base-uri': "'none'", 'frame-ancestors': "'self'",
      sandbox: 'allow-scripts',
    })
  })
})

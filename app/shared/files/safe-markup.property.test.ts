// Generated SVG and HTML through the save-time clean-up. Ways it can fail, written first:
//  1. a script, a foreignObject, an event handler or an outside address survives some spelling of it (case, prefix,
//     entity, CSS escape, comment, CDATA, an unclosed tag, a doctype entity);
//  2. the output isn't a fixed point, so the Worker refuses a runner's already-clean file, or a second pass reopens a hole;
//  3. the output stops sniffing as its type, so a saved file changes type on its next save;
//  4. the HTML stamp isn't the first tag the parser reads (a lead the parser ends elsewhere, such as `<!-->`, a comment
//     run past its first terminator, or non-ASCII whitespace before a doctype, moves the doctype into the body), or it
//     changes anything but adding itself.
// Oracle: the output is read here with patterns that share no code with the cleaner. Its text is escaped by construction,
// so every `<` starts a tag, and every tag and attribute can be read with plain regular expressions.
import { fc, test } from '@fast-check/vitest'
import { expect } from 'vitest'
import { HTML_CSP_META, HTML_PREVIEW_STAMP, HTML_STAMP, cleanSvg, previewHtml, stampHtml } from './safe-markup.ts'
import { sniffType } from './sniff.ts'

const enc = new TextEncoder()
const caseOf = (s: string) => fc.array(fc.boolean(), { minLength: s.length, maxLength: s.length }).map(up => [...s].map((c, i) => (up[i] ? c.toUpperCase() : c)).join(''))

/** An outside or script address, spelled many ways. */
const badUrl = fc.oneof(
  fc.constantFrom('https://x.test/a', '//x.test/a', 'javascript:alert(1)', ' JavaScript:x', 'data:image/svg+xml,<svg onload=x>', 'data:text/html,x', 'other.svg#a', 'x.png', '&#106;avascript:x'),
  caseOf('javascript:alert(1)'),
)
const goodUrl = fc.constantFrom('#a', '#grad-1', 'data:image/png;base64,iVBORw0KGgo=')
const url = fc.oneof(badUrl, goodUrl)
/** A CSS value that may hide a url(): escapes, comments, quotes, case. */
const cssValue = fc.oneof(
  url.map(u => `url(${u})`), url.map(u => `url("${u}")`), url.map(u => `URL( '${u}' )`),
  url.map(u => `u\\72l(${u})`), url.map(u => `\\75 rl(${u})`), url.map(u => `\\5c 75rl(${u})`), url.map(u => `ur/**/l(${u})`), url.map(u => `ur\\l(${u})`),
  url.map(u => `image-set("${u}" 1x)`), url.map(u => `@import "${u}";`), url.map(u => `@\\69mport url(${u});`), fc.constantFrom('#c33', 'red', 'none', '1px solid'),
)
const handler = fc.oneof(caseOf('onload'), caseOf('onclick'), fc.constantFrom('onmouseover', 'onbegin', 'onerror'))
const attr = fc.oneof(
  url.map(u => `href="${u}"`), url.map(u => `xlink:href="${u}"`), url.map(u => `HREF='${u}'`), url.map(u => `href=${u.replace(/\s/g, '')}`),
  handler.map(h => `${h}="alert(1)"`), cssValue.map(v => `style="fill:${v.replace(/"/g, '&quot;')}"`), cssValue.map(v => `fill='${v.replace(/'/g, '&apos;')}'`),
  fc.constantFrom('width="10"', 'xml:base="https://x.test/"', 'xmlns="http://www.w3.org/1999/xhtml"', 'xmlns:h="http://www.w3.org/1999/xhtml"', 'xmlns:xlink="http://evil.test"', 'a"b="c"', 'x=', 'attributeName="href"', 'attributeName="xlink:href"', 'attributeName="onclick"',
    'attributeName="h\\ref"', 'attributeName="h\\72 ef"', 'attributeName="xlink:h\\ref"', 'attributeName="o\\nload"', 'attributeName="style"', 'attributeName="fill"'),
)
const name = fc.oneof(
  fc.constantFrom('g', 'rect', 'a', 'use', 'image', 'style', 'text', 'set', 'animate', 'feImage', 'title', 'svg'),
  caseOf('script'), caseOf('foreignObject'), fc.constantFrom('h:script', 'svg:script', 'iframe', 'object', 'embed', 'handler', 'html:div'),
)

type Node = string
const node: fc.Memo<Node> = fc.memo(n => {
  if (n <= 1) return fc.oneof(fc.string({ maxLength: 8 }), cssValue, fc.constantFrom('&x;', '&#0;', '&lt;script&gt;', '<', '>', '&', ']]>'))
  return fc.oneof(
    fc.tuple(name, fc.array(attr, { maxLength: 3 }), fc.array(node(n - 1), { maxLength: 3 }), fc.constantFrom('close', 'open', 'self', 'wrong'))
      .map(([nm, as, kids, end]) => {
        const start = `<${nm}${as.map(a => ` ${a}`).join('')}`
        if (end === 'self') return `${start}/>`
        return `${start}>${kids.join('')}${end === 'close' ? `</${nm}>` : end === 'wrong' ? '</g>' : ''}`
      }),
    node(n - 1).map(k => `<!--${k}-->`), node(n - 1).map(k => `<![CDATA[${k}]]>`), node(n - 1).map(k => `<?xml-stylesheet href="${k}"?>`),
    fc.constant('<!DOCTYPE svg [<!ENTITY x "<script>alert(1)</script>">]>'), fc.string({ maxLength: 6 }),
  )
})
const svgDoc = fc.tuple(fc.constantFrom('', '\ufeff', '<?xml version="1.0"?>\n', '<!-- c -->'), fc.array(attr, { maxLength: 3 }), fc.array(node(4), { maxLength: 4 }), fc.boolean())
  .map(([lead, as, kids, closed]) => `${lead}<svg${as.map(a => ` ${a}`).join('')}>${kids.join('')}${closed ? '</svg>' : ''}`)

const ALLOWED = /^(?:a|animate|animateMotion|animateTransform|circle|clipPath|defs|desc|ellipse|fe[A-Z][A-Za-z]+|filter|g|image|line|linearGradient|marker|mask|metadata|mpath|path|pattern|polygon|polyline|radialGradient|rect|set|stop|style|svg|switch|symbol|text|textPath|title|tspan|use|view)$/
const decode = (v: string) => v.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#9;/g, '\t').replace(/&#10;/g, '\n').replace(/&#13;/g, '\r').replace(/&amp;/g, '&')

/** Every url(...) target in a CSS text is a fragment or an inline picture; no @import, image-set or backslash is left. */
function cssIsClosed(css: string): void {
  expect(css).not.toContain('\\')
  expect(css).not.toMatch(/@import|image-set\(/i)
  for (const m of css.matchAll(/url\(\s*(['"]?)([^)]*?)\1\s*\)/gi)) expect(m[2]!.trim(), css).toMatch(/^#|^data:image\/(?:png|jpeg|jpg|gif|webp);base64,/i)
  expect(css.replace(/url\(\s*(['"]?)([^)]*?)\1\s*\)/gi, ''), css).not.toMatch(/url\(/i)
}

test.prop([svgDoc], { numRuns: 1000 })('a cleaned SVG holds only listed elements, no handler, no outside address, and is a fixed point that sniffs as SVG', (svg) => {
  const out = cleanSvg(svg)
  expect(out).not.toBeNull()
  const s = out!
  expect(s.startsWith('<svg')).toBe(true)
  expect(s).not.toMatch(/<[!?]/)
  // Only the entities the serializer writes: no entity of the file's own survives.
  expect(s).not.toMatch(/&(?!amp;|lt;|gt;|quot;|#9;|#10;|#13;)/)
  let styleOpen = false
  for (const m of s.matchAll(/<(\/?)([^\s/>]+)([^>]*)>/g)) {
    const [, closing, tag, rest] = m
    expect(tag, s).toMatch(ALLOWED)
    if (tag === 'style') styleOpen = closing === '' && !rest!.endsWith('/')
    if (closing) continue
    const attrs = [...rest!.matchAll(/\s([^\s=]+)="([^"]*)"/g)]
    expect(rest!.replace(/\s([^\s=]+)="([^"]*)"/g, '').replace(/\/$/, ''), s).toBe('')
    for (const [, an, raw] of attrs) {
      const value = decode(raw!)
      expect(an, s).not.toMatch(/^on|:on/i)
      expect(an, s).toMatch(/^(?:[A-Za-z_][\w.-]*|xlink:href|xlink:title|xml:space|xml:lang|xmlns:xlink)$/)
      if (an === 'xmlns') expect(value).toBe('http://www.w3.org/2000/svg')
      if (an === 'xmlns:xlink') expect(value).toBe('http://www.w3.org/1999/xlink')
      if (/(?:^|:)href$/i.test(an!)) expect(value, s).toMatch(/^#[^\s"'()<>\\]*$|^data:image\/(?:png|jpeg|jpg|gif|webp);base64,/i)
      else cssIsClosed(value)
      if (an === 'attributeName') expect(value, s).toMatch(/^(?!on|href$|style$)[A-Za-z][A-Za-z0-9-]*$/i)
    }
  }
  expect(styleOpen).toBe(false)
  for (const m of s.matchAll(/<style[^>]*>([^<]*)<\/style>/g)) cssIsClosed(decode(m[1]!))
  expect(cleanSvg(s)).toBe(s)
  expect(sniffType(enc.encode(s), 'pic.svg')).toBe('image/svg+xml')
})

/** What may stand before a doctype: what the parser skips (ASCII whitespace, closed comments, `<?`) and what it doesn't (other whitespace, an unclosed comment, a script), in any mix. */
const htmlLead = fc.array(fc.constantFrom('', '\ufeff', '  \n', ' \t\f\r', '\u00a0', '\v', '\u2028', '<!-- c -->', '<?x?>', '<?x>', '<!-->', '<!--->', '<!--x--!>', '<!-- open', '<script>/*', '<script>/*-->', '-->', '<!---x-->', '<!-- a --!>'), { maxLength: 4 }).map(p => p.join(''))
const htmlDoc = fc.tuple(
  htmlLead,
  fc.constantFrom('', '<!DOCTYPE html>', '<!doctype HTML>', '<!DOCTYPE html', '<!doctypehtml>', '<!DOCTYPE html >'),
  fc.constantFrom('<html><head><script>fetch("https://x.test")</script></head><body>', '<p>hi', '<div>', '<table>', '<b>', '<script>x</script>', '*/ <!doctype html>', HTML_CSP_META, HTML_STAMP, HTML_PREVIEW_STAMP),
  fc.string({ maxLength: 40 }),
).map(parts => parts.join(''))

/**
 * Where the HTML parser's leads end, done the way the parser does it (WHATWG tokenizer comment states, written apart from
 * safe-markup.ts's regex): ASCII whitespace, comments (`<!-->` and `<!--->` close at once; else the first `-->` or
 * `--!>`) and `<?` bogus comments (to the first `>`). -1 when a comment never closes.
 */
function parserLeadEnd(s: string, from: number): number {
  let i = from
  for (;;) {
    while (i < s.length && ' \t\n\f\r'.includes(s[i]!)) i++
    if (s.startsWith('<?', i)) { const end = s.indexOf('>', i); if (end < 0) return -1; i = end + 1; continue }
    if (!s.startsWith('<!--', i)) return i
    i += 4
    if (s.startsWith('>', i)) { i += 1; continue }
    if (s.startsWith('->', i)) { i += 2; continue }
    const ends = [s.indexOf('-->', i), s.indexOf('--!>', i)].filter(n => n >= 0)
    if (ends.length === 0) return -1
    const end = Math.min(...ends)
    i = end + (s.startsWith('-->', end) ? 3 : 4)
  }
}

/** Whether `prefix` is all the parser reads before the first tag goes in the head: a byte order mark, or that, its leads and a doctype. */
function stampFitsAfter(prefix: string): boolean {
  const bom = prefix.startsWith('\ufeff') ? 1 : 0
  if (prefix.length === bom) return true
  const end = parserLeadEnd(prefix, bom)
  return end >= 0 && /^<!doctype(?:[ \t\n\f\r][^>]*)?>$/i.test(prefix.slice(end))
}

test.prop([htmlDoc], { numRuns: 1000 })('a stamped HTML file carries the stamp as its first tags, adds nothing else, is a fixed point and stays HTML; its preview swaps only that stamp', (html) => {
  const out = stampHtml(html)
  // Some copy of the stamp has before it only a byte order mark, or that and the parser's leads and a doctype it reads as
  // one (stampFitsAfter), and taking that copy out gives back the input (or the input already was the output).
  const at = [...out.matchAll(new RegExp(HTML_STAMP.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'))].map(m => m.index)
  expect(at.some(i => stampFitsAfter(out.slice(0, i)) && (out === html || out.slice(0, i) + out.slice(i + HTML_STAMP.length) === html)), out).toBe(true)
  expect(stampHtml(out)).toBe(out)
  if (sniffType(enc.encode(html), 'page.html') === 'text/html') expect(sniffType(enc.encode(out), 'page.html')).toBe('text/html')
  // The preview swaps exactly the stamp the save put first for its own, and changes nothing else.
  const shown = previewHtml(out)
  expect(at.some(i => stampFitsAfter(out.slice(0, i)) && shown === out.slice(0, i) + HTML_PREVIEW_STAMP + out.slice(i + HTML_STAMP.length)), shown).toBe(true)
})

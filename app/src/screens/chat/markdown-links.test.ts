import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'
import { Markdown } from './markdown/renderer'

vi.mock('../../ui', () => ({ IconButton: () => null }))
vi.mock('./copy', () => ({ copyText: () => undefined }))

const html = (text: string, linkHosts: string[] = []) => renderToStaticMarkup(createElement(Markdown, { text, linkHosts }))
/** An answer the server checked for leaking addresses (S-26): only then does a blocked link show its address. */
const checked = (text: string, linkHosts: string[] = []) => renderToStaticMarkup(createElement(Markdown, { text, linkHosts, linksChecked: true }))
const markup = (url: string) => `[Report](${url}) <${url}> ${url} ![Chart](${url})`

test('external destinations are off by default and in-app routes stay clickable', () => {
  const out = html(`[Tools](#/tools/shopify) ${markup('https://docs.example.test/')}`)
  expect(out.match(/<a\b/g)).toHaveLength(1)
  expect(out).toContain('href="#/tools/shopify"')
  expect(out).not.toContain('<img')
})

test('unapproved schemes, ports, credentials and subdomains stay text', () => {
  const listed = 'docs.example.test'
  for (const url of [
    'javascript:void(0)', 'mailto:test@example.test', '//docs.example.test/',
    'http://docs.example.test/', 'https://docs.example.test:444/', 'https://user@docs.example.test/',
    'https://sub.docs.example.test/', 'https://docs.example.test@unlisted.example.test/',
  ]) {
    expect(html(`[Report](${url}) ![Chart](${url})`, [listed])).not.toMatch(/<(?:a|img)\b/)
  }
})

test('validates the destination of named links and images, including angle-bracket destinations and URL labels', () => {
  const url = 'https://docs.example.test/'
  const out = html(`[${url}](<https://unlisted.example.test/>) ![Chart](<https://unlisted.example.test/>) [Report](<${url}>)`, ['docs.example.test'])
  expect(out.match(/<a\b/g)).toHaveLength(1)
  expect(out).toContain('>Report</a>')
  expect(out).not.toContain('<img')
})

test.each([
  '<https://docs.example.test/page',
  '<https://docs.example.test.',
])('an unclosed angle destination is no link or image of its own (%s)', dest => {
  // CommonMark shows it as written; the only link is the bare listed address inside it (a listed host may be linked bare).
  const out = html(`[Report](${dest}) ![Chart](${dest})`, ['docs.example.test'])
  expect(out).not.toContain('<img')
  expect(out).toContain('[Report](&lt;')
  for (const m of out.matchAll(/<a [^>]*href="([^"]*)"[^>]*>([^<]*)<\/a>/g)) {
    expect(m[1]).toMatch(/^https:\/\/docs\.example\.test\//)
    expect(m[2]).toMatch(/^https:\/\/docs\.example\.test/)
  }
})

test.each([
  ['https://docs.example.test', 'https://docs.example.test/'],
  ['https://docs.example.test/guide', 'https://docs.example.test/guide'],
  ['https://docs.example.test/wiki/Foo_(bar)', 'https://docs.example.test/wiki/Foo_(bar)'],
])('keeps prose parentheses outside the bare URL %s', (url, href) => {
  const out = html(`See ((${url})).`, ['docs.example.test'])
  expect(out).toContain(`href="${href}"`)
  expect(out).toContain(`>${url}</a>)).`)
})

test('preserves balanced parentheses in a bare URL', () => {
  const url = 'https://en.wikipedia.org/wiki/Foo_(bar)'
  const out = html(url, ['en.wikipedia.org'])
  expect(out).toContain(`href="${url}"`)
  expect(out).toContain(`>${url}</a>`)
})

test.each([
  ['HTTPS://DOCS.Example.Test/Guide', 'docs.example.test', 'https://docs.example.test/Guide'],
  ['https://bücher.example.test/Guide', 'xn--bcher-kva.example.test', 'https://xn--bcher-kva.example.test/Guide'],
  ['https://xn--bcher-kva.example.test/Guide', 'xn--bcher-kva.example.test', 'https://xn--bcher-kva.example.test/Guide'],
])('matches the canonical hostname for %s', (url, host, href) => {
  expect(html(`[Report](${url})`, [host])).toContain(`href="${href}"`)
})

test('leaves trailing-dot hostnames as text', () => {
  const url = 'https://docs.example.test./guide'
  expect(html(`[Report](${url}) <${url}> ${url}`, ['docs.example.test']))
    .toContain(`>Report ${url} ${url}</p>`)
  // S-26: in an answer the server checked, the named link, blocked, shows its address after its label.
  expect(checked(`[Report](${url}) <${url}> ${url}`, ['docs.example.test']))
    .toContain(`>Report (${url}) ${url} ${url}</p>`)
})

test('leaves data URLs as text', () => {
  const url = 'data:text/plain,report'
  expect(html(`[Report](${url}) ![Chart](${url}) ${url}`, ['docs.example.test']))
    .toContain(`>Report Chart ${url}</p>`)
})

test('escapes raw HTML', () => {
  const out = html('<img src=x onerror=alert(1)> <script>alert(1)</script>', ['docs.example.test'])
  expect(out).toContain('&lt;img src=x onerror=alert(1)&gt; &lt;script&gt;alert(1)&lt;/script&gt;')
  expect(out).not.toMatch(/<(?:img|script)\b/)
})

// Stage 2 S-26: a source the agent gives on a host the brand doesn't list shows its address, as text, never as a link
// (in an answer the server checked; one stored before the check shows its label only, as `html` above renders).
test('a blocked web link shows its address as plain text after its label, and is no link', () => {
  const out = checked('Sources: [Trailgear bottles](https://trailgear.example.test/bottles/insulated-750).', ['docs.example.test'])
  expect(out).not.toMatch(/<a\b/)
  expect(out).toContain('>Sources: Trailgear bottles (https://trailgear.example.test/bottles/insulated-750).</p>')
})

test('a blocked link keeps its label\'s formatting, and a bare or www address shows once', () => {
  const out = checked('[**Peak** Supply](https://peaksupply.example.test/insulated) https://trailgear.example.test/a www.trailgear.example.test/b <https://trailgear.example.test/c>')
  expect(out).not.toMatch(/<a\b/)
  expect(out).toContain('<strong class="font-semibold">Peak</strong> Supply (https://peaksupply.example.test/insulated)')
  expect(out).toContain(' https://trailgear.example.test/a www.trailgear.example.test/b https://trailgear.example.test/c</p>')
  expect(out.match(/trailgear\.example\.test\/a/g)).toHaveLength(1)
})

test('a listed link stays a link with no address beside it; other blocked destinations still show only their label', () => {
  const out = checked('[Docs](https://docs.example.test/guide) [Mail](mailto:a@b.test) [Note](#note)', ['docs.example.test'])
  expect(out).toContain('>Docs</a>')
  expect(out).not.toContain('(https://docs.example.test/guide)')
  expect(out).toContain('Mail Note')
  expect(out).not.toContain('mailto:')
})

test('a blocked address is shown as text even when it carries markup, which stays text', () => {
  const out = checked('[x](https://evil.example.test/?q=%3Cscript%3E)')
  expect(out).not.toMatch(/<(?:a|script)\b/)
  expect(out).toContain('x (https://evil.example.test/?q=%3Cscript%3E)')
})

// A Markdown file the agent saved is as untrusted as its answer: page type, but the chat's link rules. An unlisted link stays
// text with its address beside it, so data in it is seen and never one click from leaving; it shows no picture at all.
test('a saved file (look "file") links only to listed hosts and in-app routes, shows an unlisted address as text, and no picture', () => {
  const text = '[Full report](https://unlisted.example.test/c?d=9120) [Docs](https://docs.example.test/a) [Mail](mailto:a@b.test) [Tools](#/tools) ![Chart](https://docs.example.test/a.png)'
  const out = renderToStaticMarkup(createElement(Markdown, { text, look: 'file', linkHosts: ['docs.example.test'] }))
  expect(out.match(/<a\b/g)).toHaveLength(2)
  expect(out).toContain('href="https://docs.example.test/a"')
  expect(out).toContain('href="#/tools"')
  expect(out).not.toMatch(/href="[^"]*unlisted/)
  expect(out).toContain('Full report (https://unlisted.example.test/c?d=9120)')
  expect(out).not.toContain('<img')
})

test('live words, before the server checked them, are inert: no link of any kind, no picture, no diagram', () => {
  const host = 'docs.example.test'
  const text = `[Tools](#/tools/shopify) ${markup(`https://${host}/`)} <img src="https://${host}/a.png">\n\n\`\`\`mermaid\ngraph TD; A-->B\n\`\`\`\n`
  for (const live of [true, false]) {
    const out = renderToStaticMarkup(createElement(Markdown, { text, unchecked: true, linkHosts: [host], live }))
    expect(out).not.toMatch(/<(?:a|img|svg|iframe)\b/)
    expect(out).not.toContain('href=')
    expect(out).toContain('Tools')
    // The mermaid fence is the diagram's box, waiting to be drawn: never its source as a code block.
    expect(out).toMatch(/data-md-diagram="[^"]*" data-state="drawing"/)
    expect(out).not.toContain('graph TD')
  }
  // The same text as a stored answer does link: `unchecked` is what holds it back.
  expect(renderToStaticMarkup(createElement(Markdown, { text, linkHosts: [host] }))).toMatch(/<a\b/)
})

test('a listed picture is never loaded: its words link to it, its address with none, and inside a link it is only its words', () => {
  const url = 'https://docs.example.test/chart.png'
  const out = html(`![Weekly chart](${url}) ![](${url}) [![Inside](${url})](https://docs.example.test/report)`, ['docs.example.test'])
  expect(out).not.toContain('<img')
  expect([...out.matchAll(/<a [^>]*>([^<]*)<\/a>/g)].map(m => m[1])).toEqual(['Weekly chart', url, 'Inside'])
  expect(out.match(/data-md-picture/g)).toHaveLength(2)
  expect(out).not.toMatch(/<a [^>]*>[^<]*<a\b/)
})

test('a <br> in a table cell breaks the line; anywhere else, and any other HTML, shows as written', () => {
  const out = html('| Items |\n| --- |\n| Cap (A)<br>**Bottle<br/>(B)** <b>x</b> |\n\nWrite `a`<br>b')
  const table = out.slice(out.indexOf('<table'), out.indexOf('</table>'))
  expect(table.match(/<br\/?>/g)).toHaveLength(2)
  expect(table).not.toContain('&lt;br')
  expect(table).toContain('&lt;b&gt;')
  expect(out.slice(out.indexOf('</table>'))).toContain('&lt;br&gt;')
})

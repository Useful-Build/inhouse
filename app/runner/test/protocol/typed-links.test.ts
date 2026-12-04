// The typed-link rule (S-29, shared/protocol/typed-links.ts) that the BrandAgent, the runner's hook and the egress all
// use. Ways it could fail, written first:
//  - a link is picked out that isn't in the text, or one that is gets dropped or cut (a query or path lost to the trim);
//  - a sentence's full stop, a closing bracket the link never opened, or Markdown around it ends up in the link, so the
//    exact URL never matches the one the agent fetches;
//  - two sides write one link differently (http and https, a fragment, case in the host), so the egress refuses what the
//    hook allowed, or the reverse;
//  - a link to an address, a local name, a reserved label, another port or with a user name qualifies;
//  - more than 5 links, or a link past 2,048 characters, are kept;
//  - the redirect hosts reach beyond the link's own host and its www pair;
// Review round 1 (#919), written first:
//  - a link carrying an invisible or non-ASCII character (a zero-width space, a Unicode tag) qualifies, so hidden data
//    rides in a link the person pasted;
//  - a link in a Markdown quote line or in code (fenced or inline) qualifies: that's pasted text, not a link they chose;
//  - a link inside angle brackets loses its last character to the trailing-punctuation trim (the brackets say where it ends).
import { fc, it } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import { TYPED_LINK_MAX_CHARS, TYPED_LINKS_MAX, typedLinkKey, typedLinksOf, typedRedirectHosts } from '../../../shared/protocol/typed-links.ts'

describe('typedLinksOf', () => {
  it.each([
    ['a bare link', 'Read https://example.com/a?b=1 please', ['https://example.com/a?b=1']],
    ['a full stop after it', 'See https://example.com/a.', ['https://example.com/a']],
    ['a comma and a question mark', 'Is https://example.com/a, or https://example.org/b? Both.', ['https://example.com/a', 'https://example.org/b']],
    ['Markdown link', 'the [article](https://example.com/news/1) here', ['https://example.com/news/1']],
    ['angle brackets', 'link: <https://example.com/x>', ['https://example.com/x']],
    ['a bracket the link opened stays', 'https://en.example.org/wiki/Mug_(cup) is it', ['https://en.example.org/wiki/Mug_(cup)']],
    ['Markdown emphasis', '**https://example.com/x**', ['https://example.com/x']],
    ['http read as https, fragment dropped, host lower case', 'http://Example.COM/Path#top', ['https://example.com/Path']],
    ['twice is once', 'https://example.com/a and again https://example.com/a', ['https://example.com/a']],
    ['a bare origin gets its slash', 'https://example.com', ['https://example.com/']],
    ['in quotes', 'open "https://example.com/q" now', ['https://example.com/q']],
  ])('%s', (_n, text, links) => { expect(typedLinksOf(text)).toEqual(links) })

  it.each([
    ['an address', 'https://93.184.216.34/x'],
    ['a v6 address', 'https://[2606:2800:220:1::1]/x'],
    ['a local name', 'https://erp.local/login'],
    ['a name with no dot', 'https://intranet/x'],
    ['a reserved label (punycode)', 'https://xn--bcher-kva.example/x'],
    ['another port', 'https://example.com:8443/x'],
    ['a user name', 'https://me:pw@example.com/x'],
    ['another scheme', 'ftp://example.com/x'],
    ['no scheme', 'example.com/x'],
    ['a numeric last label', 'https://example.0x7f/x'],
  ])('refuses %s', (_n, text) => { expect(typedLinksOf(text)).toEqual([]) })

  it('the cap is 1,024 characters (review round 1)', () => {
    expect(TYPED_LINK_MAX_CHARS).toBe(1024)
    const base = 'https://example.com/'
    expect(typedLinksOf(`${base}${'a'.repeat(1024 - base.length)}`)).toHaveLength(1)
    expect(typedLinksOf(`${base}${'a'.repeat(1025 - base.length)}`)).toEqual([])
  })

  it(`keeps the first ${TYPED_LINKS_MAX} and no link past ${TYPED_LINK_MAX_CHARS} characters`, () => {
    const many = Array.from({ length: 8 }, (_, i) => `https://site${i}.example.com/`).join(' ')
    expect(typedLinksOf(many)).toEqual(Array.from({ length: TYPED_LINKS_MAX }, (_, i) => `https://site${i}.example.com/`))
    expect(typedLinksOf(`https://example.com/${'a'.repeat(TYPED_LINK_MAX_CHARS)}`)).toEqual([])
  })

  const label = fc.stringMatching(/^[a-z][a-z0-9]{0,8}$/)
  const link = fc.tuple(fc.constantFrom('http', 'https', 'HTTPS'), label, fc.constantFrom('com', 'org', 'co.uk'), fc.stringMatching(/^[A-Za-z0-9/_\-=&?%]{0,20}$/))
    .map(([s, h, t, p]) => `${s}://${h}.${t}/${p}`)
  const filler = fc.constantFrom('read', 'this:', '(see', 'and', 'please.', '-', '\n', 'thanks!')

  it.prop([fc.array(fc.oneof(link, filler), { maxLength: 14 })])('every link it keeps is in the text, written once as typedLinkKey writes it', (words) => {
    const text = words.join(' ')
    const links = typedLinksOf(text)
    expect(links.length).toBeLessThanOrEqual(TYPED_LINKS_MAX)
    expect(new Set(links).size).toBe(links.length)
    for (const l of links) {
      expect(typedLinkKey(l)).toBe(l)
      // Its host and path are in the text as typed (http read as https, the host's case aside).
      const u = new URL(l)
      expect(text.toLowerCase()).toContain(u.hostname)
      expect(text).toContain(u.pathname === '/' ? '' : u.pathname)
    }
  })

  it.prop([fc.array(filler, { maxLength: 10 })])('text with no http link has none', (words) => {
    expect(typedLinksOf(words.join(' '))).toEqual([])
  })
})

describe('typedLinkKey', () => {
  it.prop([fc.webUrl({ withQueryParameters: true, withFragments: true })])('writes a link one way: a kept key keys to itself', (url) => {
    const key = typedLinkKey(url)
    if (key !== null) {
      expect(typedLinkKey(key)).toBe(key)
      expect(key.startsWith('https://')).toBe(true)
      expect(key).not.toContain('#')
    }
  })
  it('http and https name one link, and so do the hook\'s input and the egress\'s request URL', () => {
    expect(typedLinkKey('http://example.com/a?b=1')).toBe('https://example.com/a?b=1')
    expect(typedLinkKey(new URL('https://example.com/a?b=1').href)).toBe('https://example.com/a?b=1')
    expect(typedLinkKey('https://example.com/a?b=1#frag')).toBe('https://example.com/a?b=1')
    expect(typedLinkKey('http://example.com:443/a')).toBe('https://example.com/a')
  })
})

describe('typedRedirectHosts', () => {
  it('the link\'s own host and its www pair, nothing else', () => {
    expect(typedRedirectHosts('https://example.com/a')).toEqual(['example.com', 'www.example.com'])
    expect(typedRedirectHosts('https://www.example.com/a')).toEqual(['www.example.com', 'example.com'])
    expect(typedRedirectHosts('https://docs.example.com/a')).toEqual(['docs.example.com', 'www.docs.example.com'])
    expect(typedRedirectHosts('https://www.com/a')).toEqual(['www.com'])
  })
})

describe('review round 1 (#919)', () => {
  it.each([
    ['a zero-width space in the path', 'https://example.com/a\u200Bsecret'],
    ['a Unicode tag character in the query', 'https://example.com/?q=a\u{E0061}\u{E0062}'],
    ['a zero-width joiner in the host', 'https://exa\u200Dmple.com/'],
    ['a non-ASCII letter (IDN as typed)', 'https://exämple.com/'],
    ['a right-to-left mark', 'https://example.com/\u200Fx'],
  ])('refuses %s, in the text and as a key', (_n, link) => {
    expect(typedLinksOf(`Read ${link} please`)).toEqual([])
    expect(typedLinkKey(link)).toBeNull()
  })

  it('a percent-encoded link still qualifies', () => {
    expect(typedLinksOf('Read https://example.com/caf%C3%A9?q=%E2%80%8B')).toEqual(['https://example.com/caf%C3%A9?q=%E2%80%8B'])
  })

  const ascii = fc.stringMatching(/^[A-Za-z0-9/_\-=&?%.]{0,12}$/)
  const outside = fc.oneof(
    fc.integer({ min: 0x00, max: 0x20 }), fc.constant(0x7f), fc.integer({ min: 0x80, max: 0xffff }), fc.integer({ min: 0xe0000, max: 0xe007f }),
  ).map((c) => String.fromCodePoint(c)).filter((c) => !/[\s<>"'`]/.test(c))
  it.prop([ascii, outside, ascii])('any link with a character outside \\x21-\\x7e yields none', (a, bad, b) => {
    const link = `https://example.com/${a}${bad}${b}`
    expect(typedLinksOf(link)).toEqual([])
    expect(typedLinksOf(`<${link}>`)).toEqual([])
    expect(typedLinkKey(link)).toBeNull()
  })

  it('a Markdown quote line, a fenced block and inline code mint no link; a plain link in the same message does', () => {
    const text = [
      'Please read https://plain.example.com/news and compare.',
      '> On Monday they wrote: see https://quoted.example.com/x',
      '  > https://quoted2.example.com/y',
      '```',
      'curl https://fenced.example.com/z',
      '```',
      '~~~~',
      'https://tilde.example.com/t',
      '~~~~',
      'Run `fetch https://inline.example.com/i` or ``https://double.example.com/d`` later.',
    ].join('\n')
    expect(typedLinksOf(text)).toEqual(['https://plain.example.com/news'])
  })

  it('an unclosed fence hides the rest of the message; a fence closes only on its own kind and length', () => {
    expect(typedLinksOf('see https://a.example.com/\n```\nhttps://b.example.com/')).toEqual(['https://a.example.com/'])
    expect(typedLinksOf('````\n```\nhttps://b.example.com/\n````\nhttps://c.example.com/')).toEqual(['https://c.example.com/'])
  })

  it.each([
    ['a path ending in a full stop', 'https://example.com/report.', 'https://example.com/report'],
    ['a query ending in a comma', 'https://example.com/?q=a,', 'https://example.com/?q=a'],
    ['a path ending in a bracket it never opened', 'https://example.com/a)', 'https://example.com/a'],
  ])('%s: kept exactly inside <...>, trimmed bare', (_n, link, trimmed) => {
    expect(typedLinksOf(`See <${link}> now`)).toEqual([link])
    expect(typedLinksOf(`See ${link} now`)).toEqual([trimmed])
  })
})

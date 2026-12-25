// The typed-link key rule (shared/protocol/typed-links.ts) that the BrandAgent, the runner's hook and the egress all
// use. How a message's links are picked out (`typedLinksOf`) is shared/typed-links-text.test.ts: that extractor parses
// Markdown, so it lives outside the folder the runner image bundles. Ways the key could fail, written first:
//  - two sides write one link differently (http and https, a fragment, case in the host), so the egress refuses what the
//    hook allowed, or the reverse;
//  - a link to an address, a local name, a reserved label, another port or with a user name qualifies;
//  - the redirect hosts reach beyond the link's own host and its www pair;
//  - a link carrying an invisible or non-ASCII character (a zero-width space, a Unicode tag) keys,
//    so hidden data rides in a link the person pasted.
import { fc, it } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import { typedLinkKey, typedRedirectHosts } from '../../../shared/protocol/typed-links.ts'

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

describe('typedLinkKey refuses characters outside printable ASCII', () => {
  it.each([
    ['a zero-width space in the path', 'https://example.com/a\u200Bsecret'],
    ['a Unicode tag character in the query', 'https://example.com/?q=a\u{E0061}\u{E0062}'],
    ['a zero-width joiner in the host', 'https://exa\u200Dmple.com/'],
    ['a non-ASCII letter (IDN as typed)', 'https://exämple.com/'],
    ['a right-to-left mark', 'https://example.com/\u200Fx'],
  ])('refuses %s as a key (shared/typed-links-text.test.ts checks the text)', (_n, link) => {
    expect(typedLinkKey(link)).toBeNull()
  })

  const ascii = fc.stringMatching(/^[A-Za-z0-9/_\-=&?%.]{0,12}$/)
  const outside = fc.oneof(
    fc.integer({ min: 0x00, max: 0x20 }), fc.constant(0x7f), fc.integer({ min: 0x80, max: 0xffff }), fc.integer({ min: 0xe0000, max: 0xe007f }),
  ).map((c) => String.fromCodePoint(c)).filter((c) => !/[\s<>"'`]/.test(c))
  it.prop([ascii, outside, ascii])('any link with a character outside \\x21-\\x7e is no key', (a, bad, b) => {
    expect(typedLinkKey(`https://example.com/${a}${bad}${b}`)).toBeNull()
  })
})

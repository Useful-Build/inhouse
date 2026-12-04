// The Websites list's words and rules (Stage 2 A2, mockup 2B). Ways it could go wrong, written first:
//  - a pasted link adds a different host than the link opens (www. dropped: the server and runner match hosts exactly);
//  - a pasted link adds something other than the site the page said ("Adds kestrelsupply.com"): a path, a port, a query or
//    "https://" in the list, which the server refuses at save or which never matches the host the agent opens;
//  - a name the runner can never reach (a local one, an address) is offered an "Adds" line and fails at save;
//  - Add puts a host in twice, or past 50, or past the list's 4,000 characters (a raw save error); Remove takes the wrong one;
//  - a value `hostFromInput` accepts is one the server's own `parseHostlist` refuses (the save would fail after the page said it was fine).
import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { HOSTLIST_MAX_CHARS, HOSTLIST_MAX_HOSTS, parseHostlist } from '../../../shared/contract/settings-table'
import { hostFromInput, hostsOf, withHost, withoutHost } from './website-list'

describe('hostFromInput', () => {
  it.each([
    ['a full link, www kept as pasted', 'https://www.kestrelsupply.com/wholesale/catalog', 'www.kestrelsupply.com'],
    ['a full link without www', 'https://kestrelsupply.com/wholesale', 'kestrelsupply.com'],
    ['a link with a trailing dot', 'https://WWW.Example.com./a', 'www.example.com'],
    ['a link with a query and a port', 'https://Shop.Example.com:8443/a?b=c#d', 'shop.example.com'],
    ['a plain http link', 'http://example.com', 'example.com'],
    ['a name with a path', 'kestrelsupply.com/wholesale', 'kestrelsupply.com'],
    ['a name typed on its own, as typed', 'Kestrelsupply.com', 'kestrelsupply.com'],
    ['www typed on its own, kept', 'www.example.com', 'www.example.com'],
    ['spaces around it', '  ups.com  ', 'ups.com'],
  ])('%s', (_n, raw, host) => { expect(hostFromInput(raw)).toEqual({ host }) })

  it('nothing typed is nothing to add', () => { expect(hostFromInput('   ')).toBeNull() })

  it.each([
    ['a local name', 'https://erp.local/login', /erp\.local is a name inside a network/],
    ['a name with no dot', 'localhost', /localhost is a name inside a network/],
    ['an address', 'http://10.0.0.1/admin', /not an address/],
    ['a hex address', '0x7f.0x1', /not an address/],
    ['a punycode name', 'xn--bcher-kva.example', /can't open/],
    ['another kind of link', 'ftp://example.com', /Paste a website link/],
    ['two names', 'a.example.com b.example.com', /Paste a website link/],
  ])('refuses %s, in words', (_n, raw, words) => {
    const r = hostFromInput(raw)
    expect(r).toHaveProperty('error')
    expect((r as { error: string }).error).toMatch(words)
  })

  it('never accepts a host the server\'s list rule refuses, and never writes an em dash', () => {
    fc.assert(fc.property(fc.string({ maxLength: 40 }), raw => {
      const r = hostFromInput(raw)
      if (r === null) return
      if ('host' in r) expect(parseHostlist(r.host), raw).toEqual([r.host])
      else expect(r.error).not.toContain('—')
    }), { numRuns: 500 })
  })
})

describe('withHost and withoutHost', () => {
  it('adds at the end, once', () => {
    expect(withHost('ups.com', 'fedex.com')).toEqual({ value: 'ups.com\nfedex.com' })
    expect(withHost('', 'fedex.com')).toEqual({ value: 'fedex.com' })
    expect(withHost('ups.com', 'ups.com')).toEqual({ error: 'ups.com is already on the list.' })
  })

  it('refuses a 51st website, in words', () => {
    const full = Array.from({ length: HOSTLIST_MAX_HOSTS }, (_, i) => `site${i}.example.com`).join('\n')
    expect(withHost(full, 'one-more.example.com')).toEqual({ error: expect.stringContaining('up to 50') })
    expect(parseHostlist((withHost(full.split('\n').slice(1).join('\n'), 'one-more.example.com') as { value: string }).value)).not.toBeNull()
  })

  it('refuses a host that takes the list past 4,000 characters, in words, and what it adds always saves', () => {
    const long = (i: number) => `${String(i).padStart(2, '0')}${'a'.repeat(58)}.${'b'.repeat(60)}.example.com`
    const near = Array.from({ length: 29 }, (_, i) => long(i)).join('\n')
    expect(near.length).toBeLessThanOrEqual(HOSTLIST_MAX_CHARS)
    expect(withHost(near, long(99))).toEqual({ error: expect.stringContaining('too long') })
    fc.assert(fc.property(fc.array(fc.integer({ min: 0, max: 99 }), { maxLength: 32 }), fc.integer({ min: 0, max: 99 }), (ids, add) => {
      const saved = [...new Set(ids)].map(long).join('\n')
      fc.pre(parseHostlist(saved) !== null)
      const r = withHost(saved, long(add))
      if ('value' in r) expect(parseHostlist(r.value)).not.toBeNull()
      else expect(r.error).not.toContain('—')
    }))
  })

  it('removes only that host, and an empty list stays valid', () => {
    expect(withoutHost('a.example.com\nb.example.com\nc.example.com', 'b.example.com')).toBe('a.example.com\nc.example.com')
    expect(withoutHost('a.example.com', 'a.example.com')).toBe('')
    expect(hostsOf('')).toEqual([])
    expect(hostsOf('a.example.com\n\n b.example.com ')).toEqual(['a.example.com', 'b.example.com'])
  })
})
